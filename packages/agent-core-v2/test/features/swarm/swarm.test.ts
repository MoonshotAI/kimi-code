import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { say } from '@moonshot-ai/testkit/model';
import type { LoopEmitted } from '@moonshot-ai/core/loop/index';
import { registerAppendLogStore } from '../../persistence/appendLog';
import { appendContext } from '../../agent/contextMemory/stubs';
import { CoreLoopEvent } from '#/agent/loop/coreLoopEvent';
import { IAgentScopeContext, makeAgentScopeContext } from '#/agent/scopeContext/scopeContext';

import { type IAgentScopeHandle } from '#/_base/di/scope';
import { LifecycleScope } from '#/app/scopes';
import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { Error2, ErrorCodes } from '#/errors';
import { type Model } from '#/features/providerCatalog/catalog/model/catalog';
import { stubLog } from '../../_base/log/stubs';
import { stubAgentContext } from '../../agent/agentContext/stubs';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { DEFAULT_SWARM_TIMEOUT_MS, SWARM_SECTION } from '#/features/swarm/configSection';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionSwarmService, type SessionSwarmRunResult, type SessionSwarmTask } from '#/features/swarm/session/sessionSwarm';import { IAgentStateService } from '#/agent/state/agentState';
import { AgentStateService } from '#/agent/state/agentStateService';
import { ISessionTokenCountingService } from '#/features/tokenCounting/session/sessionTokenCounting';
import { wrapSystemReminder } from '#/features/reminder/systemReminder';
import { IAgentSwarmService } from '#/features/swarm/agent/swarm';
import { AgentSwarmService } from '#/features/swarm/agent/swarmService';
import { swarmKey } from '#/features/swarm/swarmOps';
import { AgentSwarmToolInputSchema } from '#/features/swarm/tools/agent-swarm/agent-swarm';
import AGENT_SWARM_DESCRIPTION from '../../../src/features/swarm/tools/agent-swarm/agent-swarm.md?raw';
import { AgentSwarmTool } from '#/features/swarm/tools/agent-swarm/agentSwarmTool';
import '#/features/swarm/swarmFeature';
import { ISessionSubagentService } from '#/features/subagent/session/subagent';
import { SessionSubagentService } from '#/features/subagent/session/subagentService';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { IProjectInstanceManager } from '#/project/projectInstance/projectInstanceManager';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { IAgentToolApprovalService } from '#/agent/toolApproval/toolApproval';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import type { ToolAuthorizationDecision } from '#/agent/permissionPolicy/types';
import type { ToolCall } from '#human/message';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { AgentToolRegistryService } from '#/agent/toolRegistry/toolRegistryService';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IConfigService } from '#/app/config/config';
import { normalizeAgentProfile, type AgentProfile } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { ISessionAgentProfileCatalog } from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalog';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { AGENT_WIRE_RECORD_KEY, type WireRecord } from '#/wire/record';
import { IEventBus } from '#/app/event/eventBus';
import { EventBusService } from '#/app/event/eventBusService';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { AgentStatusUpdated } from '#/features/usage/agent/usageEvents';
import { IEventDispatcher } from '#/state/eventDispatcher';

import {
  prepareNativeTool,
  runNativeTool as executeTool,
  runNativeToolUnchecked,
  runPreparedNativeTool,
  type TestNativeToolContext,
} from '../../tools/fixtures/execute-tool';
import {
  registerTestAgentWire,
  registerTestEventDispatcher,
  restoreTestEventDispatcher,
  testWireScope,
} from '../../wire/stubs';
import { runWillBeginStepHooks, stubLoopWithHooks, type StubLoop } from '../../agent/loop/stubs';
import { stubToolExecutorEvents, type TestToolHookContext, type ToolExecutorEventStubs } from '../../agent/toolExecutor/stubs';
import { testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

const signal = new AbortController().signal;

async function runInjectionBoundary(loop: IAgentLoopService): Promise<void> {
  await runWillBeginStepHooks(loop as StubLoop, true);
}

function messageText(message: ContextMessage | undefined): string {
  return (
    message?.content.map((part) => (part.type === 'text' ? part.text : '')).join('') ?? ''
  );
}

function swarmReminder(
  content: string,
  disclosure?: { readonly kind: 'swarm_mode'; readonly state: 'active' },
): ContextMessage {
  return {
    role: 'user',
    content: [{ type: 'text', text: wrapSystemReminder(content) }],
    origin: { kind: 'injection', variant: 'swarm_mode', disclosure },
  };
}

function context<Input>(
  args: Input,
  toolCallId = 'call_swarm',
): TestNativeToolContext<Input> {
  return { turnId: 0, toolCallId, args, signal };
}

function toolCall(name: string, id: string): ToolCall {
  return { type: 'function', id, name, arguments: '{}' };
}

function hookContext(toolCalls: ToolCall[]): TestToolHookContext {
  return {
    turnId: 0,
    signal,
    toolCall: toolCalls[0]!,
    toolCalls,
    args: {},
    execution: { approvalRule: toolCalls[0]!.name },
  };
}

function mockSwarmHost({
  run = vi.fn().mockResolvedValue([]),
  getSwarmItem = vi.fn().mockResolvedValue(undefined),
}: {
  readonly run?: (...args: any[]) => any;
  readonly getSwarmItem?: (...args: any[]) => any;
} = {}) {
  return {
    swarmService: { _serviceBrand: undefined, getSwarmItem, run, cancel: vi.fn() },
    callerAgentId: 'main',
  };
}

function mockSwarmMode(isActive = true) {
  return { _serviceBrand: undefined, isActive, enter: vi.fn(), exit: vi.fn() };
}

function stubConfig(section?: {
  timeoutMs?: number;
  models?: Record<string, string>;
}): IConfigService {
  return {
    _serviceBrand: undefined,
    get: () => section,
  } as unknown as IConfigService;
}

const DEFAULT_CALLER_PROFILE: AgentProfile = normalizeAgentProfile({
  name: 'agent',
  description: 'test caller',
  systemPrompt: () => 'caller',
});

const DEFAULT_SWARM_TARGET_PROFILES: readonly AgentProfile[] = [
  normalizeAgentProfile({
    name: 'coder',
    description: 'test coder',
    systemPrompt: () => 'coder',
  }),
  normalizeAgentProfile({
    name: 'explore',
    description: 'test explorer',
    systemPrompt: () => 'explore',
  }),
];

function stubSwarmCatalog(
  defaultProfile: AgentProfile = DEFAULT_CALLER_PROFILE,
  targetProfiles: readonly AgentProfile[] = DEFAULT_SWARM_TARGET_PROFILES,
): ISessionAgentProfileCatalog {
  return {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    get: (name: string) =>
      [defaultProfile, ...targetProfiles].find((profile) => profile.name === name),
    getDefault: () => defaultProfile,
    list: () => [defaultProfile, ...targetProfiles],
    inspect: () => undefined,
  } as unknown as ISessionAgentProfileCatalog;
}

function stubCallerProfile(
  data?: {
    readonly profileName?: string;
    readonly subagents?: readonly string[];
    readonly modelAlias?: string;
    readonly thinkingLevel?: string;
  },
): IAgentLoopService {
  return {
    _serviceBrand: undefined,
    data: () => data ?? { profileName: undefined },
  } as unknown as IAgentLoopService;
}

const SWARM_MODEL_ALIASES: ReadonlySet<string> = new Set([
  'mock-model',
  'main-model',
  'provider/fast',
  'provider/smart',
]);

function realSubagents(
  catalog: ISessionAgentProfileCatalog,
  config: IConfigService,
  callerProfile: IAgentLoopService,
): ISessionSubagentService {
  const caller = {
    _serviceBrand: undefined,
    data: () => {
      const data = callerProfile.data();
      return {
        ...data,
        modelAlias: data.modelAlias ?? 'mock-model',
        thinkingLevel: data.thinkingLevel ?? 'off',
      };
    },
  } as unknown as IAgentLoopService;
  const callerHandle = {
    id: 'main',
    kind: LifecycleScope.Agent,
    accessor: {
      get: (serviceId: unknown) =>
        serviceId === IAgentLoopService ? caller : undefined,
    },
    dispose: () => {},
  } as unknown as IAgentScopeHandle;
  const agentLifecycle = {
    _serviceBrand: undefined,
    onDidCreate: Event.None,
    onDidCreateScope: Event.None,
    onWillClose: Event.None,
    onDidClose: Event.None,
    create: async (): Promise<never> => {
      throw new Error('AgentSwarmTool tests do not reach spawn');
    },
    fork: async (): Promise<never> => {
      throw new Error('AgentSwarmTool tests do not reach spawn');
    },
    get: (agentId: string) =>
      agentId === callerHandle.id ? stubAgentContext(callerHandle.id, 1) : undefined,
    handleOf: (agentId: string) => (agentId === callerHandle.id ? callerHandle : undefined),
    list: () => [stubAgentContext(callerHandle.id, 1)],
    remove: async () => {},
  } as unknown as IAgentLifecycleService;
  const modelCatalog = {
    _serviceBrand: undefined,
    aliases: () => [...SWARM_MODEL_ALIASES],
    get: (alias: string) => {
      if (!SWARM_MODEL_ALIASES.has(alias)) {
        throw new Error2(
          ErrorCodes.CONFIG_INVALID,
          `Model "${alias}" is not configured in config.toml.`,
          { details: { model: alias } },
        );
      }
      return { id: alias } as Model;
    },
  } as unknown as IProviderCatalogService;
  const sessionContext = { _serviceBrand: undefined, cwd: '/repo' } as unknown as ISessionContext;
  return new SessionSubagentService(
    agentLifecycle,
    catalog,
    config,
    modelCatalog,
    sessionContext,
    stubLog(),
  );
}

describe('AgentSwarmService', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let loop: StubLoop;
  let executorEvents: ToolExecutorEventStubs;
  let permissionGateRan: boolean;
  let formatDenyMessage: Mock<(message: string) => string>;
  let telemetryTrack2: Mock<(event: string, properties?: unknown) => void>;

  beforeEach(() => {
    disposables = new DisposableStore();
    ix = disposables.add(new TestInstantiationService());
    ix.set(IEventBus, new SyncDescriptor(EventBusService));
    ix.stub(ILogService, stubLog());
    ix.stub(ISessionTokenCountingService, {
      estimateText: () => 0,
      estimateMessage: () => 0,
      estimateMessages: () => 0,
      recordTruncation: () => {},
    } as unknown as ISessionTokenCountingService);
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    registerAppendLogStore(ix);
    loop = stubLoopWithHooks();
    ix.stub(IAgentLoopService, loop);
    ix.set(IAgentStateService, new AgentStateService());
    ix.set(IAgentToolRegistryService, new SyncDescriptor(AgentToolRegistryService));
    ix.stub(ISessionSwarmService, {
      getSwarmItem: async () => undefined,
      run: async () => [],
      cancel: () => {},
    });
    executorEvents = stubToolExecutorEvents();
    permissionGateRan = false;
    disposables.add(executorEvents.executor.registerPermitting(() => {
      permissionGateRan = true;
    }));
    ix.stub(IAgentToolExecutorService, executorEvents.executor);
    formatDenyMessage = vi.fn((message: string) => message);
    ix.stub(IAgentToolApprovalService, { formatDenyMessage });
    telemetryTrack2 = vi.fn();
    ix.stub(ITelemetryService, { track2: telemetryTrack2 });
    registerTestAgentWire(ix, testWireScope('wire', 'swarm-test'), {
      log: ix.get(IAppendLogStore),
      eventBus: ix.get(IEventBus),
    });
    registerTestEventDispatcher(ix);
    ix.set(IAgentSwarmService, new SyncDescriptor(AgentSwarmService));
  });
  afterEach(() => disposables.dispose());

  async function fire(
    ctx: TestToolHookContext,
  ): Promise<ToolAuthorizationDecision | undefined> {
    for (const hook of loop.batchStartingHooks) {
      const decision = await hook({
        turnId: ctx.turnId,
        step: 0,
        toolCalls: ctx.toolCalls,
      }, ctx.signal);
      if (decision?.blocked !== undefined) {
        return {
          kind: 'deny',
          result: {
            output: decision.blocked.message ?? decision.blocked.reason,
            isError: true,
          },
        };
      }
    }
    return executorEvents.fireBeforeExecute(ctx);
  }

  it('enter / exit toggle isActive and emit agent.status.updated via wire', () => {
    const swarm = ix.get(IAgentSwarmService);
    const events: { readonly type: string; readonly swarmMode?: boolean }[] = [];
    disposables.add(
      ix.get(IEventBus).subscribe((e) => {
        if (e.type === 'agent.status.updated') {
          events.push({ type: e.type, swarmMode: (e as AgentStatusUpdated).swarmMode });
        }
      }),
    );

    expect(swarm.isActive).toBe(false);
    swarm.enter('manual');
    expect(swarm.isActive).toBe(true);
    swarm.exit();
    expect(swarm.isActive).toBe(false);

    expect(events).toEqual([
      { type: 'agent.status.updated', swarmMode: true },
      { type: 'agent.status.updated', swarmMode: false },
    ]);
  });

  it('tracks swarm_mode_entered / swarm_mode_exited on transitions only', () => {
    const swarm = ix.get(IAgentSwarmService);

    swarm.enter('manual');
    swarm.enter('manual');
    swarm.exit();
    swarm.exit();

    expect(telemetryTrack2.mock.calls).toEqual([
      ['swarm_mode_entered', { trigger: 'manual' }],
      ['swarm_mode_exited', { trigger: 'manual' }],
    ]);
  });

  it('auto-exits task-triggered swarm mode only when an activated core turn ends', () => {
    const swarm = ix.get(IAgentSwarmService);
    const bus = ix.get(IEventBus);
    const agent = ix.get(IAgentScopeContext).agentContext;
    const emit = (event: LoopEmitted) =>
      bus.publish(new CoreLoopEvent({ agentId: agent.agentId, event }), agent);

    swarm.enter('task');
    emit({ type: 'turn.started', promptIds: [], turnId: 0, trigger: 'normal' });
    emit({
      type: 'turn.ended', promptIds: [],
      turnId: 0,
      outcome: { type: 'blocked', at: 'turn.starting', cause: { by: 'prompt', reason: 'blocked' } },
    });
    emit({ type: 'prompt.canceled', promptId: 'p1', canceled: true, startingTurnId: 1 });
    emit({ type: 'turn.ended', promptIds: [], turnId: 1, outcome: { type: 'aborted' } });
    expect(swarm.isActive).toBe(true);

    emit({ type: 'turn.started', promptIds: [], turnId: 2, trigger: 'normal' });
    emit({ type: 'step.started', turnId: 2, step: 1, stepId: 's2' });
    emit({ type: 'turn.ended', promptIds: [], turnId: 2, outcome: { type: 'done' } });
    expect(swarm.isActive).toBe(false);

    swarm.enter('manual');
    emit({ type: 'step.started', turnId: 3, step: 1, stepId: 's3' });
    emit({ type: 'turn.ended', promptIds: [], turnId: 3, outcome: { type: 'done' } });
    expect(swarm.isActive).toBe(true);
  });

  it('refuses the tool trigger so only the user can turn swarm mode on', async () => {
    const swarm = ix.get(IAgentSwarmService);
    const context = ix.get(IAgentLoopService);

    expect(() => {
      swarm.enter('tool');
    }).toThrow('Only the user can turn on swarm mode.');
    await runInjectionBoundary(ix.get(IAgentLoopService));

    const records: WireRecord[] = [];
    for await (const record of ix.get(IAppendLogStore).read<WireRecord>(
      testWireScope('wire', 'swarm-test'),
      AGENT_WIRE_RECORD_KEY,
    )) {
      records.push(record);
    }
    expect(records).toEqual([]);
    expect(swarm.isActive).toBe(false);
    expect(telemetryTrack2).not.toHaveBeenCalled();
    expect(context.history()).toHaveLength(0);
  });

  it('ignores tool-triggered entries that older versions recorded, on replay', async () => {
    const swarm = ix.get(IAgentSwarmService);
    const context = ix.get(IAgentLoopService);
    await restoreTestEventDispatcher(
      ix.get(IEventDispatcher),
      ix.get(IAppendLogStore),
      testWireScope('wire', 'swarm-test'),
      [{ type: 'swarm_mode.enter', trigger: 'tool' }],
    );

    await runInjectionBoundary(ix.get(IAgentLoopService));

    expect(swarm.isActive).toBe(false);
    expect(context.history()).toHaveLength(0);

    swarm.enter('manual');

    expect(ix.get(IAgentStateService).get(swarmKey)).toBe('manual');
  });

  it('replays sessions that recorded a legacy enter reminder as plain history', async () => {
    const swarm = ix.get(IAgentSwarmService);
    const context = ix.get(IAgentLoopService);
    const legacyReminder = swarmReminder('Legacy swarm enter reminder.');
    await restoreTestEventDispatcher(
      ix.get(IEventDispatcher),
      ix.get(IAppendLogStore),
      testWireScope('wire', 'swarm-test'),
      [
        { type: 'swarm_mode.enter', trigger: 'manual' },
        { type: 'context.append_message', message: legacyReminder },
        { type: 'swarm_mode.exit' },
      ],
    );
    appendContext(context, legacyReminder);

    await runInjectionBoundary(ix.get(IAgentLoopService));

    expect(swarm.isActive).toBe(false);
    expect(context.history()).toHaveLength(1);
    expect(messageText(context.history()[0])).toBe(wrapSystemReminder('Legacy swarm enter reminder.'));
  });

  it('dispatch persists enter/exit records and replay rebuilds the trigger (silent)', async () => {
    const swarm = ix.get(IAgentSwarmService);
    swarm.enter('manual');

    const log = ix.get(IAppendLogStore);
    const records: WireRecord[] = [];
    for await (const record of log.read<WireRecord>(
      testWireScope('wire', 'swarm-test'),
      AGENT_WIRE_RECORD_KEY,
    )) {
      records.push(record);
    }
    expect(records).toEqual([
      {
        type: 'swarm_mode.enter',
        agentId: 'test-agent',
        trigger: 'manual',
        time: expect.any(Number),
      },
    ]);

    const ix2 = disposables.add(new TestInstantiationService());
    ix2.stub(IFileSystemStorageService, new InMemoryStorageService());
    registerAppendLogStore(ix2);
    registerTestAgentWire(ix2, testWireScope('wire', 'swarm-replay'), {
      log: ix2.get(IAppendLogStore),
    });
    const fresh = registerTestEventDispatcher(ix2);
    const freshState = ix2.get(IAgentStateService);
    freshState.contributeState(swarmKey);
    await restoreTestEventDispatcher(
      fresh,
      ix2.get(IAppendLogStore),
      testWireScope('wire', 'swarm-replay'),
      records,
    );
    expect(freshState.get(swarmKey)).toBe('manual');
  });

  it('blocks a batch with multiple AgentSwarm calls before any other adjudication', async () => {
    ix.get(IAgentSwarmService).enter('manual');
    const decision = await fire(
      hookContext([toolCall('AgentSwarm', 'call_swarm_1'), toolCall('AgentSwarm', 'call_swarm_2')]),
    );

    expect(decision).toEqual({
      kind: 'deny',
      result: {
        output: expect.stringContaining('one swarm at a time'),
        isError: true,
      },
    });
    expect(permissionGateRan).toBe(false);
    expect(formatDenyMessage).toHaveBeenCalledTimes(1);
  });

  it('blocks an AgentSwarm call mixed with other tools in one batch', async () => {
    ix.get(IAgentSwarmService).enter('manual');
    const decision = await fire(
      hookContext([toolCall('AgentSwarm', 'call_swarm'), toolCall('Bash', 'call_bash')]),
    );

    expect(decision).toEqual({
      kind: 'deny',
      result: {
        output: expect.stringContaining('must be the only tool call'),
        isError: true,
      },
    });
    expect(permissionGateRan).toBe(false);
    expect(formatDenyMessage).toHaveBeenCalledTimes(1);
  });

  it('lets the other tools in a mixed batch run while swarm mode is off', async () => {
    ix.get(IAgentSwarmService);
    const decision = await fire(
      hookContext([toolCall('AgentSwarm', 'call_swarm'), toolCall('Bash', 'call_bash')]),
    );

    expect(decision).toBeUndefined();
    expect(permissionGateRan).toBe(true);
    expect(formatDenyMessage).not.toHaveBeenCalled();
  });

  it('abstains on a single AgentSwarm call', async () => {
    ix.get(IAgentSwarmService).enter('manual');
    const decision = await fire(hookContext([toolCall('AgentSwarm', 'call_swarm')]));

    expect(decision).toBeUndefined();
    expect(permissionGateRan).toBe(true);
    expect(formatDenyMessage).not.toHaveBeenCalled();
  });

  it('abstains on tool batches without AgentSwarm', async () => {
    ix.get(IAgentSwarmService);
    const decision = await fire(
      hookContext([toolCall('Bash', 'call_bash'), toolCall('Read', 'call_read')]),
    );

    expect(decision).toBeUndefined();
    expect(permissionGateRan).toBe(true);
    expect(formatDenyMessage).not.toHaveBeenCalled();
  });
});

describe('AgentSwarmTool', () => {
  it('applies one subagent_type across templated subagents', async () => {
    const host = mockSwarmHost({
      run: vi.fn().mockResolvedValue([
        {
          task: {
            kind: 'spawn',
            data: {
              kind: 'spawn',
              index: 1,
              item: 'src/a.ts',
              prompt: 'Review src/a.ts',
            },
            profileName: 'explore',
            parentToolCallId: 'call_swarm',
            prompt: 'Review src/a.ts',
            description: 'Review files #1 (explore)',
            runInBackground: false,
          },
          agentId: 'agent-explore-1',
          status: 'completed',
          result: 'explore result a',
        },
        {
          task: {
            kind: 'spawn',
            data: {
              kind: 'spawn',
              index: 2,
              item: 'src/b.ts',
              prompt: 'Review src/b.ts',
            },
            profileName: 'explore',
            parentToolCallId: 'call_swarm',
            prompt: 'Review src/b.ts',
            description: 'Review files #2 (explore)',
            runInBackground: false,
          },
          agentId: 'agent-explore-2',
          status: 'completed',
          result: 'explore result b',
        },
      ]),
    });
    const swarmMode = mockSwarmMode();
    const tool = new AgentSwarmTool(host.swarmService, makeAgentScopeContext({ agentId: host.callerAgentId, agentScope: '' }), swarmMode, stubConfig({ models: { 'provider/fast': 'fast and cheap' } }), realSubagents(stubSwarmCatalog(), stubConfig({ models: { 'provider/fast': 'fast and cheap' } }), stubCallerProfile()));
    const input = {
      description: 'Review files',
      prompt_template: 'Review {{item}}',
      items: ['src/a.ts', 'src/b.ts'],
      subagent_type: 'explore',
    };

    expect(AgentSwarmToolInputSchema.safeParse(input).success).toBe(true);
    expect(
      AgentSwarmToolInputSchema.safeParse({
        ...input,
        items: Array.from({ length: 128 }, (_, index) => `src/${String(index + 1)}.ts`),
      }).success,
    ).toBe(true);
    expect(
      AgentSwarmToolInputSchema.safeParse({
        ...input,
        items: Array.from({ length: 129 }, (_, index) => `src/${String(index + 1)}.ts`),
      }).success,
    ).toBe(false);
    expect(tool.parameters).toMatchObject({
      type: 'object',
      properties: {
        subagent_type: { type: 'string' },
      },
    });
    expect(
      (
        tool.parameters['properties'] as Record<
          string,
          { readonly description?: string }
        >
      )['subagent_type']?.description,
    ).toBe(
      'Subagent type used for every new subagent spawned from items; defaults to coder when omitted. Resumed subagents always keep their original type, so passing subagent_type together with resume_agent_ids is allowed — it only affects the item-based spawns.',
    );
    expect(Object.keys(tool.parameters['properties'] as Record<string, unknown>).at(-1)).toBe(
      'model',
    );

    const result = await executeTool(tool, context(input));

    expect(swarmMode.enter).not.toHaveBeenCalled();
    expect(host.swarmService.run).toHaveBeenCalledTimes(1);
    expect(host.swarmService.run).toHaveBeenCalledWith(expect.objectContaining({ tasks: [
      {
        kind: 'spawn',
        data: {
          kind: 'spawn',
          index: 1,
          item: 'src/a.ts',
          prompt: 'Review src/a.ts',
        },
        profileName: 'explore',
        parentToolCallId: 'call_swarm',
        prompt: 'Review src/a.ts',
        description: 'Review files #1 (explore)',
        swarmIndex: 1,
        swarmItem: 'src/a.ts',
        runInBackground: false,
        signal: expect.any(AbortSignal),
        timeout: DEFAULT_SWARM_TIMEOUT_MS,
        plan: { profileName: 'explore', model: 'provider/fast', modelSource: 'secondary_pool', thinking: 'off' },
      },
      {
        kind: 'spawn',
        data: {
          kind: 'spawn',
          index: 2,
          item: 'src/b.ts',
          prompt: 'Review src/b.ts',
        },
        profileName: 'explore',
        parentToolCallId: 'call_swarm',
        prompt: 'Review src/b.ts',
        description: 'Review files #2 (explore)',
        swarmIndex: 2,
        swarmItem: 'src/b.ts',
        runInBackground: false,
        signal: expect.any(AbortSignal),
        timeout: DEFAULT_SWARM_TIMEOUT_MS,
        plan: { profileName: 'explore', model: 'provider/fast', modelSource: 'secondary_pool', thinking: 'off' },
      },
    ] }));
    expect(result.output).toBe(
      [
        '<agent_swarm_result>',
        '<summary>completed: 2</summary>',
        '<subagent agent_id="agent-explore-1" item="src/a.ts" outcome="completed">explore result a</subagent>',
        '<subagent agent_id="agent-explore-2" item="src/b.ts" outcome="completed">explore result b</subagent>',
        '</agent_swarm_result>',
      ].join('\n'),
    );
    expect(result.isError).toBeUndefined();
  });

  it('does not expose permission rule argument matching', async () => {
    const host = mockSwarmHost();
    const tool = new AgentSwarmTool(host.swarmService, makeAgentScopeContext({ agentId: host.callerAgentId, agentScope: '' }), mockSwarmMode(), stubConfig(), realSubagents(stubSwarmCatalog(), stubConfig(), stubCallerProfile()));
    const preparation = await prepareNativeTool(tool, {
      description: 'Review files',
      prompt_template: 'Review {{item}}',
      items: ['src/a.ts', 'src/b.ts'],
    });

    expect(preparation?.type).toBe('execute');
    expect(preparation?.prepared.approvalRule).toBe('AgentSwarm');
    expect(preparation?.prepared.matchesRule).toBeUndefined();
  });

  it('rejects the call without starting subagents while swarm mode is off', async () => {
    const host = mockSwarmHost();
    const swarmMode = mockSwarmMode(false);
    const tool = new AgentSwarmTool(host.swarmService, makeAgentScopeContext({ agentId: host.callerAgentId, agentScope: '' }), swarmMode, stubConfig(), realSubagents(stubSwarmCatalog(), stubConfig(), stubCallerProfile()));

    expect(tool.description).toBe(AGENT_SWARM_DESCRIPTION);

    const result = await executeTool(
      tool,
      context({
        description: 'Review files',
        prompt_template: 'Review {{item}}',
        items: ['src/a.ts', 'src/b.ts'],
      }),
    );

    expect(result).toMatchObject({
      isError: true,
      output: expect.stringContaining('Swarm mode is off, so AgentSwarm did not run'),
    });
    expect(result.output).toContain(
      'If the user asked for a swarm, tell them swarm mode is off and that they can turn it on with /swarm, or run /swarm <task>',
    );
    expect(result.output).toContain(
      'Otherwise, continue without AgentSwarm and do not mention swarm mode.',
    );
    expect(swarmMode.enter).not.toHaveBeenCalled();
    expect(host.swarmService.run).not.toHaveBeenCalled();
  });

  it('rejects the call when swarm mode turns off before it executes', async () => {
    const host = mockSwarmHost();
    const swarmMode = mockSwarmMode();
    const tool = new AgentSwarmTool(host.swarmService, makeAgentScopeContext({ agentId: host.callerAgentId, agentScope: '' }), swarmMode, stubConfig(), realSubagents(stubSwarmCatalog(), stubConfig(), stubCallerProfile()));
    const args = {
      description: 'Review files',
      prompt_template: 'Review {{item}}',
      items: ['src/a.ts', 'src/b.ts'],
    };
    const preparation = await prepareNativeTool(tool, args);
    if (preparation === undefined || preparation.type !== 'execute') throw new Error('expected a runnable preparation');

    swarmMode.isActive = false;
    const result = await runPreparedNativeTool(tool, preparation, context(args));

    expect(result.isError).toBe(true);
    expect(result.output).toContain('Swarm mode is off, so AgentSwarm did not run');
    expect(host.swarmService.run).not.toHaveBeenCalled();
  });

  it('description documents the {{item}} placeholder', () => {
    const host = mockSwarmHost();
    const tool = new AgentSwarmTool(host.swarmService, makeAgentScopeContext({ agentId: host.callerAgentId, agentScope: '' }), mockSwarmMode(), stubConfig(), realSubagents(stubSwarmCatalog(), stubConfig(), stubCallerProfile()));
    expect(tool.description).toContain('{{item}}');
  });

  it('keeps the static description across swarm mode changes', () => {
    const host = mockSwarmHost();
    const swarmMode = mockSwarmMode(false);
    const tool = new AgentSwarmTool(host.swarmService, makeAgentScopeContext({ agentId: host.callerAgentId, agentScope: '' }), swarmMode, stubConfig(), realSubagents(stubSwarmCatalog(), stubConfig(), stubCallerProfile()));
    const initial = tool.description;
    expect(initial).toBe(AGENT_SWARM_DESCRIPTION);

    swarmMode.isActive = true;
    expect(tool.description).toBe(initial);

    swarmMode.isActive = false;
    expect(tool.description).toBe(initial);
  });

  it('uses the persisted caller allowlist instead of the current catalog profile', async () => {
    const host = mockSwarmHost();
    const caller: AgentProfile = normalizeAgentProfile({
      name: 'orchestrator',
      description: 'Orchestrator',
      subagents: ['coder'],
      systemPrompt: () => 'orchestrator',
    });
    const tool = new AgentSwarmTool(
      host.swarmService,
      makeAgentScopeContext({ agentId: host.callerAgentId, agentScope: '' }),
      mockSwarmMode(),
      stubConfig(),
      realSubagents(
        stubSwarmCatalog(caller),
        stubConfig(),
        stubCallerProfile({ profileName: 'deleted-profile', subagents: ['explore'] }),
      ),
    );

    const result = await executeTool(
      tool,
      context({
        description: 'Review files',
        prompt_template: 'Review {{item}}',
        items: ['src/a.ts', 'src/b.ts'],
        subagent_type: 'coder',
      }),
    );

    expect(result.isError).toBe(true);
    expect(result.output).toContain('Subagent type "coder" is not allowed for this agent');
    expect(host.swarmService.run).not.toHaveBeenCalled();
  });

  it('rejects more than 128 items at schema validation and at the execution guard', async () => {
    const host = mockSwarmHost();
    const tool = new AgentSwarmTool(host.swarmService, makeAgentScopeContext({ agentId: host.callerAgentId, agentScope: '' }), mockSwarmMode(), stubConfig(), realSubagents(stubSwarmCatalog(), stubConfig(), stubCallerProfile()));
    const input = {
      description: 'Review files',
      prompt_template: 'Review {{item}}',
      items: Array.from({ length: 129 }, (_, index) => `src/${String(index + 1)}.ts`),
    };

    const rejected = await executeTool(tool, context(input));
    expect(rejected.isError).toBe(true);
    expect(rejected.output).toContain('must NOT have more than 128 items');

    const result = await runNativeToolUnchecked(tool, context(input));
    expect(result.output).toBe('AgentSwarm supports at most 128 subagents.');
    expect(result.isError).toBe(true);
    expect(host.swarmService.run).not.toHaveBeenCalled();
  });

  it('rejects invalid launch shapes at execution time', async () => {
    const cases = [
      {
        input: {
          description: 'Review one file',
          prompt_template: 'Review {{item}}',
          items: ['src/only.ts'],
        },
        output: 'AgentSwarm requires at least 2 items unless resume_agent_ids is provided.',
      },
      {
        input: {
          description: 'Review files',
          items: ['src/a.ts', 'src/b.ts'],
        },
        output: 'prompt_template is required when items are provided.',
      },
      {
        input: {
          description: 'Review files',
          prompt_template: 'Review files',
          items: ['src/a.ts', 'src/b.ts'],
        },
        output: 'prompt_template must include the {{item}} placeholder.',
      },
      {
        input: {
          description: 'Review files',
          prompt_template: 'Review {{item}}',
          items: ['same', 'same'],
        },
        output:
          'Duplicate subagent prompts from items 1 and 2. AgentSwarm requires distinct subagents.',
      },
    ];

    for (const testCase of cases) {
      const host = mockSwarmHost();
      const tool = new AgentSwarmTool(host.swarmService, makeAgentScopeContext({ agentId: host.callerAgentId, agentScope: '' }), mockSwarmMode(), stubConfig(), realSubagents(stubSwarmCatalog(), stubConfig(), stubCallerProfile()));

      const result = await runNativeToolUnchecked(tool, context(testCase.input));

      expect(result.output).toBe(testCase.output);
      expect(result.isError).toBe(true);
      expect(host.swarmService.run).not.toHaveBeenCalled();
    }
  });

  it('resumes mapped agents before spawning item subagents', async () => {
    const run = vi.fn(
      async <T>({
        tasks,
      }: {
        tasks: readonly SessionSwarmTask<T>[];
      }): Promise<Array<SessionSwarmRunResult<T>>> => {
        return tasks.map((task, index) => ({
          task,
          agentId: task.kind === 'resume' ? task.resumeAgentId : `agent-new-${String(index + 1)}`,
          status: 'completed' as const,
          result: `result ${String(index + 1)}`,
        }));
      },
    );
    const persistedItems: Record<string, string> = {
      'agent-old-1': 'src/old-a.ts',
      'agent-old-2': 'src/old-b.ts',
    };
    const getSwarmItem = vi.fn(
      async ({ agentId }: { readonly agentId: string }) => persistedItems[agentId],
    );
    const host = mockSwarmHost({ run, getSwarmItem });
    const tool = new AgentSwarmTool(host.swarmService, makeAgentScopeContext({ agentId: host.callerAgentId, agentScope: '' }), mockSwarmMode(), stubConfig(), realSubagents(stubSwarmCatalog(), stubConfig(), stubCallerProfile()));
    const input = {
      description: 'Finish review',
      subagent_type: 'explore',
      prompt_template: 'Review {{item}}',
      items: ['src/new.ts'],
      resume_agent_ids: {
        'agent-old-1': 'Continue previous review A',
        'agent-old-2': 'Continue previous review B',
      },
    };

    expect(AgentSwarmToolInputSchema.safeParse(input).success).toBe(true);
    expect(
      AgentSwarmToolInputSchema.safeParse({
        description: 'Resume one agent',
        resume_agent_ids: { 'agent-old-1': 'Continue previous review A' },
      }).success,
    ).toBe(true);

    const result = await executeTool(tool, context(input));

    expect(getSwarmItem).toHaveBeenCalledWith({
      callerAgentId: 'main',
      agentId: 'agent-old-1',
    });
    expect(getSwarmItem).toHaveBeenCalledWith({
      callerAgentId: 'main',
      agentId: 'agent-old-2',
    });
    expect(host.swarmService.run).toHaveBeenCalledWith(expect.objectContaining({ tasks: [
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
        timeout: DEFAULT_SWARM_TIMEOUT_MS,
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
        timeout: DEFAULT_SWARM_TIMEOUT_MS,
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
        timeout: DEFAULT_SWARM_TIMEOUT_MS,
        plan: { profileName: 'explore', model: 'mock-model', modelSource: 'inherited', thinking: 'off' },
      },
    ] }));
    expect(result.output).toBe(
      [
        '<agent_swarm_result>',
        '<summary>completed: 3</summary>',
        '<subagent mode="resume" agent_id="agent-old-1" item="src/old-a.ts" outcome="completed">result 1</subagent>',
        '<subagent mode="resume" agent_id="agent-old-2" item="src/old-b.ts" outcome="completed">result 2</subagent>',
        '<subagent agent_id="agent-new-3" item="src/new.ts" outcome="completed">result 3</subagent>',
        '</agent_swarm_result>',
      ].join('\n'),
    );
    expect(result.isError).toBeUndefined();
  });

  it('allows a single resumed subagent without item subagents', async () => {
    const run = vi.fn(
      async <T>({
        tasks,
      }: {
        tasks: readonly SessionSwarmTask<T>[];
      }): Promise<Array<SessionSwarmRunResult<T>>> => {
        return tasks.map((task, index) => ({
          task,
          agentId: task.kind === 'resume' ? task.resumeAgentId : `agent-new-${String(index + 1)}`,
          status: 'completed' as const,
          result: 'resumed result',
        }));
      },
    );
    const getSwarmItem = vi.fn(async () => 'src/old-a.ts');
    const host = mockSwarmHost({ run, getSwarmItem });
    const tool = new AgentSwarmTool(host.swarmService, makeAgentScopeContext({ agentId: host.callerAgentId, agentScope: '' }), mockSwarmMode(), stubConfig(), realSubagents(stubSwarmCatalog(), stubConfig(), stubCallerProfile()));
    const input = {
      description: 'Resume review',
      resume_agent_ids: {
        'agent-old-1': 'Continue previous review A',
      },
    };

    const result = await executeTool(tool, context(input));

    expect(getSwarmItem).toHaveBeenCalledWith({
      callerAgentId: 'main',
      agentId: 'agent-old-1',
    });
    expect(host.swarmService.run).toHaveBeenCalledWith(expect.objectContaining({ tasks: [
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
        description: 'Resume review #1 (resume)',
        swarmIndex: 1,
        swarmItem: 'src/old-a.ts',
        runInBackground: false,
        resumeAgentId: 'agent-old-1',
        signal: expect.any(AbortSignal),
        timeout: DEFAULT_SWARM_TIMEOUT_MS,
      },
    ] }));
    expect(result.output).toBe(
      [
        '<agent_swarm_result>',
        '<summary>completed: 1</summary>',
        '<subagent mode="resume" agent_id="agent-old-1" item="src/old-a.ts" outcome="completed">resumed result</subagent>',
        '</agent_swarm_result>',
      ].join('\n'),
    );
  });

  it('reports failed subagents inside the XML result without failing the tool', async () => {
    const host = mockSwarmHost({
      run: vi.fn().mockImplementation(async ({ tasks }) => [
        {
          task: tasks[0],
          agentId: 'agent-coder-1',
          status: 'completed',
          result: 'imports are stable',
        },
        {
          task: tasks[1],
          agentId: 'agent-coder-2',
          status: 'failed',
          error: 'Agent timed out after 30s.',
        },
      ]),
    });
    const tool = new AgentSwarmTool(host.swarmService, makeAgentScopeContext({ agentId: host.callerAgentId, agentScope: '' }), mockSwarmMode(), stubConfig(), realSubagents(stubSwarmCatalog(), stubConfig(), stubCallerProfile()));

    const result = await executeTool(
      tool,
      context({
        description: 'Review files',
        prompt_template: 'Review {{item}}',
        items: ['src/a.ts', 'src/b.ts'],
      }),
    );

    expect(result.output).toBe(
      [
        '<agent_swarm_result>',
        '<summary>completed: 1, failed: 1</summary>',
        '<resume_hint>Call AgentSwarm with resume_agent_ids using the agent_id values in this result to continue unfinished work.</resume_hint>',
        '<subagent agent_id="agent-coder-1" item="src/a.ts" outcome="completed">imports are stable</subagent>',
        '<subagent agent_id="agent-coder-2" item="src/b.ts" outcome="failed">Agent timed out after 30s.</subagent>',
        '</agent_swarm_result>',
      ].join('\n'),
    );
    expect(result.isError).toBeUndefined();
  });

  it('passes the configured swarm timeout to swarm tasks', async () => {
    const host = mockSwarmHost();
    const tool = new AgentSwarmTool(host.swarmService, makeAgentScopeContext({ agentId: host.callerAgentId, agentScope: '' }), mockSwarmMode(), stubConfig({ timeoutMs: 5_000 }), realSubagents(stubSwarmCatalog(), stubConfig({ timeoutMs: 5_000 }), stubCallerProfile()));

    await executeTool(
      tool,
      context({
        description: 'Review files',
        prompt_template: 'Review {{item}}',
        items: ['src/a.ts', 'src/b.ts'],
      }),
    );

    expect(host.swarmService.run).toHaveBeenCalledWith(
      expect.objectContaining({
        tasks: [
          expect.objectContaining({ timeout: 5_000 }),
          expect.objectContaining({ timeout: 5_000 }),
        ],
      }),
    );
  });

  it('ignores [subagent] timeout_ms and reads only the [swarm] section', async () => {
    const host = mockSwarmHost();
    const sectionAwareConfig = {
      _serviceBrand: undefined,
      get: (section: string) =>
        section === SWARM_SECTION ? { timeoutMs: 5_000 } : { timeoutMs: 1_000 },
    } as unknown as IConfigService;
    const tool = new AgentSwarmTool(host.swarmService, makeAgentScopeContext({ agentId: host.callerAgentId, agentScope: '' }), mockSwarmMode(), sectionAwareConfig, realSubagents(stubSwarmCatalog(), sectionAwareConfig, stubCallerProfile()));

    await executeTool(
      tool,
      context({
        description: 'Review files',
        prompt_template: 'Review {{item}}',
        items: ['src/a.ts', 'src/b.ts'],
      }),
    );

    expect(host.swarmService.run).toHaveBeenCalledWith(
      expect.objectContaining({
        tasks: [
          expect.objectContaining({ timeout: 5_000 }),
          expect.objectContaining({ timeout: 5_000 }),
        ],
      }),
    );
  });

  it('auto-binds a single-candidate pool and requires model when multiple candidates exist', async () => {
    const host = mockSwarmHost();
    const singleTool = new AgentSwarmTool(host.swarmService, makeAgentScopeContext({ agentId: host.callerAgentId, agentScope: '' }), mockSwarmMode(), stubConfig({ models: { 'provider/fast': 'fast and cheap' } }), realSubagents(stubSwarmCatalog(), stubConfig({ models: { 'provider/fast': 'fast and cheap' } }), stubCallerProfile({ modelAlias: 'main-model', thinkingLevel: 'high' })));

    await executeTool(
      singleTool,
      context({
        description: 'Review files',
        prompt_template: 'Review {{item}}',
        items: ['src/a.ts', 'src/b.ts'],
      }),
    );

    expect(host.swarmService.run).toHaveBeenCalledWith(
      expect.objectContaining({
        tasks: [
          expect.objectContaining({
            plan: { profileName: 'coder', model: 'provider/fast', modelSource: 'secondary_pool', thinking: 'off' },
          }),
          expect.objectContaining({
            plan: { profileName: 'coder', model: 'provider/fast', modelSource: 'secondary_pool', thinking: 'off' },
          }),
        ],
      }),
    );

    const multiTool = new AgentSwarmTool(host.swarmService, makeAgentScopeContext({ agentId: host.callerAgentId, agentScope: '' }), mockSwarmMode(), stubConfig({ models: { 'provider/fast': 'fast and cheap', 'provider/smart': 'hard tasks' } }), realSubagents(stubSwarmCatalog(), stubConfig({ models: { 'provider/fast': 'fast and cheap', 'provider/smart': 'hard tasks' } }), stubCallerProfile({ modelAlias: 'main-model', thinkingLevel: 'high' })));
    const omitted = await executeTool(
      multiTool,
      context({
        description: 'Review files',
        prompt_template: 'Review {{item}}',
        items: ['src/a.ts', 'src/b.ts'],
      }),
    );
    expect(omitted.isError).toBe(true);
    expect(omitted.output).toContain('The model parameter is required because multiple subagent models are configured.');
  });

  it('runs on the main model only when the pool lists it explicitly', async () => {
    const host = mockSwarmHost();
    const tool = new AgentSwarmTool(host.swarmService, makeAgentScopeContext({ agentId: host.callerAgentId, agentScope: '' }), mockSwarmMode(), stubConfig({ models: { 'provider/fast': 'fast and cheap', 'main-model': 'hard tasks' } }), realSubagents(stubSwarmCatalog(), stubConfig({ models: { 'provider/fast': 'fast and cheap', 'main-model': 'hard tasks' } }), stubCallerProfile({ modelAlias: 'main-model', thinkingLevel: 'high' })));

    await executeTool(
      tool,
      context({
        description: 'Review files',
        prompt_template: 'Review {{item}}',
        items: ['src/a.ts', 'src/b.ts'],
        model: 'main-model',
      }),
    );

    expect(host.swarmService.run).toHaveBeenCalledWith(
      expect.objectContaining({
        tasks: [
          expect.objectContaining({
            plan: { profileName: 'coder', model: 'main-model', modelSource: 'secondary_pool', thinking: 'off' },
          }),
          expect.objectContaining({
            plan: { profileName: 'coder', model: 'main-model', modelSource: 'secondary_pool', thinking: 'off' },
          }),
        ],
      }),
    );
  });

  it('keeps model in parameters and omits Available models from description whether or not a pool is configured', () => {
    const host = mockSwarmHost();
    const configured = new AgentSwarmTool(host.swarmService, makeAgentScopeContext({ agentId: host.callerAgentId, agentScope: '' }), mockSwarmMode(), stubConfig({ models: { 'provider/fast': 'fast and cheap', 'main-model': 'the main model' } }), realSubagents(stubSwarmCatalog(), stubConfig({ models: { 'provider/fast': 'fast and cheap', 'main-model': 'the main model' } }), stubCallerProfile({ modelAlias: 'main-model' })));

    expect(configured.description).not.toContain('Available models');
    expect((configured.parameters['properties'] as Record<string, unknown>)['model']).toBeDefined();

    const unconfigured = new AgentSwarmTool(host.swarmService, makeAgentScopeContext({ agentId: host.callerAgentId, agentScope: '' }), mockSwarmMode(), stubConfig(), realSubagents(stubSwarmCatalog(), stubConfig(), stubCallerProfile({ modelAlias: 'main-model' })));

    expect(unconfigured.description).not.toContain('Available models');
    expect((unconfigured.parameters['properties'] as Record<string, unknown>)['model']).toBeDefined();
  });

  it('omits resume hint when incomplete subagents have no agent ids', async () => {
    const host = mockSwarmHost({
      run: vi.fn().mockImplementation(async ({ tasks }) => [
        {
          task: tasks[0],
          status: 'failed',
          error: 'Agent did not start.',
        },
        {
          task: tasks[1],
          status: 'failed',
          error: 'Agent also did not start.',
        },
      ]),
    });
    const tool = new AgentSwarmTool(host.swarmService, makeAgentScopeContext({ agentId: host.callerAgentId, agentScope: '' }), mockSwarmMode(), stubConfig(), realSubagents(stubSwarmCatalog(), stubConfig(), stubCallerProfile()));

    const result = await executeTool(
      tool,
      context({
        description: 'Review files',
        prompt_template: 'Review {{item}}',
        items: ['src/a.ts', 'src/b.ts'],
      }),
    );

    expect(result.output).toBe(
      [
        '<agent_swarm_result>',
        '<summary>failed: 2</summary>',
        '<subagent item="src/a.ts" outcome="failed">Agent did not start.</subagent>',
        '<subagent item="src/b.ts" outcome="failed">Agent also did not start.</subagent>',
        '</agent_swarm_result>',
      ].join('\n'),
    );
  });

  it('reports partial aborted subagents inside the XML result', async () => {
    const host = mockSwarmHost({
      run: vi.fn().mockImplementation(async ({ tasks }) => [
        {
          task: tasks[0],
          agentId: 'agent-coder-1',
          status: 'completed',
          result: 'imports are stable',
        },
        {
          task: tasks[1],
          agentId: 'agent-coder-2',
          status: 'aborted',
          state: 'started',
          error: 'The user manually interrupted this subagent batch before this subagent finished.',
        },
        {
          task: tasks[2],
          status: 'aborted',
          state: 'not_started',
          error:
            'The user manually interrupted this subagent batch before this subagent was started.',
        },
      ]),
    });
    const tool = new AgentSwarmTool(host.swarmService, makeAgentScopeContext({ agentId: host.callerAgentId, agentScope: '' }), mockSwarmMode(), stubConfig(), realSubagents(stubSwarmCatalog(), stubConfig(), stubCallerProfile()));

    const result = await executeTool(
      tool,
      context({
        description: 'Review files',
        prompt_template: 'Review {{item}}',
        items: ['src/a.ts', 'src/b.ts', 'src/c.ts'],
      }),
    );

    expect(result.output).toBe(
      [
        '<agent_swarm_result>',
        '<summary>completed: 1, aborted: 2</summary>',
        '<resume_hint>Call AgentSwarm with resume_agent_ids using the agent_id values in this result to continue unfinished work.</resume_hint>',
        '<subagent agent_id="agent-coder-1" item="src/a.ts" outcome="completed">imports are stable</subagent>',
        '<subagent agent_id="agent-coder-2" item="src/b.ts" state="started" outcome="aborted">The user manually interrupted this subagent batch before this subagent finished.</subagent>',
        '<subagent item="src/c.ts" state="not_started" outcome="aborted">The user manually interrupted this subagent batch before this subagent was started.</subagent>',
        '</agent_swarm_result>',
      ].join('\n'),
    );
    expect(result.isError).toBeUndefined();
  });

});

const swarmToolSelectTest = it.extend<TestkitAgentFixtures>(testkitAgentFixtures());

describe('AgentSwarm tool schema stability', () => {
  for (const dynamicallyLoadedTools of [false, true]) {
    swarmToolSelectTest(
      `keeps AgentSwarm description unchanged and emits no tool_update_pending across mid-session swarm toggles (dynamic tools: ${String(dynamicallyLoadedTools)})`,
      async ({ agent, model }) => {
        agent.configure({
          modelCapabilities: {
            image_in: false,
            video_in: false,
            audio_in: false,
            thinking: false,
            tool_use: true,
            maxContextSize: 128_000,
            dynamically_loaded_tools: dynamicallyLoadedTools,
          },
        });
        await agent.restorePersisted();
        await agent.rpc.setPermission({ mode: 'yolo' });
        const swarm = agent.get(IAgentSwarmService);
        const registry = agent.get(IAgentToolRegistryService);
        const loop = agent.get(IAgentLoopService);
        const liveDescription = () =>
          registry.list().find((tool) => tool.name === 'AgentSwarm')?.description;

        model.script(say('first'));
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'first turn' }] });
        await agent.untilTurnEnd();

        const firstDescription = model.requests('main')[0]?.view.tools
          .find((tool) => tool.name === 'AgentSwarm')?.description;
        expect(firstDescription).toBe(AGENT_SWARM_DESCRIPTION);
        expect(swarm.isActive).toBe(false);

        swarm.enter('manual');
        expect(swarm.isActive).toBe(true);
        expect(liveDescription()).toBe(firstDescription);

        model.script(say('second'));
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'second turn' }] });
        await agent.untilTurnEnd();

        swarm.exit();
        expect(swarm.isActive).toBe(false);
        expect(liveDescription()).toBe(firstDescription);

        model.script(say('third'));
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'third turn' }] });
        await agent.untilTurnEnd();

        const requests = model.requests('main');
        expect(requests).toHaveLength(3);
        for (const request of requests) {
          expect(request.view.tools.find((tool) => tool.name === 'AgentSwarm')?.description)
            .toBe(firstDescription);
          expect(request.rawBody).not.toContain('has an update, but the update is not applied');
        }
        expect(
          loop.history().filter(
            (message) =>
              message.origin?.kind === 'injection' && message.origin.variant === 'tool_update_pending',
          ),
        ).toHaveLength(0);
      },
    );
  }
});
