import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, type Writable } from 'node:stream';
import { createKimiServices } from '@moonshot-ai/testkit/services';
import { nodeShellCommand, slashPathOf, TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import { createControlledPromise } from '@antfu/utils';
import { AgentAccess } from '#/session/agentLifecycle/agentAccess';
import { LifecycleScope } from '#/app/scopes';
import { type IAgentScopeHandle } from '#/_base/di/scope';
import { Event, type Event as KimiEvent } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { toInputJsonSchema } from '#/tool/input-schema';
import { userCancellationReason } from '#/_base/utils/abort';
import { call, finishWith, reply, say, type ReplyStep } from '@moonshot-ai/testkit/model';
import type { TokenUsage } from '@moonshot-ai/core/llm/usage';
import { type Model } from '#/features/providerCatalog/catalog/model/catalog';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { applyPrintModeConfigDefaults } from '#/features/task/agent/printDefaults';
import { IAgentTaskService } from '#/features/task/agent/task';
import { ISessionTokenCountingService } from '#/features/tokenCounting/session/sessionTokenCounting';
import { makeHookRunner } from '../features/externalHooks/runner-stub';
import { stubLoopWithHooks } from '../agent/loop/stubs';
import type { ProfileData } from '#/agent/profile/profile';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { IAgentEnvironmentBindingService } from '#/agent/environmentBinding/environmentBinding';
import { ToolAccesses, type AnyNativeExecutableTool } from '#/tool/toolContract';
import { textToolReturn } from '#/agent/toolExecutor/toolPrepared';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { historyEntryFromContext } from '#/agent/loop/history';
import { IAgentLoopService } from '#/agent/loop/loop';
import { agentContextOf, IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentUserToolService, type UserToolRegistration } from '#/agent/userTool/userTool';
import { IAgentSwarmService } from '#/features/swarm/agent/swarm';
import {
  AgentSwarmToolInputSchema,
  SWARM_RESUME_ONLY_WITH_MODEL_UNAVAILABLE,
  type AgentSwarmToolInput,
} from '#/features/swarm/tools/agent-swarm/agent-swarm';
import {
  ISubagentTool,
  RESUME_WITH_MODEL_UNAVAILABLE,
  SubagentToolInputSchema,
  type SubagentToolInput,
} from '#/features/subagent/tools/agent/agent';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { DEFAULT_SUBAGENT_TIMEOUT_MS, SECONDARY_MODEL_SECTION, SUBAGENT_SECTION } from '#/features/subagent/session/configSection';
import { Error2, ErrorCodes } from '#/errors';
import { SUBAGENT_SCOPE_EVICT_TIMEOUT_ENV } from '#/features/subagent/session/subagentScopeCache';
import { WATCH_ENV } from '#/human/utils/watch';
import {
  NO_PARTIAL_OUTPUT,
  PARTIAL_OUTPUT_NOTICE,
} from '#/features/subagent/tools/agent/agentTool';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { runAgentTurn } from '#/features/subagent/session/runAgentTurn';
import { emitAgentRunSpawned, mirrorAgentRun } from '#/features/subagent/session/mirrorAgentRun';
import type { AgentContext } from '#/agent/agentContext/agentContext';
import {
  IAgentLifecycleService,
  type AgentScopeCreatedEvent,
} from '#/session/agentLifecycle/agentLifecycle';
import {
  type AgentRunCompletion,
  type AgentRunHandle,
  type AgentRunRequest,
  type AgentTaskStopHookContext,
  ISessionSubagentService,
  type RunAgentOptions,
} from '#/features/subagent/session/subagent';
import { IEventBus } from '#/app/event/eventBus';
import { AgentStatusUpdated } from '#/features/usage/agent/usageEvents';
import type { Event2 } from '#/app/event/event2';
import { IConfigService } from '#/app/config/config';
import { IFlagService } from '#/app/flag/flag';
import { IWebSearchProviderService } from '#/features/web/app/webSearch/webSearch';
import { MODELS_SECTION } from '#/features/providerCatalog/config/configSection';
import { IAgentToolActivationService } from '#/agent/toolActivation/toolActivation';
import { ISessionNotify } from '#/features/notify/sessionNotify';
import { normalizeAgentProfile, type AgentProfile } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import { ISessionMetadata, type AgentMeta } from '#/session/sessionMetadata/sessionMetadata';
import { ISessionAgentProfileCatalog } from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalog';
import type {
  ISessionSwarmService,
  SessionSwarmRunArgs,
  SessionSwarmRunResult,
} from '#/features/swarm/session/sessionSwarm';
import type { IHostProcess, IHostProcessService } from '#/os/interface/hostProcess';
import { IWireService } from '#/wire/wire';
import { IAgentStateService } from '#/agent/state/agentState';
import { AgentStateService } from '#/agent/state/agentStateService';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { createFakeProcessRunner } from '../tools/fixtures/fake-exec';
import { StubConfigService } from '../stubs';
import { stubFlag } from '../app/flag/stubs';
import { READ_MEDIA_MERGED_FLAG_ID } from '#/agent/media/flag';
import {
  agentService,
  appService,
  configServices,
  createCommandRunner,
  execEnvServices,
  externalHookServices,
  homeDirServices,
  lastModelInput,
  modelInputs,
  modelProviderServices,
  openTestAgent,
  realHostServices,
  sessionService,
  swarmServices,
  useTestkitModel,
  type TestAgentContext,
  type TestAgentOptions,
  type TestAgentServiceOverride,
} from '../harness';
import {
  executeTool,
  prepareNativeTool,
  runNativeTool,
  toolResultText,
} from '../tools/fixtures/execute-tool';
import type { NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import type { SubagentPrepared } from '#/features/subagent/tools/agent/agentTool';
import { IWebSearchTool } from '#/features/web/tools/web-search/web-search';
import { stubAgentContext } from '../agent/agentContext/stubs';
import { TOWER_WORKER_PROFILE } from '#/features/tower/tower';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

const signal = new AbortController().signal;

function agentSchemaProperties<T = unknown>(): Record<string, T> {
  return (
    toInputJsonSchema(SubagentToolInputSchema) as { properties: Record<string, T> }
  ).properties;
}

function agentSwarmSchemaProperties<T = unknown>(): Record<string, T> {
  return (
    toInputJsonSchema(AgentSwarmToolInputSchema) as { properties: Record<string, T> }
  ).properties;
}

const BACKGROUND_AGENT_NEXT_STEP =
  'next_step: The completion arrives automatically in a later turn — do NOT wait or poll it with TaskOutput right after starting; continue with other work or hand back to the user. (If you have nothing to do until it finishes, run such tasks in the foreground next time.)';

const POOL_MODEL_ENTRIES = {
  'provider/fast': { provider: 'test-provider', model: 'fast-model', maxContextSize: 262_144 },
  'provider/smart': { provider: 'test-provider', model: 'smart-model', maxContextSize: 262_144 },
};

function deferred<T>(): {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason?: unknown): void;
} {
  let resolve: (value: T) => void = () => {};
  let reject: (reason?: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface CapturedLogEntry {
  readonly level: 'error' | 'warn' | 'info' | 'debug';
  readonly message: string;
  readonly payload: unknown;
}

function captureLogs(): {
  readonly entries: CapturedLogEntry[];
  readonly logger: ILogService;
} {
  const entries: CapturedLogEntry[] = [];
  const capture =
    (level: CapturedLogEntry['level']) => (message: string, payload?: unknown) => {
      entries.push({ level, message, payload });
    };
  let logger: ILogService;
  logger = {
    _serviceBrand: undefined,
    level: 'off',
    setLevel: () => {},
    flush: async () => {},
    info: capture('info'),
    warn: capture('warn'),
    error: capture('error'),
    debug: capture('debug'),
    child: () => logger,
  };
  return { entries, logger };
}

function noopDisposable() {
  return { dispose: () => {} };
}

function modelCatalogWithThinking(
  specs: Readonly<
    Record<
      string,
      {
        readonly capabilities?: Model['spec']['capability'];
        readonly supportEfforts?: readonly string[];
      }
    >
  >,
): IProviderCatalogService {
  const buildModel = (alias: string): Model => {
    const entry = specs[alias];
    if (entry === undefined) {
      throw new Error2(
        ErrorCodes.CONFIG_INVALID,
        `Model "${alias}" is not configured in config.toml.`,
        { details: { model: alias } },
      );
    }
    return {
      id: alias,
      protocol: 'openai',
      spec: {
        provider: 'test',
        name: alias,
        capability: entry.capabilities,
        ...(entry.supportEfforts !== undefined
          ? { thinking: { supportEfforts: [...entry.supportEfforts] } }
          : {}),
      },
      endpoint: {},
    } as Model;
  };
  return {
    _serviceBrand: undefined,
    get: buildModel,
    getRequester: (alias: string) => ({
      model: buildModel(alias),
      request: async function* () {},
    }),
    notifyConfigChanged: () => {},
  } as unknown as IProviderCatalogService;
}

function modelCatalogResolving(...aliases: readonly string[]): IProviderCatalogService {
  return modelCatalogWithThinking(Object.fromEntries(aliases.map((alias) => [alias, {}])));
}

interface AgentLifecycleStubOptions {
  readonly createAgentIds?: readonly string[];
  readonly runCompletion?: (
    agentId: string,
    request: AgentRunRequest,
    options: RunAgentOptions,
  ) => Promise<AgentRunCompletion>;
  readonly partialOutput?: (agentId: string) => string;
  readonly createError?: Error;
  readonly handleServices?: ReadonlyMap<string, ReadonlyMap<unknown, unknown>>;
}

interface AgentLifecycleStub extends IAgentLifecycleService, ISessionSubagentService {
  readonly create: ReturnType<typeof vi.fn<IAgentLifecycleService['create']>>;
  readonly fork: ReturnType<typeof vi.fn<IAgentLifecycleService['fork']>>;
  readonly run: ReturnType<typeof vi.fn<ISessionSubagentService['run']>>;
  readonly get: ReturnType<typeof vi.fn<IAgentLifecycleService['get']>>;
  readonly publishedEvents: Event2[];
  addHandle(
    agentId: string,
    profileName: string,
    services?: ReadonlyMap<unknown, unknown>,
    context?: AgentContext,
  ): void;
}

function createAgentLifecycleStub(options: AgentLifecycleStubOptions = {}): AgentLifecycleStub {
  let lifecycle: AgentLifecycleStub;
  let created = 0;
  const stateByAgentId = new Map<string, AgentStateService>();
  const profileByAgentId = new Map<string, string>();
  const handles = new Map<string, IAgentScopeHandle>();
  const servicesByAgentId = new Map(options.handleServices);
  const contextsByAgentId = new Map<string, AgentContext>();
  const publishedEvents: Event2[] = [];
  const contextFor = (agentId: string): AgentContext => {
    let context = contextsByAgentId.get(agentId);
    if (context === undefined) {
      context = stubAgentContext(agentId, 1);
      contextsByAgentId.set(agentId, context);
    }
    return context;
  };
  const handle = (agentId: string): IAgentScopeHandle => ({
    id: agentId,
    kind: LifecycleScope.Agent,
    accessor: {
      get: (serviceId) => {
        const service = servicesByAgentId.get(agentId)?.get(serviceId);
        if (service !== undefined) return service as never;
        if (serviceId === IAgentLifecycleService) return lifecycle as never;
        if (serviceId === ISessionSubagentService) return lifecycle as never;
        if (serviceId === IAgentScopeContext) {
          return {
            _serviceBrand: undefined,
            agentId,
            agentContext: contextFor(agentId),
            scope: (subKey?: string) => subKey ?? '',
          } as never;
        }
        if (serviceId === IAgentLoopService) {
          const loop = stubLoopWithHooks();
          return {
            ...loop,
            data: () => ({ ...loop.data(), profileName: profileByAgentId.get(agentId) }),
          } as never;
        }
        if (serviceId === IAgentEnvironmentBindingService) {
          return {
            _serviceBrand: undefined,
            current: { environmentId: 'local' },
          } as never;
        }
        if (serviceId === IAgentPermissionModeService) {
          return {
            _serviceBrand: undefined,
            mode: 'manual',
            setMode: () => {},
            onDidChangeMode: Event.None,
          } as never;
        }
        if (serviceId === IAgentToolRegistryService) {
          return {
            _serviceBrand: undefined,
            register: () => ({ dispose: () => {} }),
          } as never;
        }
        if (serviceId === IAgentUserToolService) {
          return {
            _serviceBrand: undefined,
            list: () => [],
            inheritUserTools: () => {},
            register: () => {},
            unregister: () => {},
          } as never;
        }
        if (serviceId === IAgentReminderService) {
          return {
            _serviceBrand: undefined,
            register: () => noopDisposable(),
            notify: () => {},
          } as never;
        }
        if (serviceId === IEventBus) {
          return {
            _serviceBrand: undefined,
            publish: (event: Event2) => {
              publishedEvents.push(event);
            },
            subscribe: () => noopDisposable(),
          } as never;
        }
        if (serviceId === IWireService) {
          return {
            _serviceBrand: undefined,
            dispatch: () => {},
            replay: async () => {},
            flush: async () => {},
            externallyModified: () => false,
            getModel: () => [],
            subscribe: () => noopDisposable(),
            onEmission: () => noopDisposable(),
          } as never;
        }
        if (serviceId === IEventDispatcher) {
          return {
            _serviceBrand: undefined,
            afterRestore: () => noopDisposable(),
            dispatch: (event: Event2) => {
              publishedEvents.push(event);
              return Promise.resolve();
            },
            restore: () => Promise.resolve(),
            flush: () => Promise.resolve(),
          } as never;
        }
        if (serviceId === IAgentStateService) {
          let state = stateByAgentId.get(agentId);
          if (state === undefined) {
            state = new AgentStateService();
            stateByAgentId.set(agentId, state);
          }
          return state as never;
        }
        return undefined as never;
      },
    },
    dispose: () => {},
  });
  lifecycle = {
    _serviceBrand: undefined,
    onWillStartAgentTask: () => ({ dispose: () => {} }),
    runWillStartAgentTask: async () => {},
    onDidStopAgentTask: Event.None as KimiEvent<AgentTaskStopHookContext>,
    onDidCreate: Event.None as KimiEvent<AgentContext>,
    onDidCreateScope: Event.None as KimiEvent<AgentScopeCreatedEvent>,
    onWillClose: Event.None as KimiEvent<AgentContext>,
    onDidClose: Event.None as KimiEvent<AgentContext>,
    create: vi.fn(async (input = {}) => {
      if (options.createError !== undefined) throw options.createError;
      const agentId =
        input.agentId ??
        options.createAgentIds?.[created] ??
        `agent-child-${String(created + 1)}`;
      created += 1;
      const profileName = input.binding?.profile ?? 'coder';
      profileByAgentId.set(agentId, profileName);
      handles.set(agentId, handle(agentId));
      return contextFor(agentId);
    }),
    notifyAgentTaskStopped: vi.fn(),
    planSpawn: vi.fn(async () => {
      throw new Error('unexpected planSpawn');
    }),
    spawn: vi.fn(async () => {
      throw new Error('unexpected spawn');
    }),
    fork: vi.fn(async (source, input = {}) => {
      if (options.createError !== undefined) throw options.createError;
      const agentId =
        input.agentId ??
        options.createAgentIds?.[created] ??
        `agent-child-${String(created + 1)}`;
      created += 1;
      profileByAgentId.set(agentId, profileByAgentId.get(source.agentId) ?? 'coder');
      const createdHandle = handle(agentId);
      handles.set(agentId, createdHandle);
      return contextFor(agentId);
    }),
    run: vi.fn(async (agent, request, runOptions): Promise<AgentRunHandle> => {
      const completion =
        options.runCompletion?.(agent.agentId, request, runOptions) ??
        Promise.resolve({ summary: 'child result' });
      return {
        agentId: agent.agentId,
        completion,
        partialOutput: () => options.partialOutput?.(agent.agentId) ?? '',
      };
    }),
    get: vi.fn((agentId: string) => contextsByAgentId.get(agentId)),
    handleOf: vi.fn((agentId: string) => handles.get(agentId)),
    list: vi.fn(() => [...handles.keys()].map((agentId) => contextFor(agentId))),
    adopt: vi.fn((adopted) => {
      const adoptedHandle = adopted as IAgentScopeHandle;
      handles.set(adoptedHandle.id, adoptedHandle);
      return agentContextOf(adoptedHandle);
    }),
    remove: vi.fn(async (agent) => {
      handles.delete(agent.agentId);
    }),
    addHandle: (agentId, profileName, services, context) => {
      profileByAgentId.set(agentId, profileName);
      if (services !== undefined) {
        const existing = servicesByAgentId.get(agentId);
        servicesByAgentId.set(
          agentId,
          existing === undefined ? new Map(services) : new Map([...existing, ...services]),
        );
      }
      if (context !== undefined) contextsByAgentId.set(agentId, context);
      handles.set(agentId, handle(agentId));
    },
    publishedEvents,
  };
  return lifecycle;
}

function wireRealSubagentService(ctx: TestAgentContext, lifecycle: AgentLifecycleStub): void {
  const subagents = ctx.get(ISessionSubagentService);
  vi.spyOn(subagents, 'run').mockImplementation(lifecycle.run);
  lifecycle.addHandle(
    'main',
    'agent',
    new Map<unknown, unknown>([
      [IAgentLoopService, ctx.get(IAgentLoopService)],
      [IAgentEnvironmentService, ctx.get(IAgentEnvironmentService)],
    ]),
    ctx.get(IAgentScopeContext).agentContext,
  );
}

function agentTool(ctx: TestAgentContext): NativeAgentTool<SubagentToolInput, SubagentPrepared> {
  const tool = ctx.get(IAgentToolRegistryService).resolve('Agent');
  expect(tool).toBeDefined();
  return tool! as NativeAgentTool<SubagentToolInput, SubagentPrepared>;
}

function agentSwarmTool(ctx: TestAgentContext): NativeAgentTool<AgentSwarmToolInput> {
  const tool = ctx.get(IAgentToolRegistryService).resolve('AgentSwarm');
  expect(tool).toBeDefined();
  return tool! as NativeAgentTool<AgentSwarmToolInput>;
}

function agentSwarmToolInSwarmMode(ctx: TestAgentContext): NativeAgentTool<AgentSwarmToolInput> {
  ctx.get(IAgentSwarmService).enter('manual');
  return agentSwarmTool(ctx);
}

async function executeAgentTool(
  ctx: TestAgentContext,
  args: SubagentToolInput,
  inputSignal: AbortSignal = signal,
) {
  const handler = agentHandler(ctx, args, inputSignal);
  const onAbort = (): void => {
    void handler.stop(inputSignal.reason);
  };
  if (inputSignal.aborted) onAbort();
  else inputSignal.addEventListener('abort', onAbort, { once: true });
  try {
    const response = await handler;
    return {
      output: response.content.every((part) => part.type === 'text')
        ? response.content.map((part) => part.type === 'text' ? part.text : '').join('')
        : response.content,
      isError: 'detached' in response
        ? false
        : response.outcome.type === 'success' ? undefined : true,
    };
  } finally {
    inputSignal.removeEventListener('abort', onAbort);
  }
}

function agentHandler(ctx: TestAgentContext, args: SubagentToolInput, inputSignal?: AbortSignal) {
  const handler = ctx.get(IAgentToolExecutorService).executor.execute({
    type: 'function',
    id: 'call_agent_timeout',
    name: 'Agent',
    arguments: JSON.stringify(args),
  }, { origin: 'loop', turnId: 0 });
  if (inputSignal?.aborted === true) void handler.stop(inputSignal.reason);
  else inputSignal?.addEventListener('abort', () => {
    void handler.stop(inputSignal.reason);
  }, { once: true });
  return handler;
}

function currentAgentHandle(ctx: TestAgentContext, agentId: string): IAgentScopeHandle {
  return {
    id: agentId,
    kind: LifecycleScope.Agent,
    accessor: {
      get: ((serviceId: unknown) =>
        ctx.get(serviceId as never)) as IAgentScopeHandle['accessor']['get'],
    },
    dispose: () => {},
  };
}

function sessionMetadataStub(agents: Readonly<Record<string, AgentMeta>>): ISessionMetadata {
  return {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    effectiveCwd: '/tmp',
    onDidChangeMetadata: Event.None as ISessionMetadata['onDidChangeMetadata'],
    read: async () => ({
      id: 'test-session',
      createdAt: 0,
      updatedAt: 0,
      archived: false,
      agents,
    }),
    update: async () => {},
    updateSnapshot: async () => {},
    applyPromptMetadata: () => undefined,
    addVisibleClients: async () => undefined,
    setTitle: async () => {},
    setGeneratedTitleIfUncustomized: async () => false,
    setArchived: async () => {},
    registerAgent: async () => {},
    unregisterAgent: async () => {},
  };
}

function subagentMeta(parentAgentId = 'main'): AgentMeta {
  return {
    labels: { parentAgentId },
  };
}

function discoveredCatalog(): ISessionAgentProfileCatalog {
  const agent = normalizeAgentProfile({
    name: 'agent',
    description: 'Default agent',
    subagents: ['coder', 'explore', 'plan'],
    systemPrompt: () => 'agent',
  });
  const coder = normalizeAgentProfile({
    name: 'coder',
    description: 'Coder',
    systemPrompt: () => 'coder',
  });
  const reviewer = normalizeAgentProfile({
    name: 'reviewer',
    description: 'Reviewer',
    systemPrompt: () => 'reviewer',
  });
  const profiles = [agent, coder, reviewer];
  return {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    onDidChange: Event.None as ISessionAgentProfileCatalog['onDidChange'],
    get: (name) => profiles.find((profile) => profile.name === name),
    getDefault: () => agent,
    list: () => [...profiles],
    inspect: (name) => {
      const profile = profiles.find((candidate) => candidate.name === name);
      if (profile === undefined) return undefined;
      return {
        name,
        profile,
        sourceId: name === 'reviewer' ? 'workspace' : 'builtin',
        priority: 0,
        suppressed: [],
      };
    },
    load: async () => {},
    reload: async () => {},
  };
}

describe('SubagentToolInputSchema', () => {
  it('accepts the snake_case background parameter', () => {
    const parsed = SubagentToolInputSchema.parse({
      prompt: 'Investigate',
      description: 'Find cause',
      subagent_type: 'explore',
      run_in_background: true,
    });

    expect(parsed).toMatchObject({
      prompt: 'Investigate',
      description: 'Find cause',
      subagent_type: 'explore',
      run_in_background: true,
    });
  });

  it('exposes run_in_background and not runInBackground in the JSON schema', () => {
    const properties = agentSchemaProperties();

    expect(properties).toHaveProperty('run_in_background');
    expect(properties).not.toHaveProperty('runInBackground');
  });

  it('does not expose the timeout parameter in the JSON schema', () => {
    const properties = agentSchemaProperties();

    expect(properties).not.toHaveProperty('timeout');
  });

  it('exposes the model parameter as a free-form string in the JSON schema', () => {
    const properties = agentSchemaProperties<{ description?: string; type?: string; enum?: string[] }>();

    expect(properties['model']?.type).toBe('string');
    expect(properties['model']?.enum).toBeUndefined();
    expect(properties['model']?.description).toContain('<system-reminder>');
  });

  it('normalizes the default subagent type into tool args', () => {
    expect(
      SubagentToolInputSchema.parse({
        prompt: 'Investigate',
        description: 'Find cause',
      }).subagent_type,
    ).toBe('coder');
    expect(
      SubagentToolInputSchema.parse({
        prompt: 'Investigate',
        description: 'Find cause',
        subagent_type: '',
      }).subagent_type,
    ).toBe('coder');
    expect(
      SubagentToolInputSchema.parse({
        prompt: 'Continue',
        description: 'Continue work',
        resume: 'agent-existing',
      }).subagent_type,
    ).toBeUndefined();
  });

  it('does not expose the removed fork parameter in the JSON schema', () => {
    expect(agentSchemaProperties()).not.toHaveProperty('fork');
  });
});

describe('Agent tool description', () => {
  let ctx: TestAgentContext;

  afterEach(async () => {
    await ctx.dispose();
  });

  function agentDescription(): string {
    const tool = ctx.toolsData().find((entry) => entry.name === 'Agent');
    expect(tool).toBeDefined();
    return tool!.description;
  }

  it('omits WebSearch from every subagent when no search provider is configured', async () => {
    ctx = await openTestAgent();

    expect(ctx.get(IWebSearchProviderService).hasWebSearchProvider()).toBe(false);
    expect(ctx.get(IAgentToolRegistryService).resolve('WebSearch')).toBeDefined();
    expect(ctx.get(IAgentToolPolicyService).isToolSupported('WebSearch')).toBe(false);
    expect(agentDescription()).not.toContain('WebSearch');
    expect(agentDescription()).toContain('FetchURL');
  });

  it('activates and executes WebSearch when the active model provider declares searchUrl', async () => {
    const services = createKimiServices({
      searchResults: [{ title: 'Doc', url: 'https://example.test/doc', snippet: 'Body' }],
    });
    const fetchMock = vi.fn(services.fetch);
    vi.stubGlobal('fetch', fetchMock);
    ctx = await openTestAgent({
      initialConfig: {
        defaultModel: 'registry-kimi/k3',
        providers: {
          'registry-kimi': {
            type: 'kimi',
            baseUrl: 'https://registry.example.test/v1',
            apiKey: 'YOUR_API_KEY',
            searchUrl: 'https://registry.example.test/v1/search',
          },
        },
        models: {
          'registry-kimi/k3': {
            provider: 'registry-kimi',
            model: 'k3',
            maxContextSize: 131_072,
            capabilities: ['tool_use'],
          },
        },
      },
    });
    ctx.get(IAgentLoopService).update({ modelAlias: 'registry-kimi/k3' });
    await ctx.get(IAgentToolActivationService).activate();

    const webSearch = ctx.get(IAgentToolRegistryService).resolve('WebSearch');
    expect(webSearch).toBeDefined();
    expect(agentDescription()).toContain('WebSearch');

    const searchTool = ctx.get(IWebSearchTool);
    expect(searchTool.name).toBe('WebSearch');
    const result = await executeTool(searchTool, {
      turnId: 1,
      toolCallId: 'tc-1',
      args: { query: 'internal docs' },
      signal: new AbortController().signal,
    });
    expect(result.outcome).toEqual({ type: 'success' });
    expect(toolResultText(result)).toContain('https://example.test/doc');
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://registry.example.test/v1/search');
    expect(services.requests('search')).toHaveLength(1);
    services.verify();
  });

  it('keeps an unavailable contribution registered but omits it from descriptions', async () => {
    let available = true;
    ctx = await openTestAgent(appService(IWebSearchProviderService, {
      _serviceBrand: undefined,
      hasWebSearchProvider: () => available,
      getWebSearchProvider: () => undefined,
    }));
    expect(agentDescription()).toContain('WebSearch');
    expect(ctx.get(IAgentToolRegistryService).resolve('WebSearch')).toBeDefined();

    available = false;
    await ctx.get(IAgentToolActivationService).activate();
    expect(ctx.get(IAgentToolRegistryService).resolve('WebSearch')).toBeDefined();
    expect(agentDescription()).not.toContain('WebSearch');
  });

  it.each([
    { primary: true, secondary: true, expected: true },
    { primary: false, secondary: false, expected: false },
    { primary: true, secondary: false, expected: false },
    { primary: false, secondary: true, expected: true },
  ])('describes select_tools for eligible subagent models: $primary/$secondary', async ({
    primary, secondary, expected,
  }) => {
    ctx = await openTestAgent(
      {
        initialConfig: {
          secondaryModel: { models: { 'provider/child': '' } },
          models: {
            'provider/child': {
              provider: 'test-provider',
              model: 'child-model',
              maxContextSize: 262_144,
              capabilities: secondary ? ['tool_use', 'dynamically_loaded_tools'] : ['tool_use'],
            },
          },
        },
      },
      sessionService(ISessionAgentProfileCatalog, discoveredCatalog()),
    );
    ctx.configure({
      modelCapabilities: {
        ...ctx.get(IAgentLoopService).getModelCapabilities(),
        tool_use: true,
        dynamically_loaded_tools: primary,
      },
    });
    const profile = ctx.get(IAgentLoopService);
    await profile.applyBindingSnapshot({ ...profile.data(), subagents: ['reviewer'] });

    const tools = agentDescription().match(/- reviewer: [^\n]*\n  Tools: ([^\n]*)/)?.[1];
    expect(tools).toBeDefined();
    expect(tools!.split(', ').includes('select_tools')).toBe(expected);
  });

  it('preserves a user tool overriding an unavailable built-in contribution', async () => {
    ctx = await openTestAgent();
    expect(ctx.get(IWebSearchProviderService).hasWebSearchProvider()).toBe(false);
    ctx.get(IAgentUserToolService).register({
      name: 'WebSearch',
      description: 'Search with a user-provided service.',
      parameters: { type: 'object', properties: {} },
    });

    await ctx.get(IAgentToolActivationService).activate();

    expect(ctx.get(IAgentToolRegistryService).listReferences()).toContainEqual({
      name: 'WebSearch', source: 'user',
    });
    expect(agentDescription()).toContain('WebSearch');
  });

  it('filters descriptions by the inherited environment capabilities without churning the registry', async () => {
    ctx = await openTestAgent();
    const environment = ctx.get(IAgentEnvironmentService);
    vi.spyOn(environment, 'isAvailable').mockImplementation((required = []) => !required.includes('fs'));

    for (const name of ['Edit', 'Write', 'Glob', 'Grep']) {
      expect(agentDescription()).not.toMatch(new RegExp(`Tools:.*\\b${name}\\b`));
    }
    expect(agentDescription()).toMatch(/Tools:.*\bBash\b/);
    await ctx.get(IAgentToolActivationService).activate();
    expect(ctx.get(IAgentToolRegistryService).resolve('Edit')).toBeDefined();
    expect(ctx.get(IAgentToolRegistryService).resolve('Bash')).toBeDefined();

    vi.mocked(environment.isAvailable).mockReturnValue(true);
    expect(agentDescription()).toMatch(/Tools:.*\bEdit\b/);
  });

  it.each([false, true])('uses the NotifyUser contribution condition when enabled=%s', async (enabled) => {
    ctx = await openTestAgent(sessionService(ISessionNotify, {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      enabled,
    }));

    expect(agentDescription().includes('NotifyUser')).toBe(enabled);
    expect(ctx.get(IAgentToolRegistryService).resolve('NotifyUser')).toBeDefined();
    expect(ctx.get(IAgentToolPolicyService).isToolSupported('NotifyUser')).toBe(enabled);
  });

  it('renders caller model tools without a pool', async () => {
    ctx = await openTestAgent();
    ctx.configure({
      modelCapabilities: {
        image_in: true,
        video_in: false,
        audio_in: false,
        thinking: false,
        tool_use: true,
        maxContextSize: 0,
      },
    });
    await ctx.get(IEventDispatcher).flush();

    const description = agentDescription();

    expect(description).toContain('Tools: Bash, Read, ReadMediaFile, Glob, Grep, FetchURL');
    expect(description).toContain('Tools: Bash, CronCreate, CronDelete, CronList, Edit');
  });

  it('omits unregistered tools from subagent type descriptions', async () => {
    ctx = await openTestAgent();

    const description = agentDescription();

    expect(description).toContain('Available agent types');
    expect(description).not.toContain('ReadMediaFile');
    expect(description).toContain('Tools: Bash, Read, Glob, Grep, FetchURL');
  });

  it('lists ReadMediaFile when a selectable pool model has image input even if the primary model does not', async () => {
    ctx = await openTestAgent({
      initialConfig: {
        secondaryModel: {
          models: { 'provider/vision': 'vision-capable model' },
        },
        models: {
          'provider/vision': {
            provider: 'test-provider',
            model: 'vision-model',
            maxContextSize: 262_144,
            capabilities: ['image_in'],
          },
        },
      },
    });

    const description = agentDescription();

    expect(description).toContain('ReadMediaFile');
  });

  it('lists ReadMediaFile when follow_main offers a vision-capable caller model', async () => {
    ctx = await openTestAgent({
      initialConfig: {
        secondaryModel: {
          followMain: true,
          models: { 'provider/plain': 'text-only model' },
        },
        models: {
          'provider/plain': {
            provider: 'test-provider',
            model: 'plain-model',
            maxContextSize: 262_144,
            capabilities: [],
          },
        },
      },
    });
    ctx.configure({
      modelCapabilities: {
        image_in: true,
        video_in: false,
        audio_in: false,
        thinking: false,
        tool_use: true,
        maxContextSize: 0,
      },
    });
    await ctx.get(IEventDispatcher).flush();

    expect(agentDescription()).toContain('ReadMediaFile');
  });

  it('omits ReadMediaFile from subagent types in a new session with read_media_merged enabled', async () => {
    ctx = await openTestAgent(
      {
        initialConfig: {
          secondaryModel: {
            models: { 'provider/vision': 'vision-capable model' },
          },
          models: {
            'provider/vision': {
              provider: 'test-provider',
              model: 'vision-model',
              maxContextSize: 262_144,
              capabilities: ['image_in'],
            },
          },
        },
      },
      appService(IFlagService, stubFlag((id) => id === READ_MEDIA_MERGED_FLAG_ID)),
    );

    const description = agentDescription();

    expect(description).not.toContain('ReadMediaFile');
  });

  it('omits ReadMediaFile when the tool policy disables it even with a vision-capable pool model', async () => {
    ctx = await openTestAgent({
      initialConfig: {
        secondaryModel: {
          models: { 'provider/vision': 'vision-capable model' },
        },
        models: {
          'provider/vision': {
            provider: 'test-provider',
            model: 'vision-model',
            maxContextSize: 262_144,
            capabilities: ['image_in'],
          },
        },
        tools: { disabled: ['ReadMediaFile'] },
      },
    });

    const description = agentDescription();

    expect(description).not.toContain('ReadMediaFile');
  });

  it('omits caller-only ReadMediaFile from subagent types', async () => {
    ctx = await openTestAgent({
      initialConfig: {
        secondaryModel: { models: { 'provider/text': '' } },
        models: {
          'provider/text': {
            provider: 'test-provider',
            model: 'text-model',
            maxContextSize: 262_144,
          },
        },
      },
    });
    ctx.configure({
      modelCapabilities: {
        image_in: true,
        video_in: false,
        audio_in: false,
        thinking: false,
        tool_use: true,
        maxContextSize: 0,
      },
    });
    await ctx.get(IEventDispatcher).flush();

    const description = agentDescription();

    expect(description).not.toContain('ReadMediaFile');
  });

  it('preserves glob tool patterns that do not end with an asterisk', async () => {
    const caller = normalizeAgentProfile({
      name: 'caller',
      description: 'Caller',
      systemPrompt: () => 'caller',
    });
    const globber = normalizeAgentProfile({
      name: 'globber',
      description: 'Globber',
      tools: ['Read', 'mcp__server__get_?_details'],
      systemPrompt: () => 'globber',
    });
    const profiles = [caller, globber];
    const catalog: ISessionAgentProfileCatalog = {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      onDidChange: Event.None as ISessionAgentProfileCatalog['onDidChange'],
      get: (name) => profiles.find((profile) => profile.name === name),
      getDefault: () => caller,
      list: () => profiles,
      inspect: () => undefined,
      load: async () => {},
      reload: async () => {},
    };
    ctx = await openTestAgent(sessionService(ISessionAgentProfileCatalog, catalog));

    const description = agentDescription();

    expect(description).toContain('- globber: Globber');
    expect(description).toContain('mcp__server__get_?_details');
  });

  it('preserves extglob tool patterns', async () => {
    const caller = normalizeAgentProfile({
      name: 'caller',
      description: 'Caller',
      systemPrompt: () => 'caller',
    });
    const globber = normalizeAgentProfile({
      name: 'globber',
      description: 'Globber',
      tools: ['Read', 'mcp__server__@(read|write)'],
      systemPrompt: () => 'globber',
    });
    const profiles = [caller, globber];
    const catalog: ISessionAgentProfileCatalog = {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      onDidChange: Event.None as ISessionAgentProfileCatalog['onDidChange'],
      get: (name) => profiles.find((profile) => profile.name === name),
      getDefault: () => caller,
      list: () => profiles,
      inspect: () => undefined,
      load: async () => {},
      reload: async () => {},
    };
    ctx = await openTestAgent(sessionService(ISessionAgentProfileCatalog, catalog));

    const description = agentDescription();

    expect(description).toContain('- globber: Globber');
    expect(description).toContain('mcp__server__@(read|write)');
  });

  it('does not offer the default agent type to the builtin default caller', async () => {
    ctx = await openTestAgent();

    const description = agentDescription();

    expect(description).toContain('- coder:');
    expect(description).toContain('- explore:');
    expect(description).not.toContain('- agent:');
  });

  it('lists discovered custom agents for the main agent alongside the builtin allowlist', async () => {
    ctx = await openTestAgent(sessionService(ISessionAgentProfileCatalog, discoveredCatalog()));
    await ctx.get(IAgentLoopService).bindProfile({ profile: 'agent', model: 'mock-model' });

    const description = agentDescription();

    expect(description).toContain('- reviewer: Reviewer');
    expect(description).toContain('- coder: Coder');
    expect(description).not.toContain('- agent: Default agent');
  });

  it('renders global tool restrictions in subagent type descriptions', async () => {
    ctx = await openTestAgent(
      configServices(() => ({
        providers: {},
        tools: { disabled: ['Bash'] },
      })),
    );

    const description = agentDescription();
    const coderTools = description
      .split('\n')
      .find((line) => line.startsWith('  Tools:') && line.includes('CronCreate'));

    expect(coderTools).toBeDefined();
    expect(coderTools).not.toContain('Bash');
  });

  it('lists contributed tools the caller profile does not activate', async () => {
    const callerData = {
      profileName: 'orchestrator',
      activeToolNames: ['Agent', 'Bash', 'Read'],
      disallowedTools: [],
      subagents: ['agent'],
    } as unknown as ProfileData;
    const loop = stubLoopWithHooks();
    ctx = await openTestAgent(
      { autoConfigure: false },
      agentService(IAgentLoopService, {
        ...loop,
        data: () => callerData,
        getModelCapabilities: () => ({}),
        onDidChange: Event.None,
      } as unknown as IAgentLoopService),
      configServices(() => ({
        providers: {},
        tools: { disabled: ['Write'] },
      })),
    );

    const description = agentDescription();
    const agentTools = description.match(/- agent: [^\n]*\n  Tools: ([^\n]*)/)?.[1];

    expect(agentTools).toBeDefined();
    expect(agentTools).toContain('AgentSwarm');
    expect(agentTools).not.toContain('Write');
  });

  it('renders effective tools after applying disallowedTools', async () => {
    const restricted: AgentProfile = normalizeAgentProfile({
      name: 'restricted',
      description: 'Restricted agent',
      tools: ['Bash', 'Read', 'mcp__github__*'],
      disallowedTools: ['Bash', 'mcp__github__*'],
      systemPrompt: () => 'restricted',
    });
    const allowAllExcept: AgentProfile = normalizeAgentProfile({
      name: 'allow-all-except',
      description: 'Allow all except one',
      disallowedTools: ['Bash'],
      systemPrompt: () => 'allow all except',
    });
    const profiles = [restricted, allowAllExcept];
    const catalog: ISessionAgentProfileCatalog = {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      onDidChange: Event.None as ISessionAgentProfileCatalog['onDidChange'],
      get: (name) => profiles.find((profile) => profile.name === name),
      getDefault: () => restricted,
      list: () => profiles,
      inspect: () => undefined,
      load: async () => {},
      reload: async () => {},
    };
    ctx = await openTestAgent(sessionService(ISessionAgentProfileCatalog, catalog));

    const description = agentDescription();

    expect(description).toContain('- restricted: Restricted agent\n  Tools: Read');
    const allowAllExceptTools = description
      .split('\n')
      .find((line) => line.startsWith('  Tools:') && line.includes('TaskList'));
    expect(allowAllExceptTools).toBeDefined();
    expect(allowAllExceptTools).not.toContain('Bash');
    expect(allowAllExceptTools).not.toContain('WebSearch');
    expect(description).not.toContain('Tools: Bash, Read, mcp__github__*');
  });

  it('lists only subagent types allowed by the caller profile', async () => {
    const caller: AgentProfile = normalizeAgentProfile({
      name: 'orchestrator',
      description: 'Orchestrator',
      subagents: ['explore'],
      systemPrompt: () => 'orchestrator',
    });
    const coder: AgentProfile = normalizeAgentProfile({
      name: 'coder',
      description: 'Coder',
      systemPrompt: () => 'coder',
    });
    const explore: AgentProfile = normalizeAgentProfile({
      name: 'explore',
      description: 'Explorer',
      tools: ['Read'],
      systemPrompt: () => 'explore',
    });
    const profiles = [caller, coder, explore];
    const catalog: ISessionAgentProfileCatalog = {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      onDidChange: Event.None as ISessionAgentProfileCatalog['onDidChange'],
      get: (name) => profiles.find((profile) => profile.name === name),
      getDefault: () => caller,
      list: () => [coder, explore],
      inspect: () => undefined,
      load: async () => {},
      reload: async () => {},
    };
    ctx = await openTestAgent(sessionService(ISessionAgentProfileCatalog, catalog));

    const description = agentDescription();

    expect(description).toContain('- explore: Explorer');
    expect(description).not.toContain('- coder: Coder');
  });

  it('lists subagent types from the persisted binding instead of the current catalog profile', async () => {
    const caller: AgentProfile = normalizeAgentProfile({
      name: 'orchestrator',
      description: 'Orchestrator',
      subagents: ['coder'],
      systemPrompt: () => 'orchestrator',
    });
    const coder: AgentProfile = normalizeAgentProfile({
      name: 'coder',
      description: 'Coder',
      systemPrompt: () => 'coder',
    });
    const explore: AgentProfile = normalizeAgentProfile({
      name: 'explore',
      description: 'Explorer',
      systemPrompt: () => 'explore',
    });
    const catalog: ISessionAgentProfileCatalog = {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      onDidChange: Event.None as ISessionAgentProfileCatalog['onDidChange'],
      get: (name) => [caller, coder, explore].find((profile) => profile.name === name),
      getDefault: () => caller,
      list: () => [coder, explore],
      inspect: () => undefined,
      load: async () => {},
      reload: async () => {},
    };
    ctx = await openTestAgent(sessionService(ISessionAgentProfileCatalog, catalog));
    await ctx.get(IAgentLoopService).applyBindingSnapshot({
      profileName: 'deleted-profile',
      thinkingLevel: 'off',
      systemPrompt: 'persisted prompt',
      subagents: ['explore'],
    });

    const description = agentDescription();

    expect(description).toContain('- explore: Explorer');
    expect(description).not.toContain('- coder: Coder');
  });

  it('freezes the subagent type list once the profile catalog is ready until invalidated', async () => {
    const caller: AgentProfile = normalizeAgentProfile({
      name: 'orchestrator',
      description: 'Orchestrator',
      systemPrompt: () => 'orchestrator',
    });
    const coder: AgentProfile = normalizeAgentProfile({
      name: 'coder',
      description: 'Coder',
      systemPrompt: () => 'coder',
    });
    const explore: AgentProfile = normalizeAgentProfile({
      name: 'explore',
      description: 'Explorer',
      systemPrompt: () => 'explore',
    });
    const profiles = [coder];
    const catalog: ISessionAgentProfileCatalog = {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      onDidChange: Event.None as ISessionAgentProfileCatalog['onDidChange'],
      get: (name) => [caller, ...profiles].find((profile) => profile.name === name),
      getDefault: () => caller,
      list: () => [...profiles],
      inspect: () => undefined,
      load: async () => {},
      reload: async () => {},
    };
    ctx = await openTestAgent(sessionService(ISessionAgentProfileCatalog, catalog));
    expect(agentDescription()).toContain('- coder: Coder');
    await Promise.resolve();

    const frozen = agentDescription();
    expect(frozen).toContain('- coder: Coder');

    profiles.splice(0, 1, { ...coder, description: 'Updated coder' }, explore);
    const after = agentDescription();
    expect(after).toBe(frozen);
    expect(after).not.toContain('- explore: Explorer');

    ctx.get(ISubagentTool).invalidateProfileDescriptions();
    expect(agentDescription()).toContain('- coder: Updated coder');
    expect(agentDescription()).toContain('- explore: Explorer');
  });

  it('reflects the current catalog list in the description before the catalog is ready', async () => {
    const caller: AgentProfile = normalizeAgentProfile({
      name: 'orchestrator',
      description: 'Orchestrator',
      systemPrompt: () => 'orchestrator',
    });
    const coder: AgentProfile = normalizeAgentProfile({
      name: 'coder',
      description: 'Coder',
      systemPrompt: () => 'coder',
    });
    const explore: AgentProfile = normalizeAgentProfile({
      name: 'explore',
      description: 'Explorer',
      systemPrompt: () => 'explore',
    });
    const profiles = [coder];
    let resolveReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    const catalog: ISessionAgentProfileCatalog = {
      _serviceBrand: undefined,
      ready,
      onDidChange: Event.None as ISessionAgentProfileCatalog['onDidChange'],
      get: (name) => [caller, ...profiles].find((profile) => profile.name === name),
      getDefault: () => caller,
      list: () => [...profiles],
      inspect: () => undefined,
      load: async () => {},
      reload: async () => {},
    };
    ctx = await openTestAgent(sessionService(ISessionAgentProfileCatalog, catalog));

    expect(agentDescription()).toContain('- coder: Coder');
    profiles.push(explore);
    expect(agentDescription()).toContain('- explore: Explorer');

    resolveReady();
    await ready;
  });

  it('renders the available agent types section', async () => {
    ctx = await openTestAgent();

    expect(agentDescription()).toContain('Available agent types');
  });

  function agentParameters(): Record<string, unknown> {
    const tool = ctx.toolsData().find((entry) => entry.name === 'Agent');
    expect(tool?.parameters).toBeDefined();
    return tool!.parameters!;
  }

  it.each([
    { name: 'no secondary_model section', secondaryModel: undefined },
    {
      name: 'a single-entry pool table',
      secondaryModel: { models: { 'provider/fast': 'fast' } },
    },
    {
      name: 'a multi-entry pool table',
      secondaryModel: {
        models: { 'provider/fast': 'fast and cheap', 'provider/smart': 'hard tasks' },
      },
    },
  ])('keeps model in parameters and omits Available models from description for $name', async ({ secondaryModel }) => {
    ctx = await openTestAgent({
      initialConfig: {
        secondaryModel,
        models: POOL_MODEL_ENTRIES,
      },
    });

    const properties = agentParameters()['properties'] as Record<
      string,
      { type?: string; enum?: unknown }
    >;
    expect(properties['model']?.type).toBe('string');
    expect(properties['model']?.enum).toBeUndefined();
    expect(agentDescription()).not.toContain('Available models');
  });
});

describe('subagent models reminder', () => {
  const model = useTestkitModel();
  let ctx: TestAgentContext;

  afterEach(async () => {
    await ctx.dispose();
  });

  function subagentModelReminders(): string[] {
    return ctx
      .get(IAgentLoopService)
      .history()
      .filter(
        (message) =>
          message.origin?.kind === 'injection' && message.origin.variant === 'subagent_models',
      )
      .flatMap((message) =>
        message.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])),
      );
  }

  async function runTurn(prompt: string): Promise<void> {
    model().script(say('ok'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: prompt }] });
    await ctx.untilTurnEnd();
  }

  function notice(...body: string[]): string {
    return [
      '<system-reminder>',
      'Subagent model notice (replaces any earlier one).',
      '',
      ...body,
      '</system-reminder>',
    ].join('\n');
  }

  const PINNED_HEADER =
    'Every new subagent runs on this model, bound automatically (omit the model parameter):';
  const CHOICE_HEADER = 'Available subagent models (pass one via model for every new subagent):';
  const INHERITING_NOTICE = notice(
    'No subagent model is configured now: new subagents inherit your model and thinking effort. Omit the model parameter.',
  );
  const UNAVAILABLE_NOTICE = notice(
    'No subagent model is currently available from [secondary_model]: spawning subagents will fail until a candidate model is added or follow_main is enabled.',
  );

  it.each([
    { name: 'without a pool', secondaryModel: undefined },
    {
      name: 'when follow_main is the only candidate',
      secondaryModel: { followMain: true, providers: ['empty-provider'] },
    },
  ])('stays silent $name, including across main model switches', async ({ secondaryModel }) => {
    ctx = await openTestAgent(
      { model: model() },
      modelProviderServices(modelCatalogResolving('mock-model', 'provider/smart')),
      { initialConfig: { secondaryModel, models: POOL_MODEL_ENTRIES } },
    );
    await ctx.get(IAgentLoopService).bindProfile({ profile: 'agent', model: 'mock-model' });

    await runTurn('turn 1');
    await ctx.get(IAgentLoopService).setModel('provider/smart');
    await runTurn('turn 2');
    expect(subagentModelReminders()).toEqual([]);
  });

  it('announces a single pinned model as bound automatically, then the list once multiple candidates exist', async () => {
    ctx = await openTestAgent(
      { model: model() },
      modelProviderServices(modelCatalogResolving('mock-model', 'provider/fast', 'provider/smart')),
      {
        initialConfig: {
          secondaryModel: {
            rule: 'Prefer fast.',
            models: { 'provider/fast': 'fast and cheap' },
          },
          models: POOL_MODEL_ENTRIES,
        },
      },
    );
    await ctx.get(IAgentLoopService).bindProfile({ profile: 'agent', model: 'mock-model' });

    await runTurn('turn 1');
    expect(subagentModelReminders()).toEqual([
      notice(PINNED_HEADER, '- provider/fast: fast and cheap'),
    ]);

    await (ctx.get(IConfigService) as StubConfigService).replace(SECONDARY_MODEL_SECTION, {
      rule: 'Prefer fast.',
      models: { 'provider/fast': 'fast and cheap', 'provider/smart': 'hard tasks' },
    });
    await runTurn('turn 2');
    await runTurn('turn 3');
    expect(subagentModelReminders().slice(1)).toEqual([
      notice(
        CHOICE_HEADER,
        '- provider/fast: fast and cheap',
        '- provider/smart: hard tasks',
        '',
        'Selection rule:',
        'Prefer fast.',
      ),
    ]);
  });

  it('announces every binding change between a pinned model, inheritance, and an unavailable pool', async () => {
    ctx = await openTestAgent(
      { model: model() },
      modelProviderServices(modelCatalogResolving('mock-model', 'provider/fast', 'provider/smart')),
      {
        initialConfig: {
          secondaryModel: { models: { 'provider/fast': 'fast and cheap' } },
          models: POOL_MODEL_ENTRIES,
        },
      },
    );
    await ctx.get(IAgentLoopService).bindProfile({ profile: 'agent', model: 'mock-model' });
    const config = ctx.get(IConfigService) as StubConfigService;

    await runTurn('turn 1');
    await config.replace(SECONDARY_MODEL_SECTION, { models: { 'provider/smart': 'hard tasks' } });
    await runTurn('turn 2');
    await config.replace(SECONDARY_MODEL_SECTION, null);
    await runTurn('turn 3');
    await config.replace(SECONDARY_MODEL_SECTION, { providers: ['empty-provider'] });
    await runTurn('turn 4');
    await config.replace(SECONDARY_MODEL_SECTION, {
      followMain: true,
      providers: ['empty-provider'],
    });
    await runTurn('turn 5');
    await runTurn('turn 6');

    expect(subagentModelReminders()).toEqual([
      notice(PINNED_HEADER, '- provider/fast: fast and cheap'),
      notice(PINNED_HEADER, '- provider/smart: hard tasks'),
      INHERITING_NOTICE,
      UNAVAILABLE_NOTICE,
      INHERITING_NOTICE,
    ]);
  });

  it('replaces a list recorded by an older version once after the session is restored', async () => {
    ctx = await openTestAgent(
      { model: model() },
      modelProviderServices(modelCatalogResolving('mock-model', 'provider/fast')),
      {
        initialConfig: {
          secondaryModel: { models: { 'provider/fast': '' } },
          models: POOL_MODEL_ENTRIES,
        },
      },
    );
    const loop = ctx.get(IAgentLoopService);
    await loop.bindProfile({ profile: 'agent', model: 'mock-model' });
    const recorded =
      '<system-reminder>\nAvailable subagent models (pass via model):\n- provider/fast [default]\n</system-reminder>';
    loop.remind(
      historyEntryFromContext({
        role: 'user',
        content: [{ type: 'text', text: recorded }],
        origin: {
          kind: 'injection',
          variant: 'subagent_models',
          disclosure: { defaultModel: 'provider/fast', models: { 'provider/fast': '' } },
        },
      }),
    );

    await runTurn('turn 1');
    await runTurn('turn 2');
    expect(subagentModelReminders()).toEqual([recorded, notice(PINNED_HEADER, '- provider/fast')]);
  });

  it('renders the pool in catalog order with descriptions, and updates live when secondary_model changes without mutating tool definitions', async () => {
    ctx = await openTestAgent(
      { model: model() },
      modelProviderServices(modelCatalogResolving('mock-model', 'provider/fast', 'provider/smart')),
      {
        initialConfig: {
          secondaryModel: {
            models: {
              'provider/fast': 'fast and cheap',
              'mock-model': 'the main model, great at hard things',
              'provider/smart': '',
            },
          },
          models: POOL_MODEL_ENTRIES,
        },
      },
    );
    await ctx.get(IAgentLoopService).bindProfile({ profile: 'agent', model: 'mock-model' });

    await runTurn('turn 1');
    const initialTools = JSON.stringify(ctx.toolsData());
    expect(subagentModelReminders()).toEqual([
      notice(
        CHOICE_HEADER,
        '- mock-model: the main model, great at hard things',
        '- provider/fast: fast and cheap',
        '- provider/smart',
      ),
    ]);

    await (ctx.get(IConfigService) as StubConfigService).replace(SECONDARY_MODEL_SECTION, {
      models: {
        'provider/fast': 'updated fast description',
        'provider/smart': 'updated smart description',
      },
    });
    await runTurn('turn 2');
    expect(JSON.stringify(ctx.toolsData())).toBe(initialTools);
    expect(subagentModelReminders()).toHaveLength(2);
    expect(subagentModelReminders()[1]).toBe(
      notice(
        CHOICE_HEADER,
        '- provider/fast: updated fast description',
        '- provider/smart: updated smart description',
      ),
    );

    await (ctx.get(IConfigService) as StubConfigService).replace(SECONDARY_MODEL_SECTION, null);
    await runTurn('turn 3');
    expect(subagentModelReminders()).toHaveLength(3);
    expect(subagentModelReminders()[2]).toBe(INHERITING_NOTICE);

    await runTurn('turn 4');
    expect(subagentModelReminders()).toHaveLength(3);
  });

  it('stays silent when a model leaves and rejoins the catalog in a new position, and lists the new order at the next real change', async () => {
    ctx = await openTestAgent(
      { model: model() },
      modelProviderServices(modelCatalogResolving('mock-model', 'provider/fast', 'provider/smart')),
      {
        initialConfig: {
          secondaryModel: {
            models: { 'provider/fast': 'fast and cheap', 'provider/smart': 'hard tasks' },
          },
          models: POOL_MODEL_ENTRIES,
        },
      },
    );
    await ctx.get(IAgentLoopService).bindProfile({ profile: 'agent', model: 'mock-model' });

    await runTurn('turn 1');
    expect(subagentModelReminders()).toEqual([
      notice(CHOICE_HEADER, '- provider/fast: fast and cheap', '- provider/smart: hard tasks'),
    ]);

    const config = ctx.get(IConfigService) as StubConfigService;
    const mainRecord = ctx.get(IProviderCatalogService).getModelRecord('mock-model')!;
    const withoutFast = {
      'mock-model': mainRecord,
      'provider/smart': POOL_MODEL_ENTRIES['provider/smart'],
    };
    await config.replace(MODELS_SECTION, withoutFast);
    await config.replace(MODELS_SECTION, {
      ...withoutFast,
      'provider/fast': POOL_MODEL_ENTRIES['provider/fast'],
    });
    await runTurn('turn 2');
    expect(subagentModelReminders()).toHaveLength(1);

    await config.replace(SECONDARY_MODEL_SECTION, {
      models: { 'provider/fast': 'fast and cheap', 'provider/smart': 'hardest tasks' },
    });
    await runTurn('turn 3');
    expect(subagentModelReminders()).toHaveLength(2);
    expect(subagentModelReminders()[1]).toContain(
      '- provider/smart: hardest tasks\n- provider/fast: fast and cheap\n',
    );
  });

  it('skips leaf profiles that have no active subagent-spawning tools', async () => {
    ctx = await openTestAgent({ model: model() }, {
      initialConfig: {
        secondaryModel: {
          models: { 'provider/fast': 'fast and cheap', 'provider/smart': 'hard tasks' },
        },
        models: POOL_MODEL_ENTRIES,
      },
    });
    await ctx.get(IAgentLoopService).bindProfile({ profile: 'explore', model: 'mock-model' });

    await runTurn('explore turn');
    expect(subagentModelReminders()).toEqual([]);
  });

  it('lists inherit with the current main model for follow_main, re-announcing on catalog, config, and main-model changes while staying silent without follow_main', async () => {
    ctx = await openTestAgent(
      { model: model() },
      modelProviderServices(modelCatalogResolving('mock-model', 'provider/fast', 'provider/smart')),
      {
        initialConfig: {
          secondaryModel: {
            followMain: true,
            providers: ['test-provider'],
            rule: 'Use fast for search, smart for hard bugs.',
            models: {
              'mock-model': 'deep reasoning',
              'provider/fast': { description: 'fast and cheap', effort: 'low' },
            },
          },
          models: { 'provider/fast': POOL_MODEL_ENTRIES['provider/fast'] },
        },
      },
    );
    await ctx.get(IAgentLoopService).bindProfile({ profile: 'agent', model: 'mock-model' });

    await runTurn('turn 1');
    expect(subagentModelReminders()).toEqual([
      notice(
        CHOICE_HEADER,
        '- inherit: inherits your current model (mock-model) and thinking effort',
        '- mock-model: deep reasoning',
        '- provider/fast [effort: low]: fast and cheap',
        '',
        'Selection rule:',
        'Use fast for search, smart for hard bugs.',
      ),
    ]);

    const config = ctx.get(IConfigService) as StubConfigService;
    const mainRecord = ctx.get(IProviderCatalogService).getModelRecord('mock-model')!;
    await config.replace(MODELS_SECTION, { 'mock-model': mainRecord, ...POOL_MODEL_ENTRIES });
    await runTurn('turn 2');
    expect(subagentModelReminders()).toHaveLength(2);
    expect(subagentModelReminders()[1]).toContain('- provider/smart\n');

    await ctx.get(IAgentLoopService).setModel('provider/smart');
    await runTurn('turn 3');
    expect(subagentModelReminders()).toHaveLength(3);
    expect(subagentModelReminders()[2]).toContain(
      '- inherit: inherits your current model (provider/smart) and thinking effort\n',
    );

    await config.replace(SECONDARY_MODEL_SECTION, {
      followMain: true,
      models: {
        'provider/smart': { description: 'deep', effort: 'high' },
        'provider/fast': 'fast and cheap',
      },
    });
    await runTurn('turn 4');
    expect(subagentModelReminders()[3]).toContain(
      '- inherit: inherits your current model (provider/smart) and thinking effort\n- provider/fast: fast and cheap\n- provider/smart [effort: high]: deep',
    );

    await config.replace(SECONDARY_MODEL_SECTION, {
      followMain: true,
      models: {
        'provider/smart': { description: 'deep', effort: 'off' },
        'provider/fast': 'fast and cheap',
      },
    });
    await runTurn('turn 5');
    expect(subagentModelReminders()[4]).toContain(
      '- inherit: inherits your current model (provider/smart) and thinking effort\n- provider/fast: fast and cheap\n- provider/smart [effort: off]: deep',
    );

    await ctx.get(IAgentLoopService).setModel('mock-model');
    await runTurn('turn 6');
    expect(subagentModelReminders()).toHaveLength(6);
    expect(subagentModelReminders()[5]).toContain(
      '- inherit: inherits your current model (mock-model) and thinking effort\n',
    );

    await config.replace(SECONDARY_MODEL_SECTION, { models: { 'provider/fast': '' } });
    await runTurn('turn 7');
    await ctx.get(IAgentLoopService).setModel('provider/smart');
    await runTurn('turn 8');
    expect(subagentModelReminders()).toHaveLength(7);
    expect(subagentModelReminders()[6]).toBe(notice(PINNED_HEADER, '- provider/fast'));
  });

  it('announces spawn failure when a multi-candidate pool is replaced by providers with no models', async () => {
    ctx = await openTestAgent({ model: model() }, modelProviderServices(modelCatalogResolving('mock-model')), {
      initialConfig: {
        secondaryModel: {
          models: { 'provider/fast': 'fast and cheap', 'provider/smart': 'hard tasks' },
        },
        models: POOL_MODEL_ENTRIES,
      },
    });
    await ctx.get(IAgentLoopService).bindProfile({ profile: 'agent', model: 'mock-model' });

    await runTurn('turn 1');
    expect(subagentModelReminders()).toHaveLength(1);

    const config = ctx.get(IConfigService) as StubConfigService;
    await config.replace(SECONDARY_MODEL_SECTION, { providers: ['empty-provider'] });
    await runTurn('turn 2');
    expect(subagentModelReminders()[1]).toBe(UNAVAILABLE_NOTICE);
  });
});

describe('tool parameter schemas', () => {
  let ctx: TestAgentContext;

  afterEach(async () => {
    await ctx.dispose();
  });

  function expectObjectParameters(): void {
    const tools = ctx.toolsData();
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      expect(tool.parameters?.['type'], `parameters of tool "${tool.name}"`).toBe('object');
    }
  }

  it('exposes a top-level object type for every registered tool', async () => {
    ctx = await openTestAgent();

    expectObjectParameters();
  });

  it('exposes a top-level object type for every registered tool with all experimental flags on', async () => {
    ctx = await openTestAgent(appService(IFlagService, stubFlag(() => true)));

    expectObjectParameters();
  });

  it('normalizes missing object type and properties when registering external tool schemas', async () => {
    ctx = await openTestAgent();
    const registry = ctx.get(IAgentToolRegistryService);
    const validParameters = { type: 'object', properties: { x: { type: 'string' } }, additionalProperties: false };
    const anyOf = [
      { type: 'object', properties: { a: { type: 'string' } } },
      { type: 'object', properties: { b: { type: 'number' } } },
    ];
    const register = (name: string, parameters: Record<string, unknown>): AnyNativeExecutableTool => {
      const tool: AnyNativeExecutableTool = {
        name,
        description: name,
        parameters,
        prepare: () => ({ type: 'execute', prepared: { approvalRule: name } }),
        execute: () => textToolReturn('ok'),
      };
      registry.register(tool, { source: 'user' });
      return tool;
    };

    const typedObjectParameters = { type: 'object', additionalProperties: true };
    register('EmptySchema', {});
    register('UntypedProperties', { properties: { query: { type: 'string' } }, required: ['query'] });
    register('AlreadyTypedObject', typedObjectParameters);
    register('UnionWithoutType', { anyOf });
    register('NonObjectType', { type: 'string' });
    const validTool = register('AlreadyValid', validParameters);
    const noParametersTool: AnyNativeExecutableTool = {
      name: 'NoParameters',
      description: 'NoParameters',
      parameters: undefined as unknown as Record<string, unknown>,
      prepare: () => ({ type: 'execute', prepared: { approvalRule: 'NoParameters' } }),
      execute: () => textToolReturn('ok'),
    };
    registry.register(noParametersTool, { source: 'user' });

    const byName = new Map(ctx.toolsData().map((tool) => [tool.name, tool]));
    expect(byName.get('EmptySchema')?.parameters).toEqual({ type: 'object', properties: {} });
    expect(byName.get('UntypedProperties')?.parameters).toEqual({
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    });
    expect(byName.get('AlreadyTypedObject')?.parameters).toBe(typedObjectParameters);
    expect(byName.get('UnionWithoutType')?.parameters).toEqual({ type: 'object', properties: {}, anyOf });
    expect(byName.get('NonObjectType')?.parameters).toEqual({ type: 'string' });
    expect(byName.get('AlreadyValid')?.parameters).toBe(validParameters);
    expect(registry.resolve('AlreadyValid')).toBe(validTool);
    expect(byName.get('NoParameters')?.parameters).toBeUndefined();
  });
});

describe('Agent tool execution contract', () => {
  let ctx: TestAgentContext | undefined;

  beforeEach(() => {
    vi.stubEnv(WATCH_ENV, 'false');
  });

  afterEach(async () => {
    vi.useRealTimers();
    await ctx?.dispose();
    ctx = undefined;
  });

  async function createAgentToolContext(
    lifecycle: AgentLifecycleStub = createAgentLifecycleStub(),
    ...extra: readonly (TestAgentServiceOverride | TestAgentOptions)[]
  ): Promise<TestAgentContext> {
    ctx = await openTestAgent(
      sessionService(IAgentLifecycleService, lifecycle),
      modelProviderServices(
        modelCatalogResolving('mock-model', 'provider/fast', 'provider/smart'),
      ),
      ...extra,
    );
    wireRealSubagentService(ctx, lifecycle);
    return ctx;
  }

  function allowlistCatalog(allowlist: readonly string[]): ISessionAgentProfileCatalog {
    const caller: AgentProfile = normalizeAgentProfile({
      name: 'orchestrator',
      description: 'Orchestrator',
      subagents: allowlist,
      systemPrompt: () => 'orchestrator',
    });
    const coder: AgentProfile = normalizeAgentProfile({
      name: 'coder',
      description: 'Coder',
      tools: ['Bash', 'Read'],
      systemPrompt: () => 'coder',
    });
    const explore: AgentProfile = normalizeAgentProfile({
      name: 'explore',
      description: 'Explorer',
      tools: ['Read'],
      systemPrompt: () => 'explore',
    });
    const profiles = [caller, coder, explore];
    return {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      onDidChange: Event.None as ISessionAgentProfileCatalog['onDidChange'],
      get: (name) => profiles.find((profile) => profile.name === name),
      getDefault: () => caller,
      list: () => [coder, explore],
      inspect: () => undefined,
      load: async () => {},
      reload: async () => {},
    };
  }

  it('rejects a subagent type outside the caller allowlist', async () => {
    const lifecycle = createAgentLifecycleStub();
    const context = await createAgentToolContext(
      lifecycle,
      sessionService(ISessionAgentProfileCatalog, allowlistCatalog(['explore'])),
    );

    const result = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      subagent_type: 'coder',
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('Subagent type "coder" is not allowed for this agent');
    expect(result.output).toContain('explore');
    expect(lifecycle.create).not.toHaveBeenCalled();
  });

  it('enforces the persisted subagent allowlist instead of the current catalog profile', async () => {
    const lifecycle = createAgentLifecycleStub();
    const context = await createAgentToolContext(
      lifecycle,
      sessionService(ISessionAgentProfileCatalog, allowlistCatalog(['coder'])),
    );
    await context.get(IAgentLoopService).applyBindingSnapshot({
      profileName: 'deleted-profile',
      thinkingLevel: 'off',
      systemPrompt: 'persisted prompt',
      subagents: ['explore'],
    });

    const result = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      subagent_type: 'coder',
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('Subagent type "coder" is not allowed for this agent');
    expect(result.output).toContain('explore');
    expect(lifecycle.create).not.toHaveBeenCalled();
  });

  it('blocks fallback delegation to profiles that can themselves delegate', async () => {
    const agent = normalizeAgentProfile({
      name: 'agent',
      description: 'Default agent',
      subagents: ['coder', 'explore'],
      systemPrompt: () => 'agent',
    });
    const coder = normalizeAgentProfile({
      name: 'coder',
      description: 'Coder',
      tools: ['Agent', 'Read'],
      systemPrompt: () => 'coder',
    });
    const explore = normalizeAgentProfile({
      name: 'explore',
      description: 'Explorer',
      tools: ['Read'],
      systemPrompt: () => 'explore',
    });
    const profiles: AgentProfile[] = [agent, coder, explore];
    const catalog: ISessionAgentProfileCatalog = {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      onDidChange: Event.None as ISessionAgentProfileCatalog['onDidChange'],
      get: (name) => profiles.find((profile) => profile.name === name),
      getDefault: () => agent,
      list: () => [...profiles],
      inspect: () => undefined,
      load: async () => {},
      reload: async () => {},
    };
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: async () => ({ summary: 'child result' }),
    });
    const context = await createAgentToolContext(
      lifecycle,
      sessionService(ISessionAgentProfileCatalog, catalog),
    );
    await context.get(IAgentLoopService).applyBindingSnapshot({
      modelAlias: 'mock-model',
      profileName: 'coder',
      thinkingLevel: 'off',
      systemPrompt: 'persisted prompt',
    });

    const blocked = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      subagent_type: 'coder',
    });
    expect(blocked.isError).toBe(true);
    expect(blocked.output).toContain('Subagent type "coder" is not allowed for this agent');
    expect(blocked.output).toContain('explore');

    const allowed = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      subagent_type: 'explore',
    });
    expect(lifecycle.create).toHaveBeenCalledWith(
      expect.objectContaining({
        binding: expect.objectContaining({ profile: 'explore' }),
      }),
    );
    expect(allowed.output).toContain('actual_subagent_type: explore');
  });

  it('does not create a subagent when process disappears after tool activation', async () => {
    const lifecycle = createAgentLifecycleStub();
    const context = await createAgentToolContext(lifecycle);
    vi.spyOn(context.get(IAgentEnvironmentService), 'acquire').mockImplementation(() => {
      throw new Error('process capability is no longer available');
    });

    const result = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      subagent_type: 'explore',
    });

    expect(result).toEqual({
      output: 'permitting hook failed for "Agent": process capability is no longer available',
      isError: true,
    });
    expect(lifecycle.create).not.toHaveBeenCalled();
    expect(lifecycle.run).not.toHaveBeenCalled();
    expect(lifecycle.list()).toHaveLength(1);
  });

  it('spawns a subagent type inside the caller allowlist', async () => {
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: async () => ({ summary: 'child result' }),
    });
    const context = await createAgentToolContext(
      lifecycle,
      sessionService(ISessionAgentProfileCatalog, allowlistCatalog(['explore'])),
    );

    const result = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      subagent_type: 'explore',
    });

    expect(lifecycle.create).toHaveBeenCalledWith(
      expect.objectContaining({
        binding: expect.objectContaining({ profile: 'explore' }),
      }),
    );
    expect(result.output).toContain('actual_subagent_type: explore');
  });

  it('reports a normal completion with stop_reason and a resume hint', async () => {
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: async () => ({ summary: 'child result' }),
    });
    const context = await createAgentToolContext(lifecycle);

    const result = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
    });

    expect(result.isError).toBeUndefined();
    expect(result.output).toContain('status: completed');
    expect(result.output).toContain('stop_reason: completed');
    expect(result.output).toContain('[summary]\nchild result');
    expect(result.output).toContain('resume_hint: Continue with Agent(resume="agent-child"');
    expect(result.output).not.toContain('notice:');
    expect(result.output).not.toContain('next_step:');
  });

  it('reports a repeat-breaker handoff as completed with stop_reason repeat_breaker', async () => {
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: async () => ({
        summary: 'Stuck: the same grep keeps returning nothing.',
        stopReason: 'repeat_breaker',
      }),
    });
    const context = await createAgentToolContext(lifecycle);

    const result = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
    });

    expect(result.isError).toBeUndefined();
    expect(result.output).toContain('status: completed');
    expect(result.output).toContain('stop_reason: repeat_breaker');
    expect(result.output).toContain('notice: The subagent was stopped by the repeat breaker');
    expect(result.output).toContain('[summary]\nStuck: the same grep keeps returning nothing.');
    expect(result.output).toContain('next_step: The subagent was stuck on one tool call.');
  });

  it('settles a repeat-breaker completion with a stop code and a task reason', async () => {
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: async () => ({ summary: 'handoff', stopReason: 'repeat_breaker' }),
    });
    const context = await createAgentToolContext(lifecycle);
    const handler = agentHandler(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      run_in_background: true,
    });
    await handler.wait();

    expect(handler.output().preview).toBe('handoff');
    expect(context.get(IAgentTaskService).getTask(handler.taskId)).toMatchObject({
      status: 'completed',
      stopReason: expect.stringContaining('repeat breaker'),
      stopCode: 'repeat_breaker',
    });
  });

  it('derives the stop code from the stop reason of a missing-handoff failure', async () => {
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: () => Promise.reject(
        new Error2(ErrorCodes.AGENT_NO_FINAL_MESSAGE, 'no handoff', {
          details: { stopReason: 'repeat_breaker' },
        }),
      ),
    });
    const context = await createAgentToolContext(lifecycle);
    const handler = agentHandler(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      run_in_background: true,
    });
    await handler.wait();

    expect(context.get(IAgentTaskService).getTask(handler.taskId)).toMatchObject({
      status: 'failed',
      stopReason: 'no handoff',
      stopCode: 'repeat_breaker',
    });
  });

  it('reports a missing final message as a failure with stop_reason no_final_message', async () => {
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: async () => {
        throw new Error2(
          ErrorCodes.AGENT_NO_FINAL_MESSAGE,
          'Subagent turn ended without a final message (stop reason: repeat_breaker).',
        );
      },
    });
    const context = await createAgentToolContext(lifecycle);

    const result = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('status: failed');
    expect(result.output).toContain('stop_reason: no_final_message');
    expect(result.output).toContain(
      'subagent error: The subagent was stopped before it finished. Reason: Subagent turn ended without a final message (stop reason: repeat_breaker).',
    );
    expect(result.output).toContain('resume_hint: Continue with Agent(resume="agent-child", prompt="continue")');
    expect(result.output).toContain('next_step: Resume to continue where it stopped');
  });

  it('keeps the repeat_breaker classification when the handoff produced no text', async () => {
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: async () => {
        throw new Error2(
          ErrorCodes.AGENT_NO_FINAL_MESSAGE,
          'Subagent turn ended without a final message (stop reason: repeat_breaker).',
          { details: { stopReason: 'repeat_breaker' } },
        );
      },
    });
    const context = await createAgentToolContext(lifecycle);

    const result = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('status: failed');
    expect(result.output).toContain('stop_reason: repeat_breaker');
    expect(result.output).toContain('Reason: Subagent turn ended without a final message');
    expect(result.output).toContain('resume_hint: Continue with Agent(resume="agent-child", prompt="continue")');
    expect(result.output).toContain('next_step: The subagent was stuck on one tool call.');
    expect(result.output).not.toContain('[summary]');
  });

  it('maps a step-cap failure to stop_reason max_steps without config advice', async () => {
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: async () => {
        throw new Error2(
          ErrorCodes.LOOP_MAX_STEPS_EXCEEDED,
          'Subagent hit the per-turn step cap (maxSteps=5) before finishing its handoff.',
        );
      },
    });
    const context = await createAgentToolContext(lifecycle);

    const result = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('stop_reason: max_steps');
    expect(result.output).toContain('maxSteps=5');
    expect(result.output).not.toContain('config.toml');
    expect(result.output).toContain('resume_hint:');
  });

  it('maps a provider filter failure to stop_reason filtered with a rephrase hint', async () => {
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: async () => {
        throw new Error2(ErrorCodes.PROVIDER_FILTERED, 'Provider safety policy blocked the response.');
      },
    });
    const context = await createAgentToolContext(lifecycle);

    const result = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('stop_reason: filtered');
    expect(result.output).toContain('next_step: Resuming is unlikely to help');
  });

  it('truncates an oversized failure reason', async () => {
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: async () => {
        throw new Error('x'.repeat(5000));
      },
    });
    const context = await createAgentToolContext(lifecycle);

    const result = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('stop_reason: error');
    expect(result.output).toContain('[truncated]');
    expect((result.output as string).length).toBeLessThan(3000);
  });

  it('declares no resource accesses so concurrent Agent calls can run in parallel', async () => {
    const context = await createAgentToolContext();

    const preparation = await prepareNativeTool(agentTool(context), {
      prompt: 'Investigate',
      description: 'Find cause',
      subagent_type: 'explore',
    });

    expect(preparation?.prepared.accesses).toEqual(ToolAccesses.none());
  });

  it('uses the resumed agent profile in the activity description', async () => {
    const lifecycle = createAgentLifecycleStub();
    const context = await createAgentToolContext(lifecycle);
    lifecycle.addHandle('agent-existing', 'explore');

    const preparation = await prepareNativeTool(agentTool(context), {
      prompt: 'Continue',
      description: 'Continue work',
      resume: ' agent-existing ',
    });

    expect(preparation?.prepared.description).toBe('Launching explore agent: Continue work');
    expect(lifecycle.list).toHaveBeenCalled();
  });

  it('uses the persisted profile of an offline subagent for display and approval rules', async () => {
    const lifecycle = createAgentLifecycleStub();
    const context = await createAgentToolContext(
      lifecycle,
      sessionService(
        ISessionMetadata,
        sessionMetadataStub({
          'agent-existing': { labels: { parentAgentId: 'main', profileName: 'explore' } },
        }),
      ),
    );

    const preparation = await prepareNativeTool(agentTool(context), {
      prompt: 'Continue',
      description: 'Continue work',
      resume: 'agent-existing',
    });

    expect(preparation?.prepared.description).toBe('Launching explore agent: Continue work');
    expect(preparation?.prepared.matchesRule?.('explore')).toBe(true);
    expect(preparation?.prepared.matchesRule?.('coder')).toBe(false);
    expect(lifecycle.create).not.toHaveBeenCalled();
  });

  it('falls back to the generic label when an offline subagent has no persisted profile', async () => {
    const lifecycle = createAgentLifecycleStub();
    const context = await createAgentToolContext(
      lifecycle,
      sessionService(ISessionMetadata, sessionMetadataStub({ 'agent-existing': subagentMeta() })),
    );

    const preparation = await prepareNativeTool(agentTool(context), {
      prompt: 'Continue',
      description: 'Continue work',
      resume: 'agent-existing',
    });

    expect(preparation?.prepared.description).toBe('Launching subagent agent: Continue work');
  });

  it('returns an error when resuming with a subagent type', async () => {
    const lifecycle = createAgentLifecycleStub();
    const context = await createAgentToolContext(lifecycle);
    lifecycle.addHandle('agent-existing', 'explore');

    const result = await executeAgentTool(context, {
      prompt: 'Continue',
      description: 'Continue work',
      resume: 'agent-existing',
      subagent_type: 'explore',
    });

    expect(result).toMatchObject({
      isError: true,
      output: 'Cannot set subagent_type when resuming an existing agent. Resume by agent id only.',
    });
    expect(lifecycle.run).not.toHaveBeenCalled();
  });

  it('spawns a foreground subagent and returns its summary', async () => {
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: async () => ({ summary: 'child result' }),
    });
    const context = await createAgentToolContext(lifecycle);

    const result = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      subagent_type: 'explore',
    });

    expect(lifecycle.create).toHaveBeenCalledWith(
      expect.objectContaining({
        binding: expect.objectContaining({ profile: 'explore' }),
        labels: expect.objectContaining({ parentAgentId: 'main' }),
      }),
    );
    expect(lifecycle.run).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: 'agent-child' }),
      { kind: 'prompt', prompt: expect.stringContaining('Investigate') },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(result.output).toContain('agent_id: agent-child');
    expect(result.output).toContain('actual_subagent_type: explore');
    expect(result.output).toContain('child result');
  });

  it('emits subagent.spawned exactly once, after task registration, carrying the task id', async () => {
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: async () => ({ summary: 'child result' }),
    });
    const context = await createAgentToolContext(lifecycle);

    await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      subagent_type: 'explore',
    });

    const spawned = lifecycle.publishedEvents.filter(
      (event) => event.type === 'subagent.spawned',
    );
    expect(spawned).toHaveLength(1);
    expect(spawned[0]).toMatchObject({
      subagentId: 'agent-child',
      taskId: expect.any(String),
    });
  });

  it('auto-binds a single pool candidate when model is omitted and rejects omitting model when multiple candidates exist', async () => {
    const singleLifecycle = createAgentLifecycleStub({ createAgentIds: ['agent-child'] });
    const singleContext = await createAgentToolContext(singleLifecycle, {
      initialConfig: {
        secondaryModel: {
          models: { 'provider/fast': 'fast and cheap' },
        },
      },
    });
    const singleResult = await executeAgentTool(singleContext, {
      prompt: 'Investigate',
      description: 'Find cause',
    });
    expect(singleResult.isError).toBeFalsy();
    expect(singleLifecycle.create).toHaveBeenCalledWith(
      expect.objectContaining({
        binding: expect.objectContaining({ model: 'provider/fast', thinking: 'off' }),
      }),
    );
    await singleContext.dispose();

    const lifecycle = createAgentLifecycleStub({ createAgentIds: ['agent-child'] });
    const context = await createAgentToolContext(lifecycle, {
      initialConfig: {
        secondaryModel: {
          models: { 'provider/fast': 'fast and cheap', 'provider/smart': 'hard tasks' },
        },
      },
    });

    const result = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain(
      'The model parameter is required because multiple subagent models are configured. Available models: provider/fast, provider/smart.',
    );
    expect(lifecycle.create).not.toHaveBeenCalled();
  });

  it('keeps follow_main via inherit orthogonal to a same-alias pool entry with a different effort', async () => {
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-inherit', 'agent-pool-default'],
    });
    const context = await createAgentToolContext(
      lifecycle,
      modelProviderServices(
        modelCatalogWithThinking({
          'mock-model': { capabilities: { thinking: true }, supportEfforts: ['low', 'high'] },
          'provider/fast': {},
        }),
      ),
      {
        initialConfig: {
          secondaryModel: {
            followMain: true,
            models: { 'mock-model': 'the main model', 'provider/fast': 'fast and cheap' },
          },
        },
      },
    );
    context.get(IAgentLoopService).update({ thinkingLevel: 'low' });

    await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      model: 'inherit',
    });
    expect(lifecycle.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        binding: expect.objectContaining({ model: 'mock-model', thinking: 'low' }),
      }),
    );
    expect(lifecycle.publishedEvents).toContainEqual(
      expect.objectContaining({
        type: 'subagent.spawned',
        subagentId: 'agent-inherit',
        model: 'mock-model',
      }),
    );

    await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      model: 'mock-model',
    });
    expect(lifecycle.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        binding: expect.objectContaining({ model: 'mock-model', thinking: 'high' }),
      }),
    );
  });

  it('rejects the removed "primary" choice instead of escaping the pool', async () => {
    const lifecycle = createAgentLifecycleStub({ createAgentIds: ['agent-child'] });
    const context = await createAgentToolContext(lifecycle, {
      initialConfig: {
        secondaryModel: {
          models: { 'provider/fast': 'fast and cheap', 'provider/smart': 'hard tasks' },
        },
      },
    });

    const result = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      model: 'primary',
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain(
      'Invalid model "primary". Available models: provider/fast, provider/smart.',
    );
    expect(lifecycle.create).not.toHaveBeenCalled();
  });

  it('binds the caller-in-pool alias like any pool entry, resolving thinking from that model', async () => {
    const lifecycle = createAgentLifecycleStub({ createAgentIds: ['agent-child'] });
    const context = await createAgentToolContext(lifecycle, {
      initialConfig: {
        secondaryModel: {
          models: { 'provider/fast': 'fast and cheap', 'mock-model': 'the main model' },
        },
      },
    });
    context.get(IAgentLoopService).update({ thinkingLevel: 'high' });

    await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      model: 'mock-model',
    });

    expect(lifecycle.create).toHaveBeenCalledWith(
      expect.objectContaining({
        binding: expect.objectContaining({ model: 'mock-model', thinking: 'off' }),
      }),
    );
  });

  it('spawns on the pool alias chosen via the model parameter', async () => {
    const lifecycle = createAgentLifecycleStub({ createAgentIds: ['agent-child'] });
    const context = await createAgentToolContext(lifecycle, {
      initialConfig: {
        secondaryModel: {
          models: { 'provider/fast': 'fast and cheap', 'provider/smart': 'hard tasks' },
        },
      },
    });

    await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      model: 'provider/smart',
    });

    expect(lifecycle.create).toHaveBeenCalledWith(
      expect.objectContaining({
        binding: expect.objectContaining({
          model: 'provider/smart',
          thinking: 'off',
        }),
      }),
    );
  });

  it('rejects a model choice outside the pool, listing the available models', async () => {
    const lifecycle = createAgentLifecycleStub({ createAgentIds: ['agent-child'] });
    const context = await createAgentToolContext(lifecycle, {
      initialConfig: {
        secondaryModel: {
          models: { 'provider/fast': 'fast and cheap', 'provider/smart': 'hard tasks' },
        },
      },
    });

    const result = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      model: 'provider/typo',
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain(
      'Invalid model "provider/typo". Available models: provider/fast, provider/smart.',
    );
    expect(lifecycle.create).not.toHaveBeenCalled();
  });

  it('inherits the caller model when no pool is configured and rejects any explicit model', async () => {
    const lifecycle = createAgentLifecycleStub({ createAgentIds: ['agent-child'] });
    const context = await createAgentToolContext(lifecycle);

    await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
    });
    expect(lifecycle.create).toHaveBeenCalledWith(
      expect.objectContaining({
        binding: expect.objectContaining({
          model: 'mock-model',
          thinking: 'off',
        }),
      }),
    );

    for (const model of ['mock-model', 'provider/fast']) {
      const rejected = await executeAgentTool(context, {
        prompt: 'Investigate with model',
        description: 'Find cause',
        model,
      });
      expect(rejected.isError).toBe(true);
      expect(rejected.output).toContain(
        `Invalid model "${model}": no [secondary_model] pool is configured`,
      );
    }
    expect(lifecycle.create).toHaveBeenCalledTimes(1);
  });

  it('accepts a pool that gained a "primary" key through a runtime config edit', async () => {
    const lifecycle = createAgentLifecycleStub({ createAgentIds: ['agent-child'] });
    const context = await createAgentToolContext(
      lifecycle,
      modelProviderServices(modelCatalogResolving('mock-model', 'provider/fast', 'primary')),
      {
        initialConfig: {
          secondaryModel: {
            models: { 'provider/fast': 'fast and cheap' },
          },
        },
      },
    );
    await (context.get(IConfigService) as StubConfigService).replace(SECONDARY_MODEL_SECTION, {
      models: { primary: 'ordinary alias' },
    });

    const result = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      model: 'primary',
    });

    expect(result.isError).toBeFalsy();
    expect(lifecycle.create).toHaveBeenCalledWith(
      expect.objectContaining({
        binding: expect.objectContaining({ model: 'primary' }),
      }),
    );
  });

  it('points at the [secondary_model.models] config when the bound alias stops resolving', async () => {
    const lifecycle = createAgentLifecycleStub({
      createError: new Error2(
        ErrorCodes.CONFIG_INVALID,
        'Model "provider/bad" is not configured in config.toml.',
        { details: { model: 'provider/bad' } },
      ),
    });
    const context = await createAgentToolContext(
      lifecycle,
      modelProviderServices(modelCatalogResolving('mock-model', 'provider/bad')),
      {
        initialConfig: {
          secondaryModel: { models: { 'provider/bad': 'broken' } },
        },
      },
    );

    const result = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      model: 'provider/bad',
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('Model "provider/bad" is not configured in config.toml.');
    expect(result.output).toContain('comes from [secondary_model.models]');
  });

  it('does not rewrite spawn failures unrelated to the model config', async () => {
    const lifecycle = createAgentLifecycleStub({
      createError: new Error('MCP server failed to start'),
    });
    const context = await createAgentToolContext(lifecycle, {
      initialConfig: {
        secondaryModel: { models: { 'provider/fast': 'fast and cheap' } },
      },
    });

    const result = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      model: 'provider/fast',
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('MCP server failed to start');
    expect(result.output).not.toContain('[secondary_model.models]');
  });

  it('mirrors v1-compatible subagent lifecycle event fields', async () => {
    const lifecycle = createAgentLifecycleStub();
    const events: Event2[] = [];
    let agentStateService: AgentStateService | undefined;
    const eventBus = {
      _serviceBrand: undefined,
      publish: vi.fn((event: Event2) => {
        events.push(event);
      }),
      subscribe: vi.fn(() => noopDisposable()),
    } as IEventBus;
    lifecycle.addHandle(
      'agent-child',
      'explore',
      new Map<unknown, unknown>([
        [
          ISessionTokenCountingService,
          {
            _serviceBrand: undefined,
            get: () => ({ size: 321, measured: 300, estimated: 21 }),
            measured: () => {},
            statusSize: () => 321,
          },
        ],
        [
          IAgentLoopService,
          {
            ...stubLoopWithHooks(),
            data: () => ({
              ...stubLoopWithHooks().data(),
              profileName: 'explore',
              modelAlias: 'provider/secondary',
            }),
            getEffectiveThinkingLevel: () => 'off',
          },
        ],
      ]),
    );
    const telemetryRecords: Array<{ event: string; properties: unknown }> = [];
    const dispatcher = {
      _serviceBrand: undefined,
      dispatch: async (event: Event2) => {
        eventBus.publish(event);
      },
    } as unknown as IEventDispatcher;
    const secondaryConfig = new StubConfigService({
      secondaryModel: {
        followMain: true,
        models: { 'provider/secondary': 'fast' },
      },
    });
    const secondaryCatalog = {
      ...modelCatalogResolving('provider/main', 'provider/secondary'),
      aliases: () => ['provider/main', 'provider/secondary'],
      lookup: (id: string) => ({ id, spec: { provider: 'test', name: id } }),
    };
    const requester = {
      id: 'main',
      kind: LifecycleScope.Agent,
      accessor: {
        get: ((serviceId: unknown) => {
          if (serviceId === IEventBus) return eventBus;
          if (serviceId === IEventDispatcher) return dispatcher;
          if (serviceId === IConfigService) return secondaryConfig;
          if (serviceId === IProviderCatalogService) return secondaryCatalog;
          if (serviceId === IAgentLoopService) {
            return { data: () => ({ modelAlias: 'provider/main' }) };
          }
          if (serviceId === IAgentStateService) {
            agentStateService ??= new AgentStateService();
            return agentStateService;
          }
          if (serviceId === IAgentLifecycleService) return lifecycle;
          if (serviceId === ITelemetryService) {
            return {
              ...noopTelemetryService,
              track2: (event: string, properties: unknown) => {
                telemetryRecords.push({ event, properties });
              },
            };
          }
          return undefined;
        }) as IAgentScopeHandle['accessor']['get'],
      },
      dispose: () => {},
    } satisfies IAgentScopeHandle;

    emitAgentRunSpawned(requester, 'agent-child', {
      profileName: 'explore',
      parentToolCallId: 'call_agent',
      runInBackground: false,
      model: 'provider/secondary',
      modelSource: 'secondary_pool',
    });
    await mirrorAgentRun(
      requester,
      {
        agentId: 'agent-child',
        completion: Promise.resolve({
          summary: 'child result',
          usage: { inputOther: 100, inputCacheRead: 40, inputCacheCreation: 10, output: 25 },
        }),
        partialOutput: () => '',
      },
      {
        profileName: 'explore',
        prompt: 'Investigate',
        signal,
      },
    );

    expect(events.find((event) => event.type === 'subagent.spawned')).toMatchObject({
      parentAgentId: 'main',
      callerAgentId: 'main',
      model: 'provider/secondary',
      thinkingEffort: 'off',
    });
    expect(telemetryRecords).toContainEqual({
      event: 'subagent_created',
      properties: {
        subagent_name: 'explore',
        run_in_background: false,
        agent_id: 'agent-child',
        model: 'provider/secondary',
        model_source: 'secondary_pool',
        caller_model: 'provider/main',
        pool_models: 'inherit,provider/secondary',
        pool_size: 2,
        follow_main: true,
        in_pool: true,
        parent_agent_id: 'main',
        parent_tool_call_id: 'call_agent',
      },
    });
    expect(telemetryRecords).toContainEqual({
      event: 'subagent_finished',
      properties: {
        subagent_name: 'explore',
        agent_id: 'agent-child',
        parent_agent_id: 'main',
        model: 'provider/secondary',
        thinking_effort: 'off',
        outcome: 'completed',
        duration_ms: expect.any(Number),
        input_tokens: 150,
        input_cache_read: 40,
        input_cache_creation: 10,
        output_tokens: 25,
      },
    });
    expect(events.find((event) => event.type === 'subagent.completed')).toMatchObject({
      subagentId: 'agent-child',
      resultSummary: 'child result',
      contextTokens: 321,
    });
  });

  it('inherits parent user tools when spawning a subagent', async () => {
    const lookupTool: UserToolRegistration = {
      name: 'Lookup',
      description: 'Look up a short test value.',
      parameters: { type: 'object', properties: { query: { type: 'string' } } },
    };
    const parentUserTools = {
      _serviceBrand: undefined,
      list: () => [lookupTool],
      inheritUserTools: vi.fn(),
      register: vi.fn(),
      unregister: vi.fn(),
    } as unknown as IAgentUserToolService;
    const childUserTools = {
      _serviceBrand: undefined,
      list: () => [],
      inheritUserTools: vi.fn(),
      register: vi.fn(),
      unregister: vi.fn(),
    } as unknown as IAgentUserToolService;
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      handleServices: new Map([
        ['main', new Map([[IAgentUserToolService, parentUserTools]])],
        ['agent-child', new Map([[IAgentUserToolService, childUserTools]])],
      ]),
    });
    const context = await createAgentToolContext(lifecycle);

    await executeAgentTool(context, {
      prompt: 'Use the available lookup tool',
      description: 'Use lookup',
    });

    expect(childUserTools.inheritUserTools).toHaveBeenCalledWith(parentUserTools);
  });

  it('falls back to coder for an empty subagent type', async () => {
    const lifecycle = createAgentLifecycleStub({ createAgentIds: ['agent-child'] });
    const context = await createAgentToolContext(lifecycle);

    await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      subagent_type: '',
    });

    expect(lifecycle.create).toHaveBeenCalledWith(
      expect.objectContaining({
        binding: expect.objectContaining({ profile: 'coder' }),
      }),
    );
  });

  it('holds the resume target during ownership checks and releases it on start', async () => {
    const lifecycle = createAgentLifecycleStub({ runCompletion: async () => ({ summary: 'continued' }) });
    const metadata = sessionMetadataStub({ 'agent-existing': subagentMeta() });
    const context = await createAgentToolContext(lifecycle, sessionService(ISessionMetadata, metadata));
    lifecycle.addHandle('agent-existing', 'explore');
    const access = new AgentAccess(lifecycle);
    const snapshot = await metadata.read();
    const gate = createControlledPromise<typeof snapshot>();
    const entered = createControlledPromise<boolean>();
    vi.spyOn(metadata, 'read').mockImplementationOnce(() => {
      entered.resolve(access.held('agent-existing'));
      return gate;
    });
    const result = executeAgentTool(context, { prompt: 'Continue', description: 'Continue', resume: 'agent-existing' });
    const held = await entered;
    gate.resolve(snapshot);
    expect((await result).output).toContain('continued');
    expect(held).toBe(true);
    expect(access.held('agent-existing')).toBe(false);
    access.dispose();
  });

  it('resumes a foreground subagent when resume is provided', async () => {
    const lifecycle = createAgentLifecycleStub({
      runCompletion: async () => ({ summary: 'resumed result' }),
    });
    const context = await createAgentToolContext(
      lifecycle,
      sessionService(
        ISessionMetadata,
        sessionMetadataStub({ 'agent-existing': subagentMeta() }),
      ),
    );
    lifecycle.addHandle('agent-existing', 'explore');

    const result = await executeAgentTool(context, {
      prompt: 'Continue',
      description: 'Continue work',
      resume: 'agent-existing',
    });

    expect(lifecycle.create).not.toHaveBeenCalled();
    expect(lifecycle.run).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: 'agent-existing' }),
      { kind: 'prompt', prompt: 'Continue' },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(result.output).toContain('agent_id: agent-existing');
    expect(result.output).toContain('actual_subagent_type: explore');
    expect(result.output).toContain('resumed result');
  });

  it('rebuilds a persisted subagent that is not live before resuming it', async () => {
    const lifecycle = createAgentLifecycleStub({
      runCompletion: async () => ({ summary: 'resumed after restart' }),
    });
    const context = await createAgentToolContext(
      lifecycle,
      sessionService(
        ISessionMetadata,
        sessionMetadataStub({
          'agent-existing': {
            type: 'sub',
            parentAgentId: 'main',
            forkedFrom: 'main',
            labels: { parentAgentId: 'main' },
          },
        }),
      ),
    );

    const result = await executeAgentTool(context, {
      prompt: 'Continue',
      description: 'Continue work',
      resume: 'agent-existing',
    });

    expect(lifecycle.create).toHaveBeenCalledTimes(1);
    expect(lifecycle.create).toHaveBeenCalledWith({
      agentId: 'agent-existing',
      labels: { parentAgentId: 'main' },
      forkedFrom: 'main',
    });
    expect(lifecycle.run).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: 'agent-existing' }),
      { kind: 'prompt', prompt: 'Continue' },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(result.isError).not.toBe(true);
    expect(result.output).toContain('agent_id: agent-existing');
    expect(result.output).toContain('resumed after restart');
  });

  it('re-acquires the resume target after the metadata read and rebuilds it when it was evicted meanwhile', async () => {
    const lifecycle = createAgentLifecycleStub({
      runCompletion: async () => ({ summary: 'resumed after eviction' }),
    });
    const metadata = sessionMetadataStub({ 'agent-existing': subagentMeta() });
    const snapshot = await metadata.read();
    const readGate = createControlledPromise<typeof snapshot>();
    let armGate = false;
    let gatedReadStarted = false;
    metadata.read = vi.fn(async () => {
      if (!armGate) return snapshot;
      gatedReadStarted = true;
      return readGate;
    });
    const context = await createAgentToolContext(
      lifecycle,
      sessionService(ISessionMetadata, metadata),
    );
    lifecycle.addHandle('agent-existing', 'explore');

    armGate = true;
    const resultPromise = executeAgentTool(context, {
      prompt: 'Continue',
      description: 'Continue work',
      resume: 'agent-existing',
    });
    await vi.waitFor(() => {
      expect(gatedReadStarted).toBe(true);
    });
    await lifecycle.remove(stubAgentContext('agent-existing', 1));
    readGate.resolve(snapshot);
    const result = await resultPromise;

    expect(lifecycle.create).toHaveBeenCalledTimes(1);
    expect(lifecycle.create).toHaveBeenCalledWith({
      agentId: 'agent-existing',
      labels: { parentAgentId: 'main' },
      forkedFrom: undefined,
    });
    expect(result.isError).not.toBe(true);
    expect(result.output).toContain('resumed after eviction');
  });

  it('stops rebuilding an evicted resume target once the caller aborts', async () => {
    vi.stubEnv(SUBAGENT_SCOPE_EVICT_TIMEOUT_ENV, '1000');
    const lifecycle = createAgentLifecycleStub({
      createError: new Error2(ErrorCodes.AGENT_ALREADY_EXISTS, 'still closing'),
    });
    const context = await createAgentToolContext(
      lifecycle,
      sessionService(ISessionMetadata, sessionMetadataStub({ 'agent-existing': subagentMeta() })),
    );
    const controller = new AbortController();

    const resultPromise = executeAgentTool(
      context,
      { prompt: 'Continue', description: 'Continue work', resume: 'agent-existing' },
      controller.signal,
    );
    await vi.waitFor(() => {
      expect(lifecycle.create).toHaveBeenCalled();
    });
    controller.abort(userCancellationReason());
    const createCallsAtAbort = lifecycle.create.mock.calls.length;
    const abortedAt = Date.now();
    const result = await resultPromise;

    expect(result.isError).toBe(true);
    expect(Date.now() - abortedAt).toBeLessThan(500);
    expect(lifecycle.create.mock.calls.length).toBe(createCallsAtAbort);
  });

  it('keeps rejecting resume of an agent id that was never persisted', async () => {
    const lifecycle = createAgentLifecycleStub();
    const context = await createAgentToolContext(
      lifecycle,
      sessionService(ISessionMetadata, sessionMetadataStub({})),
    );

    const result = await executeAgentTool(context, {
      prompt: 'Continue',
      description: 'Continue work',
      resume: 'agent-missing',
    });

    expect(result).toMatchObject({
      isError: true,
      output: 'subagent error: Agent instance "agent-missing" does not exist',
    });
    expect(lifecycle.create).not.toHaveBeenCalled();
    expect(lifecycle.run).not.toHaveBeenCalled();
  });

  it('does not rebuild a persisted subagent owned by another parent', async () => {
    const lifecycle = createAgentLifecycleStub();
    const context = await createAgentToolContext(
      lifecycle,
      sessionService(
        ISessionMetadata,
        sessionMetadataStub({ 'agent-existing': subagentMeta('other') }),
      ),
    );

    const result = await executeAgentTool(context, {
      prompt: 'Continue',
      description: 'Continue work',
      resume: 'agent-existing',
    });

    expect(result).toMatchObject({
      isError: true,
      output: 'subagent error: Agent instance "agent-existing" does not belong to this parent agent',
    });
    expect(lifecycle.create).not.toHaveBeenCalled();
    expect(lifecycle.run).not.toHaveBeenCalled();
  });

  it('syncs a rebuilt subagent to the caller permission mode before resuming it', async () => {
    const setMode = vi.fn();
    const lifecycle = createAgentLifecycleStub({
      runCompletion: async () => ({ summary: 'resumed after restart' }),
      handleServices: new Map<string, ReadonlyMap<unknown, unknown>>([
        [
          'agent-existing',
          new Map<unknown, unknown>([
            [
              IAgentPermissionModeService,
              { _serviceBrand: undefined, mode: 'yolo', setMode, onDidChangeMode: Event.None },
            ],
          ]),
        ],
      ]),
    });
    const context = await createAgentToolContext(
      lifecycle,
      sessionService(ISessionMetadata, sessionMetadataStub({ 'agent-existing': subagentMeta() })),
    );
    context.get(IAgentPermissionModeService).setMode('auto');
    expect(context.get(IAgentPermissionModeService).mode).toBe('auto');

    const result = await executeAgentTool(context, {
      prompt: 'Continue',
      description: 'Continue work',
      resume: 'agent-existing',
    });

    expect(result.isError).not.toBe(true);
    expect(setMode).toHaveBeenCalledWith('auto');
    expect(setMode.mock.invocationCallOrder[0]).toBeLessThan(
      lifecycle.run.mock.invocationCallOrder[0]!,
    );
  });

  it('keeps a rebuilt tower worker on its pinned permission mode', async () => {
    const setMode = vi.fn();
    const loop = stubLoopWithHooks();
    const lifecycle = createAgentLifecycleStub({
      runCompletion: async () => ({ summary: 'worker resumed' }),
      handleServices: new Map<string, ReadonlyMap<unknown, unknown>>([
        [
          'agent-existing',
          new Map<unknown, unknown>([
            [
              IAgentLoopService,
              {
                ...loop,
                data: () => ({ ...loop.data(), profileName: TOWER_WORKER_PROFILE }),
              },
            ],
            [
              IAgentPermissionModeService,
              { _serviceBrand: undefined, mode: 'auto', setMode, onDidChangeMode: Event.None },
            ],
          ]),
        ],
      ]),
    });
    const context = await createAgentToolContext(
      lifecycle,
      sessionService(
        ISessionMetadata,
        sessionMetadataStub({
          'agent-existing': { labels: { parentAgentId: 'main', profileName: TOWER_WORKER_PROFILE } },
        }),
      ),
    );
    context.get(IAgentPermissionModeService).setMode('manual');

    const result = await executeAgentTool(context, {
      prompt: 'Continue',
      description: 'Continue work',
      resume: 'agent-existing',
    });

    expect(result).toEqual({ output: expect.stringContaining(`actual_subagent_type: ${TOWER_WORKER_PROFILE}`) });
    expect(setMode).not.toHaveBeenCalled();
    expect(lifecycle.run).toHaveBeenCalledOnce();
  });

  it('rejects direct resume of a non-subagent', async () => {
    const lifecycle = createAgentLifecycleStub();
    const context = await createAgentToolContext(
      lifecycle,
      sessionService(
        ISessionMetadata,
        sessionMetadataStub({
          main: { type: 'main' },
        }),
      ),
    );
    lifecycle.addHandle('main', 'agent');

    const result = await executeAgentTool(context, {
      prompt: 'Continue',
      description: 'Continue main',
      resume: 'main',
    });

    expect(result).toMatchObject({
      isError: true,
      output: 'subagent error: Agent instance "main" is not a subagent',
    });
    expect(lifecycle.run).not.toHaveBeenCalled();
  });

  it('rejects direct resume of another caller owned subagent', async () => {
    const lifecycle = createAgentLifecycleStub();
    const context = await createAgentToolContext(
      lifecycle,
      sessionService(
        ISessionMetadata,
        sessionMetadataStub({ 'agent-existing': subagentMeta('other') }),
      ),
    );
    lifecycle.addHandle('agent-existing', 'explore');

    const result = await executeAgentTool(context, {
      prompt: 'Continue',
      description: 'Continue work',
      resume: 'agent-existing',
    });

    expect(result).toMatchObject({
      isError: true,
      output: 'subagent error: Agent instance "agent-existing" does not belong to this parent agent',
    });
    expect(lifecycle.run).not.toHaveBeenCalled();
  });

  it('rejects direct resume of an already running subagent before launching a turn', async () => {
    const lifecycle = createAgentLifecycleStub();
    const context = await createAgentToolContext(
      lifecycle,
      sessionService(
        ISessionMetadata,
        sessionMetadataStub({ 'agent-existing': subagentMeta() }),
      ),
    );
    lifecycle.addHandle(
      'agent-existing',
      'explore',
      new Map([
        [
          IAgentLoopService,
          {
            ...stubLoopWithHooks(),
            snapshot: () => ({ state: 'running' }),
          },
        ],
      ]),
    );

    const result = await executeAgentTool(context, {
      prompt: 'Continue',
      description: 'Continue work',
      resume: 'agent-existing',
    });

    expect(result).toMatchObject({
      isError: true,
      output:
        'subagent error: Agent instance "agent-existing" is already running and cannot run concurrently',
    });
    expect(lifecycle.run).not.toHaveBeenCalled();
  });

  it('keeps a directly resumed subagent on its own recorded model', async () => {
    const targetProfile = {
      ...stubLoopWithHooks(),
      data: () => ({ profileName: 'explore', modelAlias: 'stale-model' }),
      update: vi.fn(),
      republishStatus: vi.fn(),
      getEffectiveThinkingLevel: () => 'medium',
      isToolActive: () => false,
    } as unknown as IAgentLoopService;
    const lifecycle = createAgentLifecycleStub({
      runCompletion: async () => ({ summary: 'resumed result' }),
    });
    const context = await createAgentToolContext(
      lifecycle,
      sessionService(
        ISessionMetadata,
        sessionMetadataStub({ 'agent-existing': subagentMeta() }),
      ),
    );
    lifecycle.addHandle(
      'agent-existing',
      'explore',
      new Map([[IAgentLoopService, targetProfile]]),
    );

    const rejected = await executeAgentTool(context, {
      prompt: 'Continue',
      description: 'Continue work',
      resume: 'agent-existing',
      model: 'mock-model',
    });
    expect(rejected).toEqual({
      isError: true,
      output: RESUME_WITH_MODEL_UNAVAILABLE,
    });
    expect(lifecycle.run).not.toHaveBeenCalled();

    await executeAgentTool(context, {
      prompt: 'Continue',
      description: 'Continue work',
      resume: 'agent-existing',
    });

    expect(targetProfile.update).not.toHaveBeenCalled();
    expect(lifecycle.run).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: 'agent-existing' }),
      { kind: 'prompt', prompt: 'Continue' },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('registers background subagents with the task manager', async () => {
    const completion = deferred<{ readonly summary: string }>();
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: () => completion.promise,
    });
    const context = await createAgentToolContext(lifecycle);

    const result = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      run_in_background: true,
    });

    expect(result.output).toContain('status: running');
    expect(result.output).toContain('agent_id: agent-child');
    if (typeof result.output !== 'string') throw new TypeError('expected string output');
    const taskId = result.output.match(/task_id: (agent-[0-9a-z]{8})/)?.[1];
    expect(taskId).toBeDefined();
    expect(context.get(IAgentTaskService).getTask(taskId!)).toMatchObject({
      status: 'running',
      description: 'Find cause',
      timeoutMs: DEFAULT_SUBAGENT_TIMEOUT_MS,
    });
    completion.resolve({ summary: 'finished later' });
  });

  it('allows background subagents when task tools are disabled', async () => {
    const completion = deferred<{ readonly summary: string }>();
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: () => completion.promise,
    });
    const context = await createAgentToolContext(lifecycle);
    context.get(IAgentLoopService).update({ activeToolNames: ['Agent'] });

    const result = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      run_in_background: true,
    });

    expect(result.isError ?? false).toBe(false);
    expect(result.output).toContain('task_id: agent-');
    expect(result.output).toContain('status: running');
    expect(lifecycle.create).toHaveBeenCalledTimes(1);
    completion.resolve({ summary: 'finished later' });
  });

  it('does not consume a background task slot when validation fails before launch', async () => {
    const completion = deferred<{ readonly summary: string }>();
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: () => completion.promise,
    });
    const context = await createAgentToolContext(
      lifecycle,
      configServices(() => ({
        providers: {},
      })),
    );

    const invalid = await executeAgentTool(context, {
      prompt: 'Continue',
      description: 'Invalid background resume',
      resume: 'agent-existing',
      subagent_type: 'explore',
      run_in_background: true,
    });
    const valid = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      run_in_background: true,
    });

    expect(invalid).toMatchObject({
      isError: true,
      output: 'Cannot set subagent_type when resuming an existing agent. Resume by agent id only.',
    });
    expect(valid.output).toContain('status: running');
    expect(lifecycle.create).toHaveBeenCalledTimes(1);
    completion.resolve({ summary: 'finished later' });
  });

  it('allows background registration beyond the removed task limit', async () => {
    const completions = [
      deferred<{ readonly summary: string }>(),
      deferred<{ readonly summary: string }>(),
    ];
    const pending = [...completions];
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-first', 'agent-second'],
      runCompletion: (_agentId, _request, options) => {
        const next = pending.shift();
        if (next === undefined) throw new Error('unexpected run');
        options.signal.addEventListener(
          'abort',
          () => {
            next.reject(options.signal.reason);
          },
          { once: true },
        );
        return next.promise;
      },
    });
    const context = await createAgentToolContext(
      lifecycle,
      configServices(() => ({
        providers: {},
      })),
    );

    const first = await executeAgentTool(context, {
      prompt: 'Investigate first',
      description: 'Find first',
      run_in_background: true,
    });
    const second = await executeAgentTool(context, {
      prompt: 'Investigate second',
      description: 'Find second',
      run_in_background: true,
    });

    expect(first.output).toContain('status: running');
    expect(second.isError).not.toBe(true);
    expect(second.output).toContain('status: running');
    expect(lifecycle.create).toHaveBeenCalledTimes(2);
    for (const completion of completions) completion.resolve({ summary: 'finished later' });
  });

  it('allows two concurrent background subagents after the task limit is removed', async () => {
    const completions = [
      deferred<{ readonly summary: string }>(),
      deferred<{ readonly summary: string }>(),
    ];
    const pending = [...completions];
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-first', 'agent-second'],
      runCompletion: (_agentId, _request, options) => {
        const next = pending.shift();
        if (next === undefined) throw new Error('unexpected run');
        options.signal.addEventListener('abort', () => next.reject(options.signal.reason), {
          once: true,
        });
        return next.promise;
      },
    });
    const context = await createAgentToolContext(
      lifecycle,
      configServices(() => ({
        providers: {},
      })),
    );

    const first = executeAgentTool(context, {
      prompt: 'Investigate first',
      description: 'Find first',
      run_in_background: true,
    });
    const second = executeAgentTool(context, {
      prompt: 'Investigate second',
      description: 'Find second',
      run_in_background: true,
    });

    const results = await Promise.all([first, second]);

    expect(lifecycle.create).toHaveBeenCalledTimes(2);
    expect(results).toHaveLength(2);
    for (const result of results) {
      expect(result.isError).not.toBe(true);
      expect(result.output).toContain('status: running');
    }
    for (const completion of completions) completion.resolve({ summary: 'finished later' });
  });

  it('does not log background registration failures after the task limit is removed', async () => {
    const { entries, logger } = captureLogs();
    const completions = [
      deferred<{ readonly summary: string }>(),
      deferred<{ readonly summary: string }>(),
    ];
    const pending = [...completions];
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-first', 'agent-second'],
      runCompletion: (_agentId, _request, options) => {
        const next = pending.shift();
        if (next === undefined) throw new Error('unexpected run');
        options.signal.addEventListener('abort', () => next.reject(options.signal.reason), {
          once: true,
        });
        return next.promise;
      },
    });
    const context = await createAgentToolContext(
      lifecycle,
      configServices(() => ({
        providers: {},
      })),
      sessionService(ILogService, logger),
    );

    const results = await Promise.all([
      executeAgentTool(context, {
        prompt: 'Investigate first',
        description: 'Find first',
        run_in_background: true,
      }),
      executeAgentTool(context, {
        prompt: 'Investigate second',
        description: 'Find second',
        run_in_background: true,
      }),
    ]);

    expect(lifecycle.create).toHaveBeenCalledTimes(2);
    for (const result of results) {
      expect(result.isError).not.toBe(true);
      expect(result.output).toContain('status: running');
    }
    expect(entries.some((entry) => entry.message === 'background agent task registration failed')).toBe(false);
    for (const completion of completions) completion.resolve({ summary: 'finished later' });
  });

  it('returns tool errors and logs when spawning fails', async () => {
    const error = new Error('missing subagent');
    const { entries, logger } = captureLogs();
    const lifecycle = createAgentLifecycleStub({ createError: error });
    const context = await createAgentToolContext(lifecycle, sessionService(ILogService, logger));

    const result = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
    });

    expect(result).toMatchObject({
      isError: true,
      output: 'subagent error: missing subagent',
    });
    expect(entries).toContainEqual({
      level: 'warn',
      message: 'subagent launch failed',
      payload: expect.objectContaining({
        toolCallId: 'call_agent_timeout',
        runInBackground: false,
        operation: 'spawn',
        subagentType: 'coder',
        error,
      }),
    });
  });

  it('can detach a foreground subagent through the task manager', async () => {
    const completion = deferred<{ readonly summary: string }>();
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: () => completion.promise,
    });
    const context = await createAgentToolContext(lifecycle);
    const tasks = context.get(IAgentTaskService);

    const running = executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
    });
    await vi.waitFor(() => {
      expect(tasks.list(false)).toHaveLength(1);
    });
    const task = tasks.list(false)[0]!;

    expect(task).toMatchObject({
      kind: 'agent',
      detached: false,
      agentId: 'agent-child',
    });

    tasks.detach(task.taskId);
    const result = await running;

    expect(result.output).toContain(`task_id: ${task.taskId}`);
    expect(result.output).toContain('agent_id: agent-child');
    expect(result.output).toContain('automatic_notification: true');
    expect(result.output).toContain('note: The user moved this subagent to the background.');

    completion.resolve({ summary: 'finished later' });
    await expect(tasks.wait(task.taskId)).resolves.toMatchObject({
      status: 'completed',
      detached: true,
    });
  });

  it('does not recommend TaskStop when a foreground subagent is detached with task tools disabled', async () => {
    const completion = deferred<{ readonly summary: string }>();
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: () => completion.promise,
    });
    const context = await createAgentToolContext(lifecycle);
    context.get(IAgentLoopService).update({ activeToolNames: ['Agent'] });
    const tasks = context.get(IAgentTaskService);

    const running = executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
    });
    await vi.waitFor(() => {
      expect(tasks.list(false)).toHaveLength(1);
    });
    const task = tasks.list(false)[0]!;

    tasks.detach(task.taskId);
    const result = await running;

    expect(result.output).toContain(`task_id: ${task.taskId}`);
    expect(result.output).toContain('next_step: The completion arrives automatically');
    expect(result.output).toContain('do NOT wait or poll it with TaskOutput');
    expect(result.output).not.toContain('TaskStop');

    completion.resolve({ summary: 'finished later' });
    await expect(tasks.wait(task.taskId)).resolves.toMatchObject({
      status: 'completed',
      detached: true,
    });
  });

  it('steers the AI away from waiting and gives a resume hint on background launch', async () => {
    const completion = deferred<{ readonly summary: string }>();
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: () => completion.promise,
    });
    const context = await createAgentToolContext(lifecycle);

    const result = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      run_in_background: true,
    });

    if (typeof result.output !== 'string') throw new TypeError('expected string output');
    const taskId = result.output.match(/task_id: (agent-[0-9a-z]{8})/)?.[1];
    expect(taskId).toBeDefined();
    expect(result.output).toContain('next_step:');
    expect(result.output).toContain(BACKGROUND_AGENT_NEXT_STEP);
    expect(result.output).not.toContain('block=false');
    expect(result.output).toContain('resume_hint:');
    expect(result.output).toContain('Agent(resume="agent-child"');
    expect(result.output).toMatch(/agent_id.*not.*task_id|task_id.*not.*agent_id/i);
    expect(result.output).toMatch(/task\.lost|task\.failed|task\.killed/);
    completion.resolve({ summary: 'finished later' });
  });

  it('reports a background subagent stopped by the task manager as cancelled, not failed', async () => {
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: (_agentId, _request, options) =>
        new Promise((_resolve, reject) => {
          options.signal.addEventListener(
            'abort',
            () => {
              reject(options.signal.reason);
            },
            { once: true },
          );
        }),
    });
    const context = await createAgentToolContext(lifecycle);
    const tasks = context.get(IAgentTaskService);

    const result = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      run_in_background: true,
    });
    if (typeof result.output !== 'string') throw new TypeError('expected string output');
    const taskId = result.output.match(/task_id: (agent-[0-9a-z]{8})/)?.[1];
    expect(taskId).toBeDefined();

    await expect(tasks.stop(taskId!, 'no longer needed')).resolves.toMatchObject({
      status: 'killed',
    });

    const terminal = lifecycle.publishedEvents
      .filter((event) => event.type === 'subagent.failed' || event.type === 'subagent.cancelled')
      .map((event) => event.type);
    expect(terminal).toEqual(['subagent.cancelled']);
  });

  it('reports a deliberate user interruption when a foreground subagent is cancelled by the user', async () => {
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: (_agentId, _request, options) =>
        new Promise((_resolve, reject) => {
          options.signal.addEventListener(
            'abort',
            () => {
              reject(options.signal.reason);
            },
            { once: true },
          );
        }),
    });
    const context = await createAgentToolContext(lifecycle);
    const controller = new AbortController();

    const resultPromise = executeAgentTool(
      context,
      { prompt: 'Investigate', description: 'Find cause' },
      controller.signal,
    );
    await vi.waitFor(() => {
      expect(context.get(IAgentTaskService).list(false)).toHaveLength(1);
    });
    controller.abort(userCancellationReason());
    const result = await resultPromise;

    expect(result.isError).toBe(true);
    expect(result.output).toContain('status: failed');
    expect(result.output).toContain('stop_reason: cancelled');
    expect(result.output).toContain('The subagent was stopped before it finished by user.');
    expect(result.output).toContain(NO_PARTIAL_OUTPUT);
    expect(result.output).not.toContain('resume_hint:');
    expect(result.output).toContain('next_step: The user stopped this subagent.');
  });

  it('hands back foreground subagent text after user cancellation and non-abort failure', async () => {
    const partialOutput = 'Found the loop at src/parser.ts:42; not verified yet.';
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: (_agentId, _request, options) =>
        new Promise((_resolve, reject) => {
          options.signal.addEventListener(
            'abort',
            () => {
              reject(options.signal.reason);
            },
            { once: true },
          );
        }),
      partialOutput: () => partialOutput,
    });
    const context = await createAgentToolContext(lifecycle);
    const controller = new AbortController();

    const resultPromise = executeAgentTool(
      context,
      { prompt: 'Investigate', description: 'Find cause' },
      controller.signal,
    );
    await vi.waitFor(() => {
      expect(context.get(IAgentTaskService).list(false)).toHaveLength(1);
    });
    controller.abort(userCancellationReason());
    const result = await resultPromise;

    expect(result.isError).toBe(true);
    expect(result.output).toContain('status: failed');
    expect(result.output).toContain('stop_reason: cancelled');
    expect(result.output).toContain(`${PARTIAL_OUTPUT_NOTICE}\n\n${partialOutput}`);
    expect(result.output).not.toContain(NO_PARTIAL_OUTPUT);
    expect(result.output).toContain('next_step: The user stopped this subagent.');

    const failedLifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: (_agentId, _request, options) => {
        expect(options.signal.aborted).toBe(false);
        return Promise.reject(new Error('provider down'));
      },
      partialOutput: () => partialOutput,
    });
    const failure = await executeAgentTool(await createAgentToolContext(failedLifecycle), {
      prompt: 'Investigate',
      description: 'Find cause',
    });

    expect(failure.isError).toBe(true);
    expect(failure.output).toContain('status: failed');
    expect(failure.output).toContain('stop_reason: error');
    expect(failure.output).toContain(
      'subagent error: The subagent was stopped before it finished. Reason: provider down',
    );
    expect(failure.output).toContain(`${PARTIAL_OUTPUT_NOTICE}\n\n${partialOutput}`);
    expect(
      failedLifecycle.publishedEvents.filter((event) => event.type === 'subagent.failed'),
    ).toEqual([
      expect.objectContaining({ subagentId: 'agent-child', error: 'provider down' }),
    ]);
  });

  it('keeps a completed foreground subagent result free of partial-output notices', async () => {
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      partialOutput: () => 'Working notes that should not be repeated.',
    });
    const context = await createAgentToolContext(lifecycle);

    const result = await executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
    });

    expect(result.isError ?? false).toBe(false);
    expect(result.output).toContain('status: completed');
    expect(result.output).toContain('child result');
    expect(result.output).not.toContain('[partial output]');
    expect(result.output).not.toContain('Working notes that should not be repeated.');
  });

  it('reports the reason when a foreground subagent is stopped for another cause', async () => {
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: (_agentId, _request, options) =>
        new Promise((_resolve, reject) => {
          options.signal.addEventListener('abort', () => reject(options.signal.reason), {
            once: true,
          });
        }),
    });
    const context = await createAgentToolContext(lifecycle);

    const resultPromise = executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
    });
    await vi.waitFor(() => {
      expect(context.get(IAgentTaskService).list(false)).toHaveLength(1);
    });
    const [task] = context.get(IAgentTaskService).list(false);
    await context.get(IAgentTaskService).stop(task!.taskId, 'Session closed');
    const result = await resultPromise;

    expect(result.isError).toBe(true);
    expect(result.output).toContain('stop_reason: stopped');
    expect(result.output).toContain(
      'The subagent was stopped before it finished. Reason: Session closed',
    );
    expect(result.output).toContain('resume_hint: Continue with Agent(resume="agent-child"');
    expect(result.output).not.toContain('The user stopped this subagent');
  });

  it('returns the spawned agent id when a foreground subagent times out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: (_agentId, _request, options) =>
        new Promise((_resolve, reject) => {
          options.signal.addEventListener(
            'abort',
            () => {
              reject(options.signal.reason);
            },
            { once: true },
          );
        }),
    });
    const context = await createAgentToolContext(lifecycle);

    const timeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const resultPromise = executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
    });
    await vi.waitFor(() => {
      expect(context.get(IAgentTaskService).list(false)).toHaveLength(1);
    });
    const deadline = timeoutSpy.mock.calls.find(([, delay]) => delay === DEFAULT_SUBAGENT_TIMEOUT_MS)?.[0];
    expect(deadline).toBeDefined();
    (deadline as () => void)();
    const result = await resultPromise;
    timeoutSpy.mockRestore();

    expect(result).toMatchObject({ isError: true });
    expect(result.output).toContain('agent_id: agent-child');
    expect(result.output).toContain('actual_subagent_type: coder');
    expect(result.output).toContain('status: failed');
    expect(result.output).toContain('subagent error: Agent timed out after 2 hours.');
    expect(result.output).toContain('resume_hint:');
    expect(result.output).toContain('Agent(resume="agent-child", prompt="continue")');
    expect(result.output).toContain('do not set subagent_type');
    expect(result.output).toContain('retains its prior context');
  });

  it('honours the configured subagent timeout over the default', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: (_agentId, _request, options) =>
        new Promise((_resolve, reject) => {
          options.signal.addEventListener(
            'abort',
            () => {
              reject(options.signal.reason);
            },
            { once: true },
          );
        }),
    });
    const context = await createAgentToolContext(lifecycle, {
      initialConfig: { subagent: { timeoutMs: 1000 } },
    });

    const resultPromise = executeAgentTool(context, {
      prompt: 'Investigate',
      description: 'Find cause',
    });
    await vi.waitFor(() => {
      expect(context.get(IAgentTaskService).list(false)).toHaveLength(1);
    });
    await vi.advanceTimersByTimeAsync(1000);
    const result = await resultPromise;

    expect(result).toMatchObject({ isError: true });
    expect(result.output).toContain('subagent error: Agent timed out after 1 second.');
  });
  it('assigns an agent-prefixed id from the real AgentTool handler', async () => {
    const lifecycle = createAgentLifecycleStub({ createAgentIds: ['agent-child'] });
    const context = await createAgentToolContext(lifecycle);
    const handler = agentHandler(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      run_in_background: true,
    });
    await handler;

    expect(handler.taskId).toMatch(/^agent-[0-9a-z]{8}$/);
    await handler.wait();
  });

  it('marks an external subagent deadline as timed_out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: (_agentId, _request, options) =>
        new Promise((_resolve, reject) => {
          options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
        }),
    });
    const context = await createAgentToolContext(lifecycle, {
      initialConfig: { subagent: { timeoutMs: 2_000 } },
    });
    const handler = agentHandler(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      run_in_background: true,
    });
    await handler;
    const terminal = handler.wait();
    await vi.advanceTimersByTimeAsync(2_000);
    await terminal;

    expect(context.get(IAgentTaskService).getTask(handler.taskId)).toMatchObject({
      status: 'timed_out',
      timeoutMs: 2_000,
    });
  });

  it('hands over partial output when a subagent ignores cancellation past the grace period', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let finishLate!: (value: { summary: string }) => void;
    const completion = new Promise<{ summary: string }>((resolve) => {
      finishLate = resolve;
    });
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: () => completion,
      partialOutput: () => 'Found the loop at src/parser.ts:42.',
    });
    const context = await createAgentToolContext(lifecycle, {
      initialConfig: { subagent: { timeoutMs: 2_000 } },
    });
    const handler = agentHandler(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      run_in_background: true,
    });
    await handler;
    const terminal = handler.wait();
    await vi.advanceTimersByTimeAsync(7_100);
    await terminal;
    finishLate({ summary: 'Late summary.' });
    await vi.advanceTimersByTimeAsync(0);

    expect(context.get(IAgentTaskService).getTask(handler.taskId)?.status).toBe('timed_out');
    expect(handler.output().preview).toBe(`${PARTIAL_OUTPUT_NOTICE}\n\nFound the loop at src/parser.ts:42.`);
  });

  it('lets a subagent finish with the default timeout metadata', async () => {
    const lifecycle = createAgentLifecycleStub({ createAgentIds: ['agent-child'] });
    const context = await createAgentToolContext(lifecycle);
    const handler = agentHandler(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      run_in_background: true,
    });
    await handler.wait();

    expect(context.get(IAgentTaskService).getTask(handler.taskId)).toMatchObject({
      status: 'completed',
      timeoutMs: DEFAULT_SUBAGENT_TIMEOUT_MS,
      stopReason: undefined,
    });
  });

  it('treats an internal TimeoutError as a generic failure with its reason', async () => {
    const internalErr = new Error('aiohttp sock_read timeout');
    internalErr.name = 'TimeoutError';
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: () => Promise.reject(internalErr),
    });
    const context = await createAgentToolContext(lifecycle, {
      initialConfig: { subagent: { timeoutMs: 900_000 } },
    });
    const handler = agentHandler(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      run_in_background: true,
    });
    await handler.wait();

    expect(context.get(IAgentTaskService).getTask(handler.taskId)).toMatchObject({
      status: 'failed',
      stopReason: 'aiohttp sock_read timeout',
    });
  });

  it('persists an explicit subagent timeout on the task info', async () => {
    const lifecycle = createAgentLifecycleStub({ createAgentIds: ['agent-child'] });
    const context = await createAgentToolContext(lifecycle, {
      initialConfig: { subagent: { timeoutMs: 1_800_000 } },
    });
    const handler = agentHandler(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      run_in_background: true,
    });
    await handler;

    expect(context.get(IAgentTaskService).getTask(handler.taskId)?.timeoutMs).toBe(1_800_000);
    await expect(handler.wait()).resolves.toBeDefined();
    expect(context.get(IAgentTaskService).getTask(handler.taskId)?.status).toBe('completed');
  });

  it('uses the configured default subagent timeout when no override exists', async () => {
    const lifecycle = createAgentLifecycleStub({ createAgentIds: ['agent-child'] });
    const context = await createAgentToolContext(lifecycle);
    const handler = agentHandler(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      run_in_background: true,
    });
    await handler;

    expect(context.get(IAgentTaskService).getTask(handler.taskId)).toMatchObject({
      detached: true,
      timeoutMs: DEFAULT_SUBAGENT_TIMEOUT_MS,
    });
    await expect(handler.wait()).resolves.toBeDefined();
    expect(context.get(IAgentTaskService).getTask(handler.taskId)?.status).toBe('completed');
  });

  it('treats timeoutMs=0 as no deadline for background subagents and preserves the metadata', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const completion = deferred<{ readonly summary: string }>();
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: (_agentId, _request, options) =>
        new Promise((resolve, reject) => {
          options.signal.addEventListener(
            'abort',
            () => {
              reject(options.signal.reason);
            },
            { once: true },
          );
          void completion.promise.then(resolve, reject);
        }),
    });
    const context = await createAgentToolContext(lifecycle, {
      initialConfig: { subagent: { timeoutMs: 0 } },
    });
    const handler = agentHandler(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      run_in_background: true,
    });
    await handler;
    await vi.advanceTimersByTimeAsync(DEFAULT_SUBAGENT_TIMEOUT_MS + 1_000);

    expect(context.get(IAgentTaskService).getTask(handler.taskId)).toMatchObject({
      status: 'running',
      detached: true,
      timeoutMs: 0,
    });

    completion.resolve({ summary: 'background child result' });
    await handler.wait();

    expect(context.get(IAgentTaskService).getTask(handler.taskId)).toMatchObject({
      status: 'completed',
      timeoutMs: 0,
      stopReason: undefined,
    });
    expect(handler.output().preview).toBe('background child result');
  });

  it('runs foreground subagents without a deadline under print mode defaults', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const completion = deferred<{ readonly summary: string }>();
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: (_agentId, _request, options) =>
        new Promise((resolve, reject) => {
          options.signal.addEventListener(
            'abort',
            () => {
              reject(options.signal.reason);
            },
            { once: true },
          );
          void completion.promise.then(resolve, reject);
        }),
    });
    const context = await createAgentToolContext(lifecycle);
    await applyPrintModeConfigDefaults(context.get(IConfigService));

    const handler = agentHandler(context, {
      prompt: 'Investigate',
      description: 'Find cause',
    });
    await vi.waitFor(() => {
      expect(context.get(IAgentTaskService).list(false)).toHaveLength(1);
    });
    await vi.advanceTimersByTimeAsync(DEFAULT_SUBAGENT_TIMEOUT_MS + 1_000);
    expect(context.get(IAgentTaskService).list(false)[0]).toMatchObject({
      status: 'running',
      timeoutMs: 0,
    });

    completion.resolve({ summary: 'foreground child result' });
    const response = await handler;
    const output = response.content.map((part) => (part.type === 'text' ? part.text : '')).join('');

    expect('outcome' in response && response.outcome.type).toBe('success');
    expect(output).toContain('foreground child result');
    expect(output).not.toContain('Agent timed out after 0 hours.');
    expect(handler.snapshot().fields['task']).toMatchObject({
      timeoutMs: 0,
      timedOut: undefined,
      stopReason: undefined,
    });
  });

  it('runs background subagents without a deadline under print mode defaults', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const completion = deferred<{ readonly summary: string }>();
    const lifecycle = createAgentLifecycleStub({
      createAgentIds: ['agent-child'],
      runCompletion: (_agentId, _request, options) =>
        new Promise((resolve, reject) => {
          options.signal.addEventListener(
            'abort',
            () => {
              reject(options.signal.reason);
            },
            { once: true },
          );
          void completion.promise.then(resolve, reject);
        }),
    });
    const context = await createAgentToolContext(lifecycle);
    await applyPrintModeConfigDefaults(context.get(IConfigService));

    const handler = agentHandler(context, {
      prompt: 'Investigate',
      description: 'Find cause',
      run_in_background: true,
    });
    await handler;
    await vi.advanceTimersByTimeAsync(DEFAULT_SUBAGENT_TIMEOUT_MS + 1_000);

    expect(context.get(IAgentTaskService).getTask(handler.taskId)).toMatchObject({
      status: 'running',
      detached: true,
      timeoutMs: 0,
    });

    completion.resolve({ summary: 'print background result' });
    await handler.wait();

    expect(context.get(IAgentTaskService).getTask(handler.taskId)).toMatchObject({
      status: 'completed',
      timeoutMs: 0,
      stopReason: undefined,
    });
  });
});

describe('AgentSwarmToolInputSchema', () => {
  const spawnInput: AgentSwarmToolInput = {
    description: 'Review files',
    prompt_template: 'Review {{item}}',
    items: ['src/a.ts', 'src/b.ts'],
    subagent_type: 'explore',
  };

  it('accepts item-based swarms up to 128 subagents', () => {
    expect(AgentSwarmToolInputSchema.safeParse(spawnInput).success).toBe(true);
    expect(
      AgentSwarmToolInputSchema.safeParse({
        ...spawnInput,
        items: Array.from({ length: 128 }, (_, index) => `src/${String(index + 1)}.ts`),
      }).success,
    ).toBe(true);
  });

  it('rejects more than 128 item-based subagents in the JSON args schema', () => {
    expect(
      AgentSwarmToolInputSchema.safeParse({
        ...spawnInput,
        items: Array.from({ length: 129 }, (_, index) => `src/${String(index + 1)}.ts`),
      }).success,
    ).toBe(false);
  });

  it('allows resumed subagents without item-based spawns', () => {
    expect(
      AgentSwarmToolInputSchema.safeParse({
        description: 'Resume one agent',
        resume_agent_ids: {
          'agent-old-1': 'Continue previous review',
        },
      }).success,
    ).toBe(true);
    expect(
      AgentSwarmToolInputSchema.safeParse({
        description: 'Resume two agents',
        resume_agent_ids: {
          'agent-old-1': 'Continue previous review A',
          'agent-old-2': 'Continue previous review B',
        },
      }).success,
    ).toBe(true);
  });

  it('references the system-reminder model list and omits removed parameters', () => {
    const properties = agentSwarmSchemaProperties<{ description?: string }>();

    expect(properties['model']?.description).toContain('<system-reminder>');
    expect(properties).not.toHaveProperty('run_in_background');
    expect(properties).not.toHaveProperty('timeout');
    expect(properties).not.toHaveProperty('fork');
  });
});

describe('AgentSwarm tool description', () => {
  let ctx: TestAgentContext;

  afterEach(async () => {
    await ctx.dispose();
  });

  function agentSwarmDescription(): string {
    const tool = ctx.toolsData().find((entry) => entry.name === 'AgentSwarm');
    expect(tool).toBeDefined();
    return tool!.description;
  }

  function agentSwarmParameters(): Record<string, unknown> {
    const tool = ctx.toolsData().find((entry) => entry.name === 'AgentSwarm');
    expect(tool?.parameters).toBeDefined();
    return tool!.parameters!;
  }

  it('documents the {{item}} placeholder', async () => {
    ctx = await openTestAgent();

    expect(agentSwarmDescription()).toContain('{{item}}');
  });

  it.each([
    { name: 'no secondary_model section', secondaryModel: undefined },
    { name: 'a single-model pool', secondaryModel: { models: { 'provider/fast': '' } } },
    {
      name: 'a multi-model pool',
      secondaryModel: {
        models: { 'provider/fast': 'fast and cheap', 'provider/smart': 'hard tasks' },
      },
    },
  ])('keeps model in parameters and omits Available models from description for $name', async ({ secondaryModel }) => {
    ctx = await openTestAgent({
      initialConfig: {
        secondaryModel,
        models: POOL_MODEL_ENTRIES,
      },
    });

    const properties = agentSwarmParameters()['properties'] as Record<
      string,
      { type?: string; enum?: unknown }
    >;
    expect(properties['model']?.type).toBe('string');
    expect(properties['model']?.enum).toBeUndefined();
    expect(agentSwarmDescription()).not.toContain('Available models');
  });
});

describe('AgentSwarm tool execution contract', () => {
  const model = useTestkitModel();
  let ctx: TestAgentContext;

  afterEach(async () => {
    await ctx.dispose();
  });

  it('runs item-based swarms through the session swarm service and renders XML results', async () => {
    const runSwarm = vi.fn(
      async (
        args: SessionSwarmRunArgs,
      ): Promise<readonly SessionSwarmRunResult[]> => {
        return args.tasks.map((task, index) => ({
          task,
          agentId: `agent-explore-${String(index + 1)}`,
          status: 'completed' as const,
          result: index === 0 ? 'explore result a' : 'explore result b',
        }));
      },
    );
    const swarmService: ISessionSwarmService = {
      _serviceBrand: undefined,
      getSwarmItem: async () => undefined,
      run: runSwarm as ISessionSwarmService['run'],
      cancel: () => {},
    };
    ctx = await openTestAgent(swarmServices(swarmService));

    const result = await runNativeTool(agentSwarmToolInSwarmMode(ctx), {
      turnId: 0,
      toolCallId: 'call_swarm',
      args: {
        description: 'Review files',
        prompt_template: 'Review {{item}}',
        items: ['src/a.ts', 'src/b.ts'],
        subagent_type: 'explore',
      },
      signal,
    });

    expect(runSwarm).toHaveBeenCalledWith({
      callerAgentId: 'main',
      tasks: [
        {
          kind: 'spawn',
          data: { kind: 'spawn', index: 1, item: 'src/a.ts', prompt: 'Review src/a.ts' },
          profileName: 'explore',
          parentToolCallId: 'call_swarm',
          prompt: 'Review src/a.ts',
          description: 'Review files #1 (explore)',
          swarmIndex: 1,
          swarmItem: 'src/a.ts',
          runInBackground: false,
          signal: expect.any(AbortSignal),
          timeout: DEFAULT_SUBAGENT_TIMEOUT_MS,
          plan: { profileName: 'explore', model: 'mock-model', modelSource: 'inherited', thinking: 'off' },
        },
        {
          kind: 'spawn',
          data: { kind: 'spawn', index: 2, item: 'src/b.ts', prompt: 'Review src/b.ts' },
          profileName: 'explore',
          parentToolCallId: 'call_swarm',
          prompt: 'Review src/b.ts',
          description: 'Review files #2 (explore)',
          swarmIndex: 2,
          swarmItem: 'src/b.ts',
          runInBackground: false,
          signal: expect.any(AbortSignal),
          timeout: DEFAULT_SUBAGENT_TIMEOUT_MS,
          plan: { profileName: 'explore', model: 'mock-model', modelSource: 'inherited', thinking: 'off' },
        },
      ],
    });
    expect(result.output).toBe([
      '<agent_swarm_result>',
      '<summary>completed: 2</summary>',
      '<subagent agent_id="agent-explore-1" item="src/a.ts" outcome="completed">explore result a</subagent>',
      '<subagent agent_id="agent-explore-2" item="src/b.ts" outcome="completed">explore result b</subagent>',
      '</agent_swarm_result>',
    ].join('\n'));
    expect(result.isError).toBeUndefined();
  });

  it('threads the chosen pool model into spawn task plans', async () => {
    const runSwarm = vi.fn(
      async (
        args: SessionSwarmRunArgs,
      ): Promise<readonly SessionSwarmRunResult[]> => {
        return args.tasks.map((task, index) => ({
          task,
          agentId: `agent-explore-${String(index + 1)}`,
          status: 'completed' as const,
          result: 'ok',
        }));
      },
    );
    const swarmService: ISessionSwarmService = {
      _serviceBrand: undefined,
      getSwarmItem: async () => undefined,
      run: runSwarm as ISessionSwarmService['run'],
      cancel: () => {},
    };
    ctx = await openTestAgent(
      swarmServices(swarmService),
      {
        initialConfig: {
          secondaryModel: {
            models: { 'provider/fast': 'fast and cheap', 'provider/smart': 'hard tasks' },
          },
          models: POOL_MODEL_ENTRIES,
        },
      },
    );

    await runNativeTool(agentSwarmToolInSwarmMode(ctx), {
      turnId: 0,
      toolCallId: 'call_swarm',
      args: {
        description: 'Review files',
        prompt_template: 'Review {{item}}',
        items: ['src/a.ts', 'src/b.ts'],
        subagent_type: 'explore',
        model: 'provider/smart',
      },
      signal,
    });

    expect(runSwarm).toHaveBeenCalledWith(
      expect.objectContaining({
        tasks: [
          expect.objectContaining({
            kind: 'spawn',
            plan: { profileName: 'explore', model: 'provider/smart', modelSource: 'secondary_pool', thinking: 'off' },
          }),
          expect.objectContaining({
            kind: 'spawn',
            plan: { profileName: 'explore', model: 'provider/smart', modelSource: 'secondary_pool', thinking: 'off' },
          }),
        ],
      }),
    );
  });

  it('rejects the removed "primary" choice before starting any subagent', async () => {
    const runSwarm = vi.fn(
      async (
        args: SessionSwarmRunArgs,
      ): Promise<readonly SessionSwarmRunResult[]> => {
        return args.tasks.map((task, index) => ({
          task,
          agentId: `agent-explore-${String(index + 1)}`,
          status: 'completed' as const,
          result: 'ok',
        }));
      },
    );
    const swarmService: ISessionSwarmService = {
      _serviceBrand: undefined,
      getSwarmItem: async () => undefined,
      run: runSwarm as ISessionSwarmService['run'],
      cancel: () => {},
    };
    ctx = await openTestAgent(
      swarmServices(swarmService),
      {
        initialConfig: {
          secondaryModel: {
            models: { 'provider/fast': 'fast and cheap' },
          },
          models: POOL_MODEL_ENTRIES,
        },
      },
    );

    const result = await runNativeTool(agentSwarmToolInSwarmMode(ctx), {
      turnId: 0,
      toolCallId: 'call_swarm',
      args: {
        description: 'Review files',
        prompt_template: 'Review {{item}}',
        items: ['src/a.ts', 'src/b.ts'],
        subagent_type: 'explore',
        model: 'primary',
      },
      signal,
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('Invalid model "primary". Available models: provider/fast.');
    expect(runSwarm).not.toHaveBeenCalled();
  });

  it('rejects model when AgentSwarm resumes existing agents without items', async () => {
    const runSwarm = vi.fn(async (): Promise<readonly SessionSwarmRunResult[]> => []);
    const swarmService: ISessionSwarmService = {
      _serviceBrand: undefined,
      getSwarmItem: async () => undefined,
      run: runSwarm as ISessionSwarmService['run'],
      cancel: () => {},
    };
    ctx = await openTestAgent(swarmServices(swarmService));

    const result = await runNativeTool(agentSwarmToolInSwarmMode(ctx), {
      turnId: 0,
      toolCallId: 'call_swarm',
      args: {
        description: 'Resume review',
        resume_agent_ids: {
          'agent-old-1': 'Continue previous review A',
        },
        model: 'mock-model',
      },
      signal,
    });

    expect(result).toMatchObject({
      isError: true,
      output: SWARM_RESUME_ONLY_WITH_MODEL_UNAVAILABLE,
    });
    expect(runSwarm).not.toHaveBeenCalled();
  });

  it('resumes mapped agents before spawning item subagents', async () => {
    const persistedItems: Record<string, string> = {
      'agent-old-1': 'src/old-a.ts',
      'agent-old-2': 'src/old-b.ts',
    };
    const getSwarmItem = vi.fn(
      async ({ agentId }: { readonly agentId: string }) => persistedItems[agentId],
    );
    const runSwarm = vi.fn(
      async (
        args: SessionSwarmRunArgs,
      ): Promise<readonly SessionSwarmRunResult[]> => {
        return args.tasks.map((task, index) => ({
          task,
          agentId: task.kind === 'resume' ? task.resumeAgentId : `agent-new-${String(index + 1)}`,
          status: 'completed' as const,
          result: `result ${String(index + 1)}`,
        }));
      },
    );
    const swarmService: ISessionSwarmService = {
      _serviceBrand: undefined,
      getSwarmItem,
      run: runSwarm as ISessionSwarmService['run'],
      cancel: () => {},
    };
    ctx = await openTestAgent(swarmServices(swarmService));

    const result = await runNativeTool(agentSwarmToolInSwarmMode(ctx), {
      turnId: 0,
      toolCallId: 'call_swarm',
      args: {
        description: 'Finish review',
        subagent_type: 'explore',
        prompt_template: 'Review {{item}}',
        items: ['src/new.ts'],
        resume_agent_ids: {
          'agent-old-1': 'Continue previous review A',
          'agent-old-2': 'Continue previous review B',
        },
      },
      signal,
    });

    expect(getSwarmItem).toHaveBeenCalledWith({
      callerAgentId: 'main',
      agentId: 'agent-old-1',
    });
    expect(getSwarmItem).toHaveBeenCalledWith({
      callerAgentId: 'main',
      agentId: 'agent-old-2',
    });
    expect(runSwarm).toHaveBeenCalledWith({
      callerAgentId: 'main',
      tasks: [
        {
          kind: 'resume',
          data: {
            kind: 'resume',
            index: 1,
            agentId: 'agent-old-1',
            item: 'src/old-a.ts',
            prompt: 'Continue previous review A',
          },
          profileName: 'subagent',
          parentToolCallId: 'call_swarm',
          prompt: 'Continue previous review A',
          description: 'Finish review #1 (resume)',
          swarmIndex: 1,
          swarmItem: 'src/old-a.ts',
          runInBackground: false,
          resumeAgentId: 'agent-old-1',
          signal: expect.any(AbortSignal),
          timeout: DEFAULT_SUBAGENT_TIMEOUT_MS,
        },
        {
          kind: 'resume',
          data: {
            kind: 'resume',
            index: 2,
            agentId: 'agent-old-2',
            item: 'src/old-b.ts',
            prompt: 'Continue previous review B',
          },
          profileName: 'subagent',
          parentToolCallId: 'call_swarm',
          prompt: 'Continue previous review B',
          description: 'Finish review #2 (resume)',
          swarmIndex: 2,
          swarmItem: 'src/old-b.ts',
          runInBackground: false,
          resumeAgentId: 'agent-old-2',
          signal: expect.any(AbortSignal),
          timeout: DEFAULT_SUBAGENT_TIMEOUT_MS,
        },
        {
          kind: 'spawn',
          data: {
            kind: 'spawn',
            index: 3,
            item: 'src/new.ts',
            prompt: 'Review src/new.ts',
          },
          profileName: 'explore',
          parentToolCallId: 'call_swarm',
          prompt: 'Review src/new.ts',
          description: 'Finish review #3 (explore)',
          swarmIndex: 3,
          swarmItem: 'src/new.ts',
          runInBackground: false,
          signal: expect.any(AbortSignal),
          timeout: DEFAULT_SUBAGENT_TIMEOUT_MS,
          plan: { profileName: 'explore', model: 'mock-model', modelSource: 'inherited', thinking: 'off' },
        },
      ],
    });
    expect(result.output).toBe([
      '<agent_swarm_result>',
      '<summary>completed: 3</summary>',
      '<subagent mode="resume" agent_id="agent-old-1" item="src/old-a.ts" outcome="completed">result 1</subagent>',
      '<subagent mode="resume" agent_id="agent-old-2" item="src/old-b.ts" outcome="completed">result 2</subagent>',
      '<subagent agent_id="agent-new-3" item="src/new.ts" outcome="completed">result 3</subagent>',
      '</agent_swarm_result>',
    ].join('\n'));
    expect(result.isError).toBeUndefined();
  });

  it('reports failed subagents inside the XML result without failing the tool', async () => {
    const runSwarm = vi.fn(
      async (
        args: SessionSwarmRunArgs,
      ): Promise<readonly SessionSwarmRunResult[]> => [
        {
          task: args.tasks[0]!,
          agentId: 'agent-coder-1',
          status: 'completed' as const,
          result: 'imports are stable',
        },
        {
          task: args.tasks[1]!,
          agentId: 'agent-coder-2',
          status: 'failed' as const,
          error: 'Agent timed out after 30s.',
        },
      ],
    );
    const swarmService: ISessionSwarmService = {
      _serviceBrand: undefined,
      getSwarmItem: async () => undefined,
      run: runSwarm as ISessionSwarmService['run'],
      cancel: () => {},
    };
    ctx = await openTestAgent(swarmServices(swarmService));

    const result = await runNativeTool(agentSwarmToolInSwarmMode(ctx), {
      turnId: 0,
      toolCallId: 'call_swarm',
      args: {
        description: 'Review files',
        prompt_template: 'Review {{item}}',
        items: ['src/a.ts', 'src/b.ts'],
      },
      signal,
    });

    expect(result.output).toBe([
      '<agent_swarm_result>',
      '<summary>completed: 1, failed: 1</summary>',
      '<resume_hint>Call AgentSwarm with resume_agent_ids using the agent_id values in this result to continue unfinished work.</resume_hint>',
      '<subagent agent_id="agent-coder-1" item="src/a.ts" outcome="completed">imports are stable</subagent>',
      '<subagent agent_id="agent-coder-2" item="src/b.ts" outcome="failed">Agent timed out after 30s.</subagent>',
      '</agent_swarm_result>',
    ].join('\n'));
    expect(result.isError).toBeUndefined();
  });

  it('omits the resume hint when incomplete subagents have no agent ids', async () => {
    const runSwarm = vi.fn(
      async (
        args: SessionSwarmRunArgs,
      ): Promise<readonly SessionSwarmRunResult[]> => [
        {
          task: args.tasks[0]!,
          status: 'failed' as const,
          error: 'Agent did not start.',
        },
        {
          task: args.tasks[1]!,
          status: 'failed' as const,
          error: 'Agent also did not start.',
        },
      ],
    );
    const swarmService: ISessionSwarmService = {
      _serviceBrand: undefined,
      getSwarmItem: async () => undefined,
      run: runSwarm as ISessionSwarmService['run'],
      cancel: () => {},
    };
    ctx = await openTestAgent(swarmServices(swarmService));

    const result = await runNativeTool(agentSwarmToolInSwarmMode(ctx), {
      turnId: 0,
      toolCallId: 'call_swarm',
      args: {
        description: 'Review files',
        prompt_template: 'Review {{item}}',
        items: ['src/a.ts', 'src/b.ts'],
      },
      signal,
    });

    expect(result.output).toBe([
      '<agent_swarm_result>',
      '<summary>failed: 2</summary>',
      '<subagent item="src/a.ts" outcome="failed">Agent did not start.</subagent>',
      '<subagent item="src/b.ts" outcome="failed">Agent also did not start.</subagent>',
      '</agent_swarm_result>',
    ].join('\n'));
    expect(result.output).not.toContain('<resume_hint>');
    expect(result.isError).toBeUndefined();
  });

  it('renders a handoff stop reason on a completed subagent and offers a resume hint', async () => {
    const runSwarm = vi.fn(
      async (
        args: SessionSwarmRunArgs,
      ): Promise<readonly SessionSwarmRunResult[]> => [
        {
          task: args.tasks[0]!,
          agentId: 'agent-coder-1',
          status: 'completed' as const,
          result: 'imports are stable',
        },
        {
          task: args.tasks[1]!,
          agentId: 'agent-coder-2',
          status: 'completed' as const,
          result: 'Stuck: the same grep keeps returning nothing.',
          stopReason: 'repeat_breaker',
        },
      ],
    );
    const swarmService: ISessionSwarmService = {
      _serviceBrand: undefined,
      getSwarmItem: async () => undefined,
      run: runSwarm as ISessionSwarmService['run'],
      cancel: () => {},
    };
    ctx = await openTestAgent(swarmServices(swarmService));

    const result = await runNativeTool(agentSwarmToolInSwarmMode(ctx), {
      turnId: 0,
      toolCallId: 'call_swarm',
      args: {
        description: 'Review files',
        prompt_template: 'Review {{item}}',
        items: ['src/a.ts', 'src/b.ts'],
      },
      signal,
    });

    expect(result.output).toBe([
      '<agent_swarm_result>',
      '<summary>completed: 2</summary>',
      '<resume_hint>Call AgentSwarm with resume_agent_ids using the agent_id values in this result to continue unfinished work.</resume_hint>',
      '<subagent agent_id="agent-coder-1" item="src/a.ts" outcome="completed">imports are stable</subagent>',
      '<subagent agent_id="agent-coder-2" item="src/b.ts" outcome="completed" stop_reason="repeat_breaker">Stuck: the same grep keeps returning nothing.</subagent>',
      '</agent_swarm_result>',
    ].join('\n'));
    expect(result.isError).toBeUndefined();
  });

  it('reports partial aborted subagents inside the XML result', async () => {
    const runSwarm = vi.fn(
      async (
        args: SessionSwarmRunArgs,
      ): Promise<readonly SessionSwarmRunResult[]> => [
        {
          task: args.tasks[0]!,
          agentId: 'agent-coder-1',
          status: 'completed' as const,
          result: 'imports are stable',
        },
        {
          task: args.tasks[1]!,
          agentId: 'agent-coder-2',
          status: 'aborted' as const,
          state: 'started' as const,
          error: 'The user manually interrupted this subagent batch before this subagent finished.',
        },
        {
          task: args.tasks[2]!,
          status: 'aborted' as const,
          state: 'not_started' as const,
          error: 'The user manually interrupted this subagent batch before this subagent was started.',
        },
      ],
    );
    const swarmService: ISessionSwarmService = {
      _serviceBrand: undefined,
      getSwarmItem: async () => undefined,
      run: runSwarm as ISessionSwarmService['run'],
      cancel: () => {},
    };
    ctx = await openTestAgent(swarmServices(swarmService));

    const result = await runNativeTool(agentSwarmToolInSwarmMode(ctx), {
      turnId: 0,
      toolCallId: 'call_swarm',
      args: {
        description: 'Review files',
        prompt_template: 'Review {{item}}',
        items: ['src/a.ts', 'src/b.ts', 'src/c.ts'],
      },
      signal,
    });

    expect(result.output).toBe([
      '<agent_swarm_result>',
      '<summary>completed: 1, aborted: 2</summary>',
      '<resume_hint>Call AgentSwarm with resume_agent_ids using the agent_id values in this result to continue unfinished work.</resume_hint>',
      '<subagent agent_id="agent-coder-1" item="src/a.ts" outcome="completed">imports are stable</subagent>',
      '<subagent agent_id="agent-coder-2" item="src/b.ts" state="started" outcome="aborted">The user manually interrupted this subagent batch before this subagent finished.</subagent>',
      '<subagent item="src/c.ts" state="not_started" outcome="aborted">The user manually interrupted this subagent batch before this subagent was started.</subagent>',
      '</agent_swarm_result>',
    ].join('\n'));
    expect(result.isError).toBeUndefined();
  });

  it('declares broad accesses and does not expose permission rule argument matching', async () => {
    ctx = await openTestAgent();

    const preparation = await prepareNativeTool(agentSwarmToolInSwarmMode(ctx), {
      description: 'Review files',
      prompt_template: 'Review {{item}}',
      items: ['src/a.ts', 'src/b.ts'],
    });

    const prepared = preparation?.prepared;
    expect(prepared?.accesses).toEqual(ToolAccesses.all());
    expect(prepared?.approvalRule).toBe('AgentSwarm');
    expect(prepared?.matchesRule).toBeUndefined();
    expect(prepared?.description).toBe('Launching agent swarm: Review files');
    expect(prepared?.display).toMatchObject({
      kind: 'agent_call',
      agent_name: 'swarm (2 subagents)',
      prompt: 'Review files',
    });
  });

  it('counts resumed and item-based subagents in the display name', async () => {
    ctx = await openTestAgent();

    const preparation = await prepareNativeTool(agentSwarmToolInSwarmMode(ctx), {
      description: 'Finish review',
      prompt_template: 'Review {{item}}',
      items: ['src/new.ts'],
      resume_agent_ids: {
        'agent-old-1': 'Continue previous review A',
        'agent-old-2': 'Continue previous review B',
      },
    });

    expect(preparation?.prepared.display).toMatchObject({
      agent_name: 'swarm (3 subagents)',
      prompt: 'Finish review',
    });
  });

  it('rejects calls while swarm mode is off without turning it on', async () => {
    const runSwarm = vi.fn(async (): Promise<readonly SessionSwarmRunResult[]> => []);
    const swarmService: ISessionSwarmService = {
      _serviceBrand: undefined,
      getSwarmItem: async () => undefined,
      run: runSwarm as ISessionSwarmService['run'],
      cancel: () => {},
    };
    ctx = await openTestAgent(swarmServices(swarmService));

    const result = await runNativeTool(agentSwarmTool(ctx), {
      turnId: 0,
      toolCallId: 'call_swarm',
      args: {
        description: 'Review files',
        prompt_template: 'Review {{item}}',
        items: ['src/a.ts', 'src/b.ts'],
      },
      signal,
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('Swarm mode is off, so AgentSwarm did not run');
    expect(runSwarm).not.toHaveBeenCalled();
    expect(ctx.get(IAgentSwarmService).isActive).toBe(false);
  });

  it('answers a model-started AgentSwarm call with an error while swarm mode is off', async () => {
    const runSwarm = vi.fn(async (): Promise<readonly SessionSwarmRunResult[]> => []);
    const swarmService: ISessionSwarmService = {
      _serviceBrand: undefined,
      getSwarmItem: async () => undefined,
      run: runSwarm as ISessionSwarmService['run'],
      cancel: () => {},
    };
    ctx = await openTestAgent({ model: model() }, swarmServices(swarmService));
    const swarmModeUpdates: boolean[] = [];
    const subscription = ctx.get(IEventBus).subscribe(AgentStatusUpdated, (event) => {
      if (event.swarmMode !== undefined) swarmModeUpdates.push(event.swarmMode);
    });

    model().script(reply(say('I will start a swarm.'), agentSwarmCall()));
    model().script(say('I will review the files myself.'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Review the files' }] });
    await ctx.untilTurnEnd();
    subscription.dispose();

    expect(runSwarm).not.toHaveBeenCalled();
    expect(swarmModeUpdates).toEqual([]);
    expect(ctx.get(IAgentSwarmService).isActive).toBe(false);
    expect(JSON.stringify(ctx.get(IAgentLoopService).history())).toContain(
      'Swarm mode is off, so AgentSwarm did not run',
    );
  });

  it('runs a model-started AgentSwarm call in a one-task swarm and turns swarm mode off after the turn', async () => {
    const runSwarm = vi.fn(
      async (args: SessionSwarmRunArgs): Promise<readonly SessionSwarmRunResult[]> =>
        args.tasks.map((task, index) => ({
          task,
          agentId: `agent-explore-${String(index + 1)}`,
          status: 'completed' as const,
          result: 'ok',
        })),
    );
    const swarmService: ISessionSwarmService = {
      _serviceBrand: undefined,
      getSwarmItem: async () => undefined,
      run: runSwarm as ISessionSwarmService['run'],
      cancel: () => {},
    };
    ctx = await openTestAgent({ model: model() }, swarmServices(swarmService));
    const swarm = ctx.get(IAgentSwarmService);
    swarm.enter('task');

    model().script(reply(say('I will start a swarm.'), agentSwarmCall()));
    model().script(say('The swarm finished.'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Review the files' }] });
    await ctx.untilTurnEnd();

    expect(runSwarm).toHaveBeenCalledTimes(1);
    expect(swarm.isActive).toBe(false);
  });
});

describe('Agent tools', () => {
  const model = useTestkitModel();
  let context: IAgentLoopService;
  let ctx: TestAgentContext;
  let profile: IAgentLoopService;
  let tempHomeDirs: string[] = [];

  afterEach(async () => {
    try {
      await ctx.expectResumeMatches();
    } finally {
      try {
        await ctx.dispose();
      } finally {
        for (const dir of tempHomeDirs) {
          rmSync(dir, { recursive: true, force: true });
        }
        tempHomeDirs = [];
      }
    }
  });

  describe('PreToolUse blocking', () => {
    let exec: ReturnType<typeof vi.fn>;
    let triggered: Array<[string, string, number]>;

    beforeEach(async () => {
      exec = vi.fn<IHostProcessService['spawn']>().mockRejectedValue(new Error('Bash should not execute'));
      triggered = [];
      const hookEngine = makeHookRunner(
        [
          {
            event: 'PreToolUse',
            matcher: 'Bash',
            command: nodeShellCommand("process.stderr.write('blocked by PreToolUse'); process.exit(2)"),
          },
          {
            event: 'PostToolUseFailure',
            matcher: 'Bash',
            command: 'exit 0',
          },
        ],
        {
          onTriggered: (event, target, count) => {
            triggered.push([event, target, count]);
          },
        },
      );
      ctx = await openTestAgent(
        { model: model() },
        execEnvServices({ processRunner: createFakeProcessRunner({ spawn: exec as unknown as IHostProcessService['spawn'] }) }),
        externalHookServices(hookEngine),
      );
      context = ctx.get(IAgentLoopService);
      profile = ctx.get(IAgentLoopService);
      profile.update({ activeToolNames: ['Bash'] });
    });

    it('blocks tools before permission and emits PostToolUseFailure', async () => {
      model().script(reply(say('I will run Bash.'), bashCall()));
      model().script(say('The hook blocked Bash.'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Try Bash' }] });

      await ctx.untilTurnEnd();

      expect(exec).not.toHaveBeenCalled();
      expect(triggered).toEqual([
        ['PreToolUse', 'Bash', 1],
        ['PostToolUseFailure', 'Bash', 1],
      ]);
      expect(JSON.stringify(context.history())).toContain('blocked by PreToolUse');
    });
  });

  describe('successful Bash hook flow', () => {
    let resolved: Array<[string, string, string]>;

    beforeEach(async () => {
      resolved = [];
      const hookEngine = makeHookRunner(
        [
          {
            event: 'PreToolUse',
            matcher: 'Bash',
            command: hookPayloadAssertCommand({
              event: 'PreToolUse',
              toolName: 'Bash',
              toolCallId: 'call_bash',
              toolInputCommand: 'printf hook-output',
            }),
          },
          {
            event: 'PostToolUse',
            matcher: 'Bash',
            command: hookPayloadAssertCommand({
              event: 'PostToolUse',
              toolName: 'Bash',
              toolCallId: 'call_bash',
              toolInputCommand: 'printf hook-output',
              toolOutput: 'hook-output',
            }),
          },
        ],
        {
          onResolved: (event, target, action) => {
            resolved.push([event, target, action]);
          },
        },
      );
      ctx = await openTestAgent(
        { model: model() },
        execEnvServices({ processRunner: createCommandRunner('hook-output') }),
        externalHookServices(hookEngine),
      );
      profile = ctx.get(IAgentLoopService);
      profile.update({ activeToolNames: ['Bash'] });
      await ctx.rpc.setPermission({ mode: 'auto' });
    });

    it('runs PreToolUse before successful tools and emits PostToolUse with output', async () => {
      model().script(reply(say('I will run Bash.'), bashCall()));
      model().script(say('Bash returned hook-output.'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Run Bash' }] });

      await ctx.untilTurnEnd();

      await vi.waitFor(() => {
        expect(resolved).toEqual([
          ['PreToolUse', 'Bash', 'allow'],
          ['PostToolUse', 'Bash', 'allow'],
        ]);
      });
    });
  });

  describe('failed Bash hook flow', () => {
    let resolved: Array<[string, string, string]>;

    beforeEach(async () => {
      resolved = [];
      const hookEngine = makeHookRunner(
        [
          {
            event: 'PostToolUseFailure',
            matcher: 'Bash',
            command: hookPayloadAssertCommand({
              event: 'PostToolUseFailure',
              toolName: 'Bash',
              toolCallId: 'call_bash',
              toolInputCommand: 'printf hook-output',
              errorMessageIncludes: 'hook-output\nCommand failed with exit code: 2.',
            }),
          },
        ],
        {
          onResolved: (event, target, action) => {
            resolved.push([event, target, action]);
          },
        },
      );
      ctx = await openTestAgent(
        { model: model() },
        execEnvServices({ processRunner: createFailingCommandRunner('hook-output') }),
        externalHookServices(hookEngine),
      );
      profile = ctx.get(IAgentLoopService);
      profile.update({ activeToolNames: ['Bash'] });
      await ctx.rpc.setPermission({ mode: 'auto' });
    });

    it('emits PostToolUseFailure with payload when a builtin tool execution fails', async () => {
      model().script(reply(say('I will run Bash.'), bashCall()));
      model().script(say('Bash failed.'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Run Bash' }] });

      await ctx.untilTurnEnd();

      await vi.waitFor(() => {
        expect(resolved).toEqual([['PostToolUseFailure', 'Bash', 'allow']]);
      });
    });
  });

  describe('Bash tool call start event', () => {
    beforeEach(async () => {
      ctx = await openTestAgent({ model: model() }, execEnvServices({ processRunner: createCommandRunner('ok') }));
      profile = ctx.get(IAgentLoopService);
      profile.update({ activeToolNames: ['Bash'] });
      await ctx.rpc.setPermission({ mode: 'yolo' });
    });

    it('uses builtin descriptions on tool call start events', async () => {
      model().script(reply(say('I will run Bash.'), bashCall()));
      model().script(say('Bash returned ok.'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Run Bash' }] });
      await ctx.untilTurnEnd();

      const started = ctx.allEvents.find(
        (event) => event.type === '[rpc]' && event.event === 'tool.call.started',
      );
      expect(started?.args).toMatchObject({
        description: 'Running: printf hook-output',
      });
    });
  });

  describe('foreground Agent tool recovery', () => {
    beforeEach(async () => {
      const lifecycle = createAgentLifecycleStub({
        createAgentIds: ['agent-child'],
        runCompletion: async () => {
          throw new Error('Subagent turn failed before completing its final summary: reason=max_tokens');
        },
      });
      ctx = await openTestAgent(
        { model: model() },
        sessionService(IAgentLifecycleService, lifecycle),
        );
      wireRealSubagentService(ctx, lifecycle);
    });

    it('continues after a foreground Agent tool returns a max_tokens failure', async () => {
      model().script(reply(say('I will delegate.'), agentCall()));
      model().script(say('I recovered from the subagent failure.'));

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Use an agent' }] });
      await ctx.untilTurnEnd();

      expect(ctx.contextData().history).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            role: 'tool',
            toolCallId: 'call_agent',
            content: [
              expect.objectContaining({
                text: expect.stringContaining('reason=max_tokens'),
              }),
            ],
          }),
          expect.objectContaining({
            role: 'assistant',
            content: [
              expect.objectContaining({
                text: 'I recovered from the subagent failure.',
              }),
            ],
          }),
        ]),
      );
    });

    it('fails an agent run when the final summary is truncated', async () => {
      await ctx.dispose();
      ctx = await openTestAgent({ model: model() });
      model().script(finishWith('truncated', say('partial summary')));

      const run = await runAgentTurn(
        currentAgentHandle(ctx, 'agent-child'),
        { kind: 'prompt', prompt: 'Investigate' },
        { signal },
      );

      await expect(run.completion).rejects.toThrow(
        'Subagent turn failed before completing its final summary: reason=max_tokens',
      );
    });
  });

  describe('registered user tool failure hooks', () => {
    let resolved: Array<[string, string, string]>;

    beforeEach(async () => {
      const lookupCall = call('Lookup', { query: 'moon' }, { id: 'call_lookup', invalid: true });
      resolved = [];
      const hookEngine = makeHookRunner(
        [
          {
            event: 'PostToolUseFailure',
            matcher: 'Lookup',
            command: hookErrorMessageAssertCommand('rich failure text'),
          },
        ],
        {
          onResolved: (event, target, action) => {
            resolved.push([event, target, action]);
          },
        },
      );
      ctx = await openTestAgent({ model: model() }, externalHookServices(hookEngine));
      await ctx.rpc.setPermission({ mode: 'auto' });
      await ctx.rpc.registerTool({
        name: 'Lookup',
        description: 'Look up a short test value.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string' },
          },
          required: ['query'],
          additionalProperties: false,
        },
      });
      model().script(reply(say('I will look it up.'), lookupCall));
    });

    it('passes text from content-part error outputs to PostToolUseFailure hooks', async () => {
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Look up moon' }] });
      await ctx.untilToolCall({
        isError: true,
        output: [{ type: 'text', text: 'rich failure text' }],
      });

      model().script(say('The lookup failed.'));
      await ctx.untilTurnEnd();

      await vi.waitFor(() => {
        expect(resolved).toEqual([['PostToolUseFailure', 'Lookup', 'allow']]);
      });
    });
  });

  describe('active builtin tool set', () => {
    beforeEach(async () => {
      ctx = await openTestAgent({ model: model() });
      profile = ctx.get(IAgentLoopService);
      profile.update({ activeToolNames: ['Write', 'Bash'] });
    });

    it('uses the active builtin tool set as the LLM visible tools', async () => {
      model().script(say('ready'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Which tools are active?' }] });

      await ctx.untilTurnEnd();
      expect(lastModelInput(model())).toMatchInlineSnapshot(`
      system: <system-prompt>
      tools: Bash, Write
      messages:
        user: text "Which tools are active?"
    `);
    });
  });

  describe('Bash background mode', () => {
    beforeEach(async () => {
      const cwd = mkdtempSync(join(tmpdir(), 'kimi background 测-'));
      tempHomeDirs.push(cwd);
      ctx = await openTestAgent({ model: model(), cwd }, await realHostServices());
      profile = ctx.get(IAgentLoopService);
      profile.update({ activeToolNames: ['Bash'] });
      await ctx.rpc.setPermission({ mode: 'yolo' });
    });

    it('supports Bash background mode without task management tools', async () => {
      const bashOnly = ctx.toolsData().find((tool) => tool.name === 'Bash');
      expect(bashOnly).toBeDefined();
      expect(bashOnly!.description).toContain('run_in_background=true');
      expect(bashOnly!.description).toContain('moved to the background instead of being killed');

      const connected = deferred<void>();
      const sockets = new Set<Socket>();
      const server = createServer((socket) => {
        sockets.add(socket);
        connected.resolve();
        socket.on('close', () => sockets.delete(socket));
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (address === null || typeof address === 'string') throw new Error('expected TCP address');

      try {
        const command = nodeShellCommand(
          `const net = require('node:net');` +
          `const socket = net.connect(${address.port}, '127.0.0.1');` +
          `socket.pipe(process.stdout);`,
        );
        model().script(
          reply(
            say('Starting in background.'),
            call('Bash', { command, run_in_background: true, description: 'gated task' }, { id: 'call_bg' }),
          ),
        );
        model().script(say('Started.'));
        model().script(say('Background task finished.'));
        await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Start a background command.' }] });
        await ctx.untilTurnEnd();

        const tasks = ctx.get(IAgentTaskService);
        const result = model().requests('main')[1]?.view.messages.find(
          (message) => message.role === 'tool' && message.callId === 'call_bg',
        )?.text;
        const environment = ctx.get(IAgentEnvironmentService);
        const diagnostics = () => JSON.stringify({
          shell: environment.inspect().host?.shellPath,
          cwd: environment.workspaceRoots().workDir,
          result,
          tasks: tasks.list(false),
          connections: sockets.size,
        });
        const active = tasks.list(true);
        expect(active, diagnostics()).toHaveLength(1);
        const taskId = active[0]!.taskId;
        expect(active[0], diagnostics()).toMatchObject({ kind: 'process', status: 'running', detached: true });
        expect(result?.split('\n'), diagnostics()).toContain(`task_id: ${taskId}`);

        const completion = tasks.wait(taskId, TIMEOUTS.wait);
        await Promise.race([connected.promise, completion]);
        expect(sockets.size, diagnostics()).toBe(1);
        for (const socket of sockets) socket.end('done');
        await expect(completion).resolves.toMatchObject({ status: 'completed', exitCode: 0 });
        await expect(tasks.readOutput(taskId)).resolves.toContain('done');

        await ctx.untilTurnEnd();
        expect(JSON.stringify(modelInputs(model()))).toContain('task.completed');
        const notification = model().requests('main')[2]?.userTextsSinceReply.join('\n');
        expect(notification).toContain('type="task.completed"');
        expect(notification).toContain(`source_id="${taskId}"`);
      } finally {
        for (const socket of sockets) socket.destroy();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });

  describe('AgentSwarm visibility', () => {
    beforeEach(async () => {
      ctx = await openTestAgent({ model: model() });
      profile = ctx.get(IAgentLoopService);
      profile.update({ activeToolNames: ['AgentSwarm'] });
    });

    it('exposes AgentSwarm by default', () => {
      expect(ctx.toolsData().some((tool) => tool.name === 'AgentSwarm')).toBe(true);
    });
  });

  describe('registered user tools', () => {
    const lookupCall = call('Lookup', { query: 'moon' }, { id: 'call_lookup', invalid: true });

    beforeEach(async () => {
      ctx = await openTestAgent({ model: model() });
      await ctx.rpc.setPermission({ mode: 'auto' });
      await ctx.rpc.registerTool({
        name: 'Lookup',
        description: 'Look up a short test value.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string' },
          },
          required: ['query'],
          additionalProperties: false,
        },
      });
    });

    it('routes registered user tools through tool.call request/response', async () => {
      await ctx.restorePersisted();
      model().script(reply(say('I will look it up.'), lookupCall));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Look up moon' }] });
      expect(
        await ctx.untilToolCall({
          content: 'moon-result',
          output: 'moon-result',
        }),
      ).toMatchInlineSnapshot(`
        [emit] agent.status.updated        { "time": "<time>", "agentId": "main", "model": "mock-model", "thinkingEffort": "off", "maxContextTokens": 1000000 }
        [wire] permission.set_mode         { "agentId": "main", "mode": "auto", "time": "<time>" }
        [emit] agent.status.updated        { "time": "<time>", "agentId": "main", "permission": "auto" }
        [wire] tools.register_user_tool    { "name": "Lookup", "description": "Look up a short test value.", "parameters": { "type": "object", "properties": { "query": { "type": "string" } }, "required": [ "query" ], "additionalProperties": false }, "agentId": "main", "time": "<time>" }
        [emit] prompt.submitted            { "time": "<time>", "agentId": "main", "promptId": "<msg-1>", "userMessageId": "<msg-1>", "status": "running", "content": [ { "type": "text", "text": "Look up moon" } ], "origin": { "kind": "user" }, "createdAt": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "prompt.submitted", "message": { "role": "user", "content": [ { "type": "text", "text": "Look up moon" } ], "attributes": { "promptId": "<msg-1>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-1>" } } } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "turn.started", "turnId": 0, "trigger": "normal", "message": { "role": "user", "content": [ { "type": "text", "text": "Look up moon" } ], "attributes": { "promptId": "<msg-1>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-1>" } }, "origin": { "kind": "user" }, "promptId": "<msg-1>", "promptIds": [ "<msg-1>" ] } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "source": "normal", "promptId": "<msg-1>", "message": { "role": "user", "content": [ { "type": "text", "text": "Look up moon" } ], "attributes": { "promptId": "<msg-1>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-1>" } } } }
        [emit] context.spliced             { "time": "<time>", "agentId": "main", "start": 0, "deleteCount": 0, "messages": [ { "role": "user", "content": [ { "type": "text", "text": "Look up moon" } ], "id": "<msg-1>", "origin": { "kind": "user" } } ] }
        [wire] turn.prompt                 { "agentId": "main", "input": [ { "type": "text", "text": "Look up moon" } ], "origin": { "kind": "user" }, "promptId": "<msg-1>", "turnId": 0, "trigger": "normal", "time": "<time>" }
        [wire] context.append_message      { "agentId": "main", "message": { "role": "user", "content": [ { "type": "text", "text": "Look up moon" } ], "toolCalls": [], "id": "<msg-1>", "origin": { "kind": "user" } }, "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "step.started", "turnId": 0, "step": 1, "stepId": "<uuid-1>" } }
        [emit] prompt.started              { "time": "<time>", "agentId": "main", "promptId": "<msg-1>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "prompt.reminded", "message": { "role": "user", "content": [ { "type": "text", "text": "<auto-mode-enter-reminder>" } ], "attributes": { "origin": { "kind": "injection", "variant": "permission_mode" } } } } }
        [wire] plugin.session_start        { "agentId": "main", "content": null, "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "step": 1, "source": "remind", "message": { "role": "user", "content": [ { "type": "text", "text": "<auto-mode-enter-reminder>" } ], "attributes": { "origin": { "kind": "injection", "variant": "permission_mode" } } } } }
        [emit] context.spliced             { "time": "<time>", "agentId": "main", "start": 1, "deleteCount": 0, "messages": [ { "role": "user", "content": [ { "type": "text", "text": "<auto-mode-enter-reminder>" } ], "origin": { "kind": "injection", "variant": "permission_mode" } } ] }
        [wire] context.append_message      { "agentId": "main", "message": { "role": "user", "content": [ { "type": "text", "text": "<auto-mode-enter-reminder>" } ], "toolCalls": [], "origin": { "kind": "injection", "variant": "permission_mode" } }, "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "tools.settled", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "ExitPlanMode", "FetchURL", "GetGoal", "Glob", "Grep", "Read", "ReadMediaFile", "select_tools", "SetGoalBudget", "Skill", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "Write" ] } }
        [wire] tools.settled               { "agentId": "main", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "ExitPlanMode", "FetchURL", "GetGoal", "Glob", "Grep", "Read", "ReadMediaFile", "select_tools", "SetGoalBudget", "Skill", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "Write" ], "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.started", "provider": "openai", "model": "mock-model", "thinkingEffort": "off", "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 2, "turnId": 0, "step": 1 } }
        [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "step.begin", "uuid": "<uuid-1>", "turnId": "0", "step": 1 }, "time": "<time>" }
        [wire] tool_select.initialized     { "agentId": "main", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "ExitPlanMode", "FetchURL", "GetGoal", "Glob", "Grep", "Lookup", "Read", "ReadMediaFile", "select_tools", "SetGoalBudget", "Skill", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "Write" ], "time": "<time>" }
        [wire] llm.tools_snapshot          { "agentId": "main", "hash": "<tools-hash>", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "ExitPlanMode", "FetchURL", "GetGoal", "Glob", "Grep", "Read", "SetGoalBudget", "Skill", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "Write" ], "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.requested", "provider": "openai", "model": "mock-model", "thinkingEffort": "off", "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 2, "kind": "loop", "modelAlias": "mock-model", "turnStep": "0.1", "attempt": "1", "turnId": 0, "step": 1 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.response_header", "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "turnId": 0, "step": 1 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.message_id", "messageId": "testkit-0", "turnId": 0, "step": 1 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "text", "text": "I will look it up." }, "block": 0, "turnId": 0, "step": 1 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "function", "id": "call_lookup", "name": "Lookup", "arguments": "", "_streamIndex": 0 }, "turnId": 0, "step": 1 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "tool_call_part", "argumentsPart": "{\\"query\\":\\"moon\\"}", "index": 0, "toolCallId": "call_lookup" }, "turnId": 0, "step": 1 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.usage", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>", "raw": { "prompt_tokens": "<tokens>", "completion_tokens": "<tokens>", "total_tokens": "<tokens>", "cached_tokens": "<tokens>", "prompt_tokens_details": { "cached_tokens": "<tokens>" } } }, "turnId": 0, "step": 1 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.tool_call_end", "index": 0, "toolCall": { "type": "function", "id": "call_lookup", "name": "Lookup", "arguments": "{\\"query\\":\\"moon\\"}" }, "turnId": 0, "step": 1 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.finish", "finish": { "finishReason": "tool_calls", "rawFinishReason": "tool_calls" }, "turnId": 0, "step": 1 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.timing", "turnId": 0, "step": 1 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.ended", "turnId": 0, "step": 1, "outcome": { "type": "done", "message": { "role": "assistant", "content": [ { "type": "text", "text": "I will look it up." } ], "toolCalls": [ { "type": "function", "id": "call_lookup", "name": "Lookup", "arguments": "{\\"query\\":\\"moon\\"}" } ], "attributes": { "source": "llm", "model": { "provider": "openai", "model": "mock-model" }, "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "finish": { "finishReason": "tool_calls", "rawFinishReason": "tool_calls" }, "messageId": "testkit-0" } }, "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "finish": { "finishReason": "tool_calls", "rawFinishReason": "tool_calls" }, "messageId": "testkit-0", "timing": {} } } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "step": 1, "source": "llm", "message": { "role": "assistant", "content": [ { "type": "text", "text": "I will look it up." } ], "toolCalls": [ { "type": "function", "id": "call_lookup", "name": "Lookup", "arguments": "{\\"query\\":\\"moon\\"}" } ], "attributes": { "source": "llm", "model": { "provider": "openai", "model": "mock-model" }, "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "finish": { "finishReason": "tool_calls", "rawFinishReason": "tool_calls" }, "messageId": "testkit-0" } } } }
        [emit] context.spliced             { "time": "<time>", "agentId": "main", "start": 2, "deleteCount": 0, "messages": [ { "role": "assistant", "content": [ { "type": "text", "text": "I will look it up." } ], "toolCalls": [ { "type": "function", "id": "call_lookup", "name": "Lookup", "arguments": "{\\"query\\":\\"moon\\"}" } ], "providerMessageId": "testkit-0", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } } ] }
        [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "content.part", "uuid": "<uuid-2>", "turnId": "0", "step": 1, "stepUuid": "<uuid-1>", "block": 0, "part": { "type": "text", "text": "I will look it up." }, "startedAt": "<time>" }, "time": "<time>" }
        [wire] usage.record                { "agentId": "main", "model": "mock-model", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "usageScope": "turn", "time": "<time>" }
        [emit] agent.status.updated        { "time": "<time>", "agentId": "main", "usage": { "byModel": { "mock-model": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } }, "total": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "currentTurn": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } } }
        [emit] tool.call.started           { "time": "<time>", "agentId": "main", "origin": "loop", "turnId": 0, "toolCallId": "call_lookup", "name": "Lookup", "args": { "query": "moon" } }
        [emit] tool.updated                { "time": "<time>", "agentId": "main", "origin": "loop", "turnId": 0, "toolCallId": "call_lookup", "taskId": "<taskId>", "status": "running", "detached": false, "fields": {} }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "tool.started", "taskId": "<taskId>", "turnId": 0, "step": 1, "toolCall": { "type": "function", "id": "call_lookup", "name": "Lookup", "arguments": "{\\"query\\":\\"moon\\"}" }, "args": { "query": "moon" } } }
        [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "tool.call", "uuid": "<uuid-3>", "turnId": "0", "step": 1, "stepUuid": "<uuid-1>", "toolCallId": "call_lookup", "callIndex": 0, "name": "Lookup", "args": { "query": "moon" }, "argsRaw": "{\\"query\\":\\"moon\\"}" }, "time": "<time>" }
        [wire] interaction.request         { "agentId": "main", "id": "<user_tool-1>", "kind": "user_tool", "toolCallId": "call_lookup", "request": { "turnId": 0, "toolCallId": "call_lookup", "name": "Lookup", "args": { "query": "moon" } }, "time": "<time>" }
        [emit] toolCall                    { "turnId": 0, "toolCallId": "call_lookup", "args": { "query": "moon" } }
      `);
      expect(lastModelInput(model())).toMatchInlineSnapshot(`
        system: <system-prompt>
        tools: Agent, AgentSwarm, AskUserQuestion, Bash, CreateGoal, CronCreate, CronDelete, CronList, Edit, ExitPlanMode, FetchURL, GetGoal, Glob, Grep, Read, SetGoalBudget, Skill, TaskList, TaskOutput, TaskStop, TodoList, UpdateGoal, Write
        messages:
          user: text "Look up moon"
          user: text <auto-mode-enter-reminder>
      `);

      model().script(say('The lookup result is moon-result.'));
      expect(await ctx.untilTurnEnd()).toMatchInlineSnapshot(`
        [wire] interaction.resolved        { "agentId": "main", "id": "<user_tool-1>", "response": { "content": "moon-result", "output": "moon-result" }, "time": "<time>" }
        [emit] tool.updated                { "time": "<time>", "agentId": "main", "origin": "loop", "turnId": 0, "toolCallId": "call_lookup", "taskId": "<taskId>", "status": "running", "detached": false, "fields": {} }
        [emit] tool.updated                { "time": "<time>", "agentId": "main", "origin": "loop", "turnId": 0, "toolCallId": "call_lookup", "taskId": "<taskId>", "status": "success", "detached": false, "fields": {} }
        [emit] tool.result                 { "time": "<time>", "agentId": "main", "origin": "loop", "turnId": 0, "toolCallId": "call_lookup", "output": "moon-result" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "tool.ended", "taskId": "<taskId>", "turnId": 0, "step": 1, "toolCallId": "call_lookup", "outcome": { "type": "succeeded", "message": { "role": "tool", "content": [ { "type": "text", "text": "moon-result" } ], "toolCallId": "call_lookup", "attributes": { "source": "tool" } } }, "detached": false, "result": { "output": "moon-result" } } }
        [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "tool.result", "parentUuid": "<uuid-3>", "toolCallId": "call_lookup", "result": { "output": "moon-result" } }, "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "step": 1, "source": "tool", "message": { "role": "tool", "content": [ { "type": "text", "text": "moon-result" } ], "toolCallId": "call_lookup", "attributes": { "source": "tool" } } } }
        [emit] context.spliced             { "time": "<time>", "agentId": "main", "start": 3, "deleteCount": 0, "messages": [ { "role": "tool", "content": [ { "type": "text", "text": "moon-result" } ], "toolCallId": "call_lookup" } ] }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "step.ended", "turnId": 0, "step": 1, "outcome": { "type": "continue" }, "timing": {}, "llmTiming": {} } }
        [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "step.end", "uuid": "<uuid-1>", "turnId": "0", "step": 1, "finishReason": "tool_use", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "messageId": "testkit-0", "providerFinishReason": "tool_calls", "rawFinishReason": "tool_calls", "provider": "openai", "model": "mock-model" }, "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "step.started", "turnId": 0, "step": 2, "stepId": "<uuid-4>" } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.started", "provider": "openai", "model": "mock-model", "thinkingEffort": "off", "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 4, "turnId": 0, "step": 2 } }
        [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "step.begin", "uuid": "<uuid-4>", "turnId": "0", "step": 2 }, "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.requested", "provider": "openai", "model": "mock-model", "thinkingEffort": "off", "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 4, "kind": "loop", "modelAlias": "mock-model", "turnStep": "0.2", "attempt": "1", "turnId": 0, "step": 2 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.response_header", "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "turnId": 0, "step": 2 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.message_id", "messageId": "testkit-1", "turnId": 0, "step": 2 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "text", "text": "The lookup result is moon-result." }, "block": 0, "turnId": 0, "step": 2 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.usage", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>", "raw": { "prompt_tokens": "<tokens>", "completion_tokens": "<tokens>", "total_tokens": "<tokens>", "cached_tokens": "<tokens>", "prompt_tokens_details": { "cached_tokens": "<tokens>" } } }, "turnId": 0, "step": 2 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.finish", "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "turnId": 0, "step": 2 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.timing", "turnId": 0, "step": 2 } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.ended", "turnId": 0, "step": 2, "outcome": { "type": "done", "message": { "role": "assistant", "content": [ { "type": "text", "text": "The lookup result is moon-result." } ], "toolCalls": [], "attributes": { "source": "llm", "model": { "provider": "openai", "model": "mock-model" }, "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "messageId": "testkit-1" } }, "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "messageId": "testkit-1", "timing": {} } } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "step": 2, "source": "llm", "message": { "role": "assistant", "content": [ { "type": "text", "text": "The lookup result is moon-result." } ], "toolCalls": [], "attributes": { "source": "llm", "model": { "provider": "openai", "model": "mock-model" }, "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "messageId": "testkit-1" } } } }
        [emit] context.spliced             { "time": "<time>", "agentId": "main", "start": 4, "deleteCount": 0, "messages": [ { "role": "assistant", "content": [ { "type": "text", "text": "The lookup result is moon-result." } ], "toolCalls": [], "providerMessageId": "testkit-1", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } } ] }
        [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "content.part", "uuid": "<uuid-5>", "turnId": "0", "step": 2, "stepUuid": "<uuid-4>", "block": 0, "part": { "type": "text", "text": "The lookup result is moon-result." }, "startedAt": "<time>" }, "time": "<time>" }
        [wire] usage.record                { "agentId": "main", "model": "mock-model", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "usageScope": "turn", "time": "<time>" }
        [emit] agent.status.updated        { "time": "<time>", "agentId": "main", "usage": { "byModel": { "mock-model": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } }, "total": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "currentTurn": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } } }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "step.ended", "turnId": 0, "step": 2, "outcome": { "type": "done" }, "timing": {}, "llmTiming": {} } }
        [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "step.end", "uuid": "<uuid-4>", "turnId": "0", "step": 2, "finishReason": "end_turn", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "messageId": "testkit-1", "providerFinishReason": "completed", "rawFinishReason": "stop", "provider": "openai", "model": "mock-model" }, "time": "<time>" }
        [wire] turn.ended                  { "agentId": "main", "turnId": 0, "reason": "completed", "replyModel": { "provider": "openai", "model": "mock-model" }, "modelSteps": [ { "model": "mock-model", "provider": "openai", "isKfc": false, "step": 1, "role": "step" }, { "model": "mock-model", "provider": "openai", "isKfc": false, "step": 2, "role": "step" } ], "continuation": "none", "time": "<time>" }
        [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "turn.ended", "turnId": 0, "outcome": { "type": "done" }, "promptIds": [ "<msg-1>" ], "stopReason": "completed", "origin": { "kind": "user" }, "promptId": "<msg-1>", "continuation": "none" }, "committed": { "type": "turn.ended", "time": "<time>", "agentId": "main", "turnId": 0, "reason": "completed", "replyModel": { "provider": "openai", "model": "mock-model" }, "modelSteps": [ { "model": "mock-model", "provider": "openai", "isKfc": false, "step": 1, "role": "step" }, { "model": "mock-model", "provider": "openai", "isKfc": false, "step": 2, "role": "step" } ], "continuation": "none" } }
      `);
      expect(lastModelInput(model())).toMatchInlineSnapshot(`
        messages:
          <last>
          assistant: text "I will look it up."  calls call_lookup:Lookup { "query": "moon" }
          tool[call_lookup]: text "moon-result"
      `);
      await ctx.rpc.unregisterTool({ name: 'Lookup' });
      model().script(say('No lookup tool is available.'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Can you still use Lookup?' }] });

      expect(await ctx.untilTurnEnd()).toMatchInlineSnapshot(`
        [wire] prompt.completed             { "agentId": "main", "promptId": "<msg-1>", "finishedAt": "<time>", "reason": "completed", "time": "<time>" }
        [emit] prompt.completed             { "time": "<time>", "agentId": "main", "promptId": "<msg-1>", "finishedAt": "<time>", "reason": "completed" }
        [wire] tools.unregister_user_tool   { "agentId": "main", "name": "Lookup", "time": "<time>" }
        [emit] prompt.submitted             { "time": "<time>", "agentId": "main", "promptId": "<msg-2>", "userMessageId": "<msg-2>", "status": "running", "content": [ { "type": "text", "text": "Can you still use Lookup?" } ], "origin": { "kind": "user" }, "createdAt": "<time>" }
        [emit] core.loop.event              { "time": "<time>", "agentId": "main", "event": { "type": "prompt.submitted", "message": { "role": "user", "content": [ { "type": "text", "text": "Can you still use Lookup?" } ], "attributes": { "promptId": "<msg-2>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-2>" } } } }
        [emit] core.loop.event              { "time": "<time>", "agentId": "main", "event": { "type": "turn.started", "turnId": 1, "trigger": "normal", "message": { "role": "user", "content": [ { "type": "text", "text": "Can you still use Lookup?" } ], "attributes": { "promptId": "<msg-2>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-2>" } }, "origin": { "kind": "user" }, "promptId": "<msg-2>", "promptIds": [ "<msg-2>" ] } }
        [emit] core.loop.event              { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 1, "source": "normal", "promptId": "<msg-2>", "message": { "role": "user", "content": [ { "type": "text", "text": "Can you still use Lookup?" } ], "attributes": { "promptId": "<msg-2>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-2>" } } } }
        [emit] context.spliced              { "time": "<time>", "agentId": "main", "start": 5, "deleteCount": 0, "messages": [ { "role": "user", "content": [ { "type": "text", "text": "Can you still use Lookup?" } ], "id": "<msg-2>", "origin": { "kind": "user" } } ] }
        [wire] turn.prompt                  { "agentId": "main", "input": [ { "type": "text", "text": "Can you still use Lookup?" } ], "origin": { "kind": "user" }, "promptId": "<msg-2>", "turnId": 1, "trigger": "normal", "time": "<time>" }
        [wire] context.append_message       { "agentId": "main", "message": { "role": "user", "content": [ { "type": "text", "text": "Can you still use Lookup?" } ], "toolCalls": [], "id": "<msg-2>", "origin": { "kind": "user" } }, "time": "<time>" }
        [emit] core.loop.event              { "time": "<time>", "agentId": "main", "event": { "type": "step.started", "turnId": 1, "step": 1, "stepId": "<uuid-6>" } }
        [emit] prompt.started               { "time": "<time>", "agentId": "main", "promptId": "<msg-2>" }
        [wire] tool_select.tools_changed    { "agentId": "main", "added": [], "removed": [ { "name": "Lookup", "description": "Look up a short test value.", "parameters": { "type": "object", "properties": { "query": { "type": "string" } }, "required": [ "query" ], "additionalProperties": false }, "source": "user", "origin": "initial" } ], "time": "<time>" }
        [emit] core.loop.event              { "time": "<time>", "agentId": "main", "event": { "type": "prompt.reminded", "message": { "role": "user", "content": [ { "type": "text", "text": "<system-reminder>\\n<tools_removed>\\nLookup\\n</tools_removed>\\n\\nNo tools are currently available for dynamic loading in this session. Do not call select_tools or guess tool names; use the tools you already have. Only a later <tools_added> announcement can make new tools loadable.\\n</system-reminder>", "meta": { "kind": "tool_lifecycle", "added": [], "removed": [ "Lookup" ] } } ], "attributes": { "origin": { "kind": "injection", "variant": "loadable-tools", "disclosure": { "kind": "delta", "revision": 1, "added": [], "removed": [ { "name": "Lookup", "description": "Look up a short test value.", "parameters": { "type": "object", "properties": { "query": { "type": "string" } }, "required": [ "query" ], "additionalProperties": false }, "source": "user", "origin": "initial" } ] } } } } } }
        [emit] core.loop.event              { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 1, "step": 1, "source": "remind", "message": { "role": "user", "content": [ { "type": "text", "text": "<system-reminder>\\n<tools_removed>\\nLookup\\n</tools_removed>\\n\\nNo tools are currently available for dynamic loading in this session. Do not call select_tools or guess tool names; use the tools you already have. Only a later <tools_added> announcement can make new tools loadable.\\n</system-reminder>", "meta": { "kind": "tool_lifecycle", "added": [], "removed": [ "Lookup" ] } } ], "attributes": { "origin": { "kind": "injection", "variant": "loadable-tools", "disclosure": { "kind": "delta", "revision": 1, "added": [], "removed": [ { "name": "Lookup", "description": "Look up a short test value.", "parameters": { "type": "object", "properties": { "query": { "type": "string" } }, "required": [ "query" ], "additionalProperties": false }, "source": "user", "origin": "initial" } ] } } } } } }
        [emit] context.spliced              { "time": "<time>", "agentId": "main", "start": 6, "deleteCount": 0, "messages": [ { "role": "user", "content": [ { "type": "text", "text": "<system-reminder>\\n<tools_removed>\\nLookup\\n</tools_removed>\\n\\nNo tools are currently available for dynamic loading in this session. Do not call select_tools or guess tool names; use the tools you already have. Only a later <tools_added> announcement can make new tools loadable.\\n</system-reminder>", "meta": { "kind": "tool_lifecycle", "added": [], "removed": [ "Lookup" ] } } ], "origin": { "kind": "injection", "variant": "loadable-tools", "disclosure": { "kind": "delta", "revision": 1, "added": [], "removed": [ { "name": "Lookup", "description": "Look up a short test value.", "parameters": { "type": "object", "properties": { "query": { "type": "string" } }, "required": [ "query" ], "additionalProperties": false }, "source": "user", "origin": "initial" } ] } } } ] }
        [wire] context.append_message       { "agentId": "main", "message": { "role": "user", "content": [ { "type": "text", "text": "<system-reminder>\\n<tools_removed>\\nLookup\\n</tools_removed>\\n\\nNo tools are currently available for dynamic loading in this session. Do not call select_tools or guess tool names; use the tools you already have. Only a later <tools_added> announcement can make new tools loadable.\\n</system-reminder>", "meta": { "kind": "tool_lifecycle", "added": [], "removed": [ "Lookup" ] } } ], "toolCalls": [], "origin": { "kind": "injection", "variant": "loadable-tools", "disclosure": { "kind": "delta", "revision": 1, "added": [], "removed": [ { "name": "Lookup", "description": "Look up a short test value.", "parameters": { "type": "object", "properties": { "query": { "type": "string" } }, "required": [ "query" ], "additionalProperties": false }, "source": "user", "origin": "initial" } ] } } }, "time": "<time>" }
        [emit] core.loop.event              { "time": "<time>", "agentId": "main", "event": { "type": "tools.settled", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "ExitPlanMode", "FetchURL", "GetGoal", "Glob", "Grep", "Read", "ReadMediaFile", "select_tools", "SetGoalBudget", "Skill", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "Write" ] } }
        [emit] core.loop.event              { "time": "<time>", "agentId": "main", "event": { "type": "llm.started", "provider": "openai", "model": "mock-model", "thinkingEffort": "off", "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 7, "turnId": 1, "step": 1 } }
        [wire] context.append_loop_event    { "agentId": "main", "event": { "type": "step.begin", "uuid": "<uuid-6>", "turnId": "1", "step": 1 }, "time": "<time>" }
        [emit] core.loop.event              { "time": "<time>", "agentId": "main", "event": { "type": "llm.requested", "provider": "openai", "model": "mock-model", "thinkingEffort": "off", "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 7, "kind": "loop", "modelAlias": "mock-model", "turnStep": "1.1", "attempt": "1", "turnId": 1, "step": 1 } }
        [emit] core.loop.event              { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.response_header", "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "turnId": 1, "step": 1 } }
        [emit] core.loop.event              { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.message_id", "messageId": "testkit-2", "turnId": 1, "step": 1 } }
        [emit] core.loop.event              { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "text", "text": "No lookup tool is available." }, "block": 0, "turnId": 1, "step": 1 } }
        [emit] core.loop.event              { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.usage", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>", "raw": { "prompt_tokens": "<tokens>", "completion_tokens": "<tokens>", "total_tokens": "<tokens>", "cached_tokens": "<tokens>", "prompt_tokens_details": { "cached_tokens": "<tokens>" } } }, "turnId": 1, "step": 1 } }
        [emit] core.loop.event              { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.finish", "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "turnId": 1, "step": 1 } }
        [emit] core.loop.event              { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.timing", "turnId": 1, "step": 1 } }
        [emit] core.loop.event              { "time": "<time>", "agentId": "main", "event": { "type": "llm.ended", "turnId": 1, "step": 1, "outcome": { "type": "done", "message": { "role": "assistant", "content": [ { "type": "text", "text": "No lookup tool is available." } ], "toolCalls": [], "attributes": { "source": "llm", "model": { "provider": "openai", "model": "mock-model" }, "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "messageId": "testkit-2" } }, "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "messageId": "testkit-2", "timing": {} } } }
        [emit] core.loop.event              { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 1, "step": 1, "source": "llm", "message": { "role": "assistant", "content": [ { "type": "text", "text": "No lookup tool is available." } ], "toolCalls": [], "attributes": { "source": "llm", "model": { "provider": "openai", "model": "mock-model" }, "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "messageId": "testkit-2" } } } }
        [emit] context.spliced              { "time": "<time>", "agentId": "main", "start": 7, "deleteCount": 0, "messages": [ { "role": "assistant", "content": [ { "type": "text", "text": "No lookup tool is available." } ], "toolCalls": [], "providerMessageId": "testkit-2", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } } ] }
        [wire] context.append_loop_event    { "agentId": "main", "event": { "type": "content.part", "uuid": "<uuid-7>", "turnId": "1", "step": 1, "stepUuid": "<uuid-6>", "block": 0, "part": { "type": "text", "text": "No lookup tool is available." }, "startedAt": "<time>" }, "time": "<time>" }
        [wire] usage.record                 { "agentId": "main", "model": "mock-model", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "usageScope": "turn", "time": "<time>" }
        [emit] agent.status.updated         { "time": "<time>", "agentId": "main", "usage": { "byModel": { "mock-model": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } }, "total": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "currentTurn": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } } }
        [emit] core.loop.event              { "time": "<time>", "agentId": "main", "event": { "type": "step.ended", "turnId": 1, "step": 1, "outcome": { "type": "done" }, "timing": {}, "llmTiming": {} } }
        [wire] context.append_loop_event    { "agentId": "main", "event": { "type": "step.end", "uuid": "<uuid-6>", "turnId": "1", "step": 1, "finishReason": "end_turn", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "messageId": "testkit-2", "providerFinishReason": "completed", "rawFinishReason": "stop", "provider": "openai", "model": "mock-model" }, "time": "<time>" }
        [wire] turn.ended                   { "agentId": "main", "turnId": 1, "reason": "completed", "replyModel": { "provider": "openai", "model": "mock-model" }, "modelSteps": [ { "model": "mock-model", "provider": "openai", "isKfc": false, "step": 1, "role": "step" } ], "continuation": "none", "time": "<time>" }
        [emit] core.loop.event              { "time": "<time>", "agentId": "main", "event": { "type": "turn.ended", "turnId": 1, "outcome": { "type": "done" }, "promptIds": [ "<msg-2>" ], "stopReason": "completed", "origin": { "kind": "user" }, "promptId": "<msg-2>", "continuation": "none" }, "committed": { "type": "turn.ended", "time": "<time>", "agentId": "main", "turnId": 1, "reason": "completed", "replyModel": { "provider": "openai", "model": "mock-model" }, "modelSteps": [ { "model": "mock-model", "provider": "openai", "isKfc": false, "step": 1, "role": "step" } ], "continuation": "none" } }
      `);
      expect(lastModelInput(model())).toMatchInlineSnapshot(`
        messages:
          <last>
          assistant: text "The lookup result is moon-result."
          user: text "Can you still use Lookup?"
          user: text "<system-reminder>\\n<tools_removed>\\nLookup\\n</tools_removed>\\n\\nThe available tools changed during this session. The current model cannot load runtime tool additions with select_tools. Do not call select_tools. Use the tool definitions provided in this request. Removed tools may be unavailable or fail when called.\\n</system-reminder>"
      `);
    });

    it('persists oversized registered user tool results before adding them to context', async () => {
      await ctx.dispose();
      const homeDir = mkdtempSync(join(tmpdir(), 'tool-result-truncation-'));
      tempHomeDirs.push(homeDir);
      ctx = await openTestAgent({ model: model() }, homeDirServices(homeDir));
      await ctx.rpc.setPermission({ mode: 'auto' });
      await ctx.rpc.registerTool({
        name: 'Lookup',
        description: 'Look up a long test value.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string' },
          },
          required: ['query'],
          additionalProperties: false,
        },
      });

      const fullOutput =
        `${'x'.repeat(99)}\n`.repeat(500) +
        'middle elided from preview\n' +
        `${'x'.repeat(99)}\n`.repeat(10);
      model().script(reply(say('I will look it up.'), lookupCall));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Look up moon' }] });
      await ctx.untilToolCall({
        content: fullOutput,
        output: fullOutput,
      });
      model().script(say('The lookup output was saved.'));
      await ctx.untilTurnEnd();

      const toolMessage = ctx.compactHistory().find((message) => message.role === 'tool')?.text;
      expect(toolMessage).toContain('Tool output exceeded 50000 characters');
      expect(toolMessage).toContain('tool_name: Lookup');
      expect(toolMessage).toContain('tool_call_id: call_lookup');
      expect(toolMessage).not.toContain('middle elided from preview');

      const outputPath = renderedOutputPath(toolMessage);
      expect(outputPath).toContain(
        slashPathOf(join(homeDir, 'sessions/test-workspace/test-session/agents/main/tool-results/Lookup-call_lookup-')),
      );
      expect(readFileSync(outputPath, 'utf8')).toBe(fullOutput);
    });
  });
});

function renderedOutputPath(output: string | undefined): string {
  if (output === undefined) throw new Error('expected tool output');
  const match = /^output_path: (.+)$/m.exec(output);
  if (match === null) throw new Error('expected tool output to include output_path');
  return match[1]!;
}

function bashCall(): ReplyStep {
  return call('Bash', { command: 'printf hook-output', timeout: 60 }, { id: 'call_bash' });
}

function createFailingCommandRunner(stdout: string): IHostProcessService {
  function createProcess(): IHostProcess {
    return {
      _serviceBrand: undefined,
      stdin: { write: vi.fn(), end: vi.fn() } as unknown as Writable,
      stdout: Readable.from([stdout]),
      stderr: Readable.from(['']),
      pid: 42,
      exitCode: 2,
      wait: vi.fn().mockResolvedValue(2) as IHostProcess['wait'],
      kill: vi.fn().mockResolvedValue(undefined) as IHostProcess['kill'],
      dispose: vi.fn().mockResolvedValue(undefined) as IHostProcess['dispose'],
    };
  }
  return createFakeProcessRunner({
    spawn: vi.fn().mockImplementation(async () => createProcess()),
  });
}

function agentCall(): ReplyStep {
  return call('Agent', {
    prompt: 'Investigate deeply',
    description: 'Investigate deeply',
    subagent_type: 'coder',
  }, { id: 'call_agent' });
}

function agentSwarmCall(): ReplyStep {
  return call('AgentSwarm', {
    description: 'Review files',
    prompt_template: 'Review {{item}}',
    items: ['src/a.ts', 'src/b.ts'],
    subagent_type: 'explore',
  }, { id: 'call_swarm' });
}

function hookErrorMessageAssertCommand(expected: string): string {
  const script = [
    "let input = '';",
    "process.stdin.on('data', (chunk) => { input += chunk; });",
    "process.stdin.on('end', () => {",
    '  const payload = JSON.parse(input);',
    `  if (payload.error?.message === ${JSON.stringify(expected)}) process.exit(0);`,
    "  console.error(payload.error?.message ?? '<missing>');",
    '  process.exit(2);',
    '});',
  ].join('');
  return nodeShellCommand(script);
}

function hookPayloadAssertCommand(expected: {
  readonly event: 'PreToolUse' | 'PostToolUse' | 'PostToolUseFailure';
  readonly toolName: string;
  readonly toolCallId: string;
  readonly toolInputCommand: string;
  readonly toolOutput?: string;
  readonly errorMessageIncludes?: string;
}): string {
  const script = [
    "let input = '';",
    "process.stdin.on('data', (chunk) => { input += chunk; });",
    "process.stdin.on('end', () => {",
    '  const payload = JSON.parse(input);',
    `  if (payload.hook_event_name !== ${JSON.stringify(expected.event)}) throw new Error('bad event: ' + payload.hook_event_name);`,
    `  if (payload.tool_name !== ${JSON.stringify(expected.toolName)}) throw new Error('bad tool_name: ' + payload.tool_name);`,
    `  if (payload.tool_call_id !== ${JSON.stringify(expected.toolCallId)}) throw new Error('bad tool_call_id: ' + payload.tool_call_id);`,
    `  if (payload.tool_input?.command !== ${JSON.stringify(expected.toolInputCommand)}) throw new Error('bad command: ' + payload.tool_input?.command);`,
    expected.toolOutput === undefined
      ? ''
      : `  if (payload.tool_output !== ${JSON.stringify(expected.toolOutput)}) throw new Error('bad tool_output: ' + payload.tool_output);`,
    expected.toolOutput === undefined
      ? ''
      : "  if (payload.error !== undefined) throw new Error('unexpected error payload');",
    expected.errorMessageIncludes === undefined
      ? ''
      : `  if (typeof payload.error?.message !== 'string' || !payload.error.message.includes(${JSON.stringify(expected.errorMessageIncludes)})) throw new Error('bad error: ' + payload.error?.message);`,
    expected.errorMessageIncludes === undefined
      ? ''
      : "  if (payload.tool_output !== undefined) throw new Error('unexpected tool_output: ' + payload.tool_output);",
    '  process.exit(0);',
    '});',
    "process.on('uncaughtException', (error) => { console.error(error.message); process.exit(2); });",
  ].filter((line) => line.length > 0).join('');
  return nodeShellCommand(script);
}
