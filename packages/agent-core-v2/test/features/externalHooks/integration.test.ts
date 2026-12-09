import { describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import type { IInstantiationService } from '#/_base/di/instantiation';
import {
  resetUnexpectedErrorHandler,
  setUnexpectedErrorHandler,
} from '#/_base/errors/unexpectedError';
import { type IAgentScopeHandle, type ISessionScopeHandle } from '#/_base/di/scope';
import {
  createServices,
  type ServiceRegistration,
  type TestInstantiationService,
} from '#/_base/di/test';
import { AsyncEmitter, Emitter, Event, type IWaitUntil } from '#/_base/event';
import { buildContextCompactionShape } from '#/agent/contextMemory/compactionHandoff';
import {
  IAgentContextMemoryService,
  type ContextCompactionInput,
  type ContextCompactionResult,
} from '#/agent/contextMemory/contextMemory';
import { type ContextMessage } from '#/agent/contextMemory/types';
import { IAgentFullCompactionService } from '#/agent/fullCompaction/fullCompaction';
import { IAgentLoopService, type AfterStepContext } from '#/agent/loop/loop';
import { IAgentModeMutexService } from '#/agent/modeMutex/modeMutex';
import { TurnStarted } from '#/agent/loop/turnEvents';
import { TurnEnded } from '#/agent/loop/turnOps';
import { IAgentPermissionGate } from '#/agent/permissionGate/permissionGate';
import { PromptQueued } from '#/agent/prompt/promptEvents';
import { IAgentScopeContext, makeAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentTaskService } from '#/agent/task/task';
import { type AgentTaskInfo } from '#/agent/task/task';
import { TaskStarted } from '#/agent/task/taskOps';
import {
  PermissionApprovalRequested,
  PermissionApprovalResolved,
} from '#/agent/toolApproval/toolApprovalService';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { type ConfigSectionChangedEvent, IConfigService } from '#/app/config/config';
import { IManagedPolicyService } from '#/app/managedPolicy/managedPolicy';
import { IEventBus, ISessionEventBus } from '#/app/event/eventBus';
import { AgentEventBusView, EventBusService } from '#/app/event/eventBusService';
import { IPluginService } from '#/app/plugin/plugin';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { WorkspaceFilesChanged } from '#/session/workspaceContext/workspaceEvents';
import { IAgentExternalHooksService } from '#/features/externalHooks/agent/agentExternalHooks';
import { AgentExternalHooksService } from '#/features/externalHooks/agent/agentExternalHooksService';
import { IExternalHooksRunnerService } from '#/features/externalHooks/app/externalHooksRunner';
import type { HookExecutionError } from '#/features/externalHooks/app/externalHooksRunner';
import { ExternalHooksRunnerService } from '#/features/externalHooks/app/externalHooksRunnerService';
import {
  HookDefSchema,
  HOOKS_SECTION,
  hooksFromToml,
  hooksToToml,
} from '#/features/externalHooks/configSection';
import type { HookDef } from '#/features/externalHooks/internal/types';
import { ISessionExternalHooksService } from '#/features/externalHooks/session/sessionExternalHooks';
import { SessionExternalHooksService } from '#/features/externalHooks/session/sessionExternalHooksService';
import { createHooks, OrderedHookSlot } from '#/hooks';
import { IModelService } from '#/llm-adapter/model/model';
import { HostProcessService } from '#/os/backends/host/hostProcessService';
import { IHostProcessService } from '#/os/interface/hostProcess';
import { IHostTimers, type IHostTimerHandle } from '#/os/interface/hostTimers';
import { ISessionAgentProfileCatalog } from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalog';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import {
  type AgentTaskHooks,
  type AgentTaskStopHookContext,
  ISessionSubagentService,
} from '#/session/subagent/subagent';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { IAgentToolResultTruncationService } from '#/agent/toolResultTruncation/toolResultTruncation';
import { IWireService } from '#/wire/wire';
import { ILogService } from '#/_base/log/log';

import { stubLog } from '../../_base/log/stubs';
import {
  type SessionCloseReason,
  type SessionCreatedEvent,
  type SessionCreateSource,
  type SessionWillCloseEvent,
} from '#/project/sessionLifecycle/sessionLifecycle';
import { emptyUsage } from '#human/llm/usage';

import { stubLoopWithHooks, stubToolExecutor } from '../../agent/loop/stubs';
import { stubBootstrap } from '../../app/bootstrap/stubs';
import { registerStateServices } from '../../state/stubs';
import { registerTestAgentWireServices, stubAgentWire } from '../../wire/stubs';
import { waitForAssertion } from '../../helpers/waitFor';
import { makeHookRunner } from './runner-stub';

const HOOK_BIN = process.execPath;
const quotedPath = (value: string): string => (/\s/.test(value) ? `"${value}"` : value);

interface FakeHostTimerHandle extends IHostTimerHandle {
  readonly id: number;
}

interface FakeHostTimers extends IHostTimers {
  advance(byMs: number): void;
  readonly pending: number;
}

function createFakeHostTimers(): FakeHostTimers {
  let nowMs = 0;
  let nextId = 1;
  const scheduled: Array<{
    readonly id: number;
    due: number;
    readonly callback: () => void;
    cancelled: boolean;
  }> = [];

  const schedule = (callback: () => void, delayMs: number): FakeHostTimerHandle => {
    const id = nextId;
    nextId += 1;
    scheduled.push({ id, due: nowMs + delayMs, callback, cancelled: false });
    return { id, unref: () => {} };
  };

  return {
    _serviceBrand: undefined,
    setClampedTimeout: (callback, timeoutMs) => schedule(callback, timeoutMs),
    setTimeout: (callback, timeoutMs) => schedule(callback, timeoutMs),
    clearTimeout: (handle) => {
      const id = (handle as FakeHostTimerHandle).id;
      const timer = scheduled.find((candidate) => candidate.id === id);
      if (timer !== undefined) timer.cancelled = true;
    },
    advance: (byMs) => {
      const limit = nowMs + byMs;
      let guard = 0;
      for (;;) {
        const next = scheduled
          .filter((timer) => !timer.cancelled && timer.due <= limit)
          .sort((left, right) => left.due - right.due || left.id - right.id)[0];
        if (next === undefined) break;
        guard += 1;
        if (guard > 1_000) throw new Error('fake host timers advanced more than 1000 timers');
        nowMs = next.due;
        next.cancelled = true;
        next.callback();
      }
      nowMs = limit;
    },
    get pending() {
      return scheduled.filter((timer) => !timer.cancelled).length;
    },
  };
}

async function flushHostWork(): Promise<void> {
  for (let index = 0; index < 4; index += 1) {
    await Promise.resolve();
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
}

async function advanceHostTime(timers: FakeHostTimers, byMs: number): Promise<void> {
  await flushHostWork();
  timers.advance(byMs);
  await flushHostWork();
}

function nodeCommand(source: string): string {
  const file = join(tmpdir(), `kimi-hook-${randomUUID()}.cjs`);
  writeFileSync(file, source);
  return `${quotedPath(HOOK_BIN)} ${quotedPath(file)}`;
}

function hooksGetter(read: () => readonly HookDef[]): IConfigService['get'] {
  return ((domain: string) =>
    domain === HOOKS_SECTION ? read() : undefined) as IConfigService['get'];
}

function nextPluginHooks(
  blocked: boolean,
  gates: Array<() => void>,
): Promise<readonly HookDef[]> {
  if (!blocked) return Promise.resolve([]);
  return new Promise<readonly HookDef[]>((resolve) => {
    gates.push(() => {
      resolve([]);
    });
  });
}

function stdinScript(body: string): string {
  return nodeCommand(
    [
      'let input = "";',
      'process.stdin.on("data", (chunk) => { input += chunk; });',
      'process.stdin.on("end", () => {',
      '  const parsed = input.length === 0 ? {} : JSON.parse(input);',
      body,
      '});',
    ].join('\n'),
  );
}

function makeAfterStep(signal: AbortSignal): AfterStepContext {
  return {
    turnId: 0,
    step: 1,
    firstStepOfTurn: true,
    signal,
    usage: emptyUsage(),
    finishReason: 'completed',
    stopTurn: false,
  };
}

function stubContextMemory(): IAgentContextMemoryService & {
  readonly messages: readonly ContextMessage[];
} {
  const messages: ContextMessage[] = [];
  return {
    _serviceBrand: undefined,
    get: () => [...messages],
    history: () => [...messages],
    prefixRevision: () => 0,
    append: (...inserted) => {
      messages.push(...inserted);
    },
    appendLoopEvent: () => {},
    publishTrailingRemoval: () => false,
    clear: () => {
      messages.splice(0);
    },
    applyCompaction: (input: ContextCompactionInput): ContextCompactionResult => {
      const shape = buildContextCompactionShape(messages, input);
      messages.splice(0, messages.length, ...shape.messages);
      const { messages: _messages, ...result } = shape;
      void _messages;
      return result;
    },
    messages,
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function stubHookRunner(partial: unknown): IExternalHooksRunnerService {
  const p = partial as Partial<
    Pick<
      IExternalHooksRunnerService,
      'trigger' | 'triggerBlock' | 'fireAndForgetTrigger' | 'hasHooksFor'
    >
  >;
  return {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    settled: () => Promise.resolve(),
    onDidReload: Event.None,
    onDidHookError: Event.None,
    hasHooksFor: () => false,
    ...p,
  } as IExternalHooksRunnerService;
}

function stubSessionMetadata(
  title?: string,
  cwd: string | (() => string) = '/tmp',
): ISessionMetadata {
  return {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    get effectiveCwd() {
      return typeof cwd === 'function' ? cwd() : cwd;
    },
    onDidChangeMetadata: Event.None,
    read: async () => ({
      id: 'session-1',
      title,
      createdAt: 0,
      updatedAt: 0,
      archived: false,
    }),
    update: async () => {},
    setTitle: async () => {},
    setArchived: async () => {},
    registerAgent: async () => {},
  } as unknown as ISessionMetadata;
}

function stubProfileCatalog(name = 'default'): ISessionAgentProfileCatalog {
  return {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    getDefault: () => ({ name }),
  } as unknown as ISessionAgentProfileCatalog;
}

function stubModelService(model = 'kimi-test'): IModelService {
  return {
    _serviceBrand: undefined,
    getDefaultModel: () => model,
  } as unknown as IModelService;
}

function hookLogPath(): string {
  return join(mkdtempSync(join(tmpdir(), 'session-external-hooks-')), 'events.jsonl');
}

function appendHookLogCommand(path: string): string {
  return stdinScript(
    [
      'const fs = require("node:fs");',
      'fs.appendFileSync(',
      `  ${JSON.stringify(path)},`,
      '  JSON.stringify({',
      '    event: parsed.hook_event_name,',
      '    source: parsed.source,',
      '    reason: parsed.reason,',
      '    sessionId: parsed.session_id,',
      '    cwd: parsed.cwd,',
      '  }) + String.fromCharCode(10),',
      ');',
    ].join('\n'),
  );
}

function readHookLog(path: string): Array<Record<string, unknown>> {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function stubSessionContext(): ISessionContext {
  return {
    _serviceBrand: undefined,
    sessionId: 'session-1',
    workspaceId: 'workspace-1',
    sessionDir: '/tmp/session-1',
    metaScope: 'sessions/workspace-1/session-1',
    cwd: '/tmp',
    scope: (subKey?: string) =>
      subKey === undefined || subKey === ''
        ? 'sessions/workspace-1/session-1'
        : `sessions/workspace-1/session-1/${subKey}`,
  };
}

function stubSessionLifecycle() {
  const didCreate = new AsyncEmitter<SessionCreatedEvent & IWaitUntil>();
  const willClose = new AsyncEmitter<SessionWillCloseEvent & IWaitUntil>();
  const noAbort = new AbortController().signal;
  const handle = {} as ISessionScopeHandle;
  return {
    service: {
      onDidCreateSession: didCreate.event,
      onWillCloseSession: willClose.event,
    },
    fireDidCreate: (source: SessionCreateSource): Promise<void> =>
      didCreate.fireAsync({ sessionId: 'session-1', handle, source }, noAbort),
    fireWillClose: (reason: SessionCloseReason): Promise<void> =>
      willClose.fireAsync({ sessionId: 'session-1', handle, reason }, noAbort),
  };
}

function registerAgentEventBus(reg: ServiceRegistration): void {
  reg.defineInstance(
    IAgentScopeContext,
    makeAgentScopeContext({
      agentId: 'main',
      agentScope: 'sessions/workspace-1/session-1/agents/main',
      generation: 1,
    }),
  );
  reg.define(ISessionEventBus, EventBusService);
  reg.define(IEventBus, AgentEventBusView);
}

function activateAgentEventBus(ix: TestInstantiationService): IEventBus {
  const agent = ix.get(IAgentScopeContext).agentContext;
  ix.get(ISessionEventBus).activateAgent(agent);
  return ix.get(IEventBus);
}

describe('IExternalHooksRunnerService integration', () => {
  it('blocks a dangerous Bash command and allows a safe one via a PreToolUse script hook', async () => {
    const engine = makeHookRunner([
      {
        event: 'PreToolUse',
        matcher: 'Bash',
        command: stdinScript(
          [
            'const command = parsed.tool_input?.command ?? "";',
            'if (String(command).includes("rm -rf")) {',
            '  process.stderr.write("Blocked: rm -rf");',
            '  process.exit(2);',
            '}',
          ].join('\n'),
        ),
        timeout: 5,
      },
    ]);

    const safe = await engine.trigger('PreToolUse', {
      matcherValue: 'Bash',
      inputData: { toolName: 'Bash', toolInput: { command: 'ls -la' } },
    });
    expect(safe.every((result) => result.action === 'allow')).toBe(true);

    const dangerous = await engine.trigger('PreToolUse', {
      matcherValue: 'Bash',
      inputData: { toolName: 'Bash', toolInput: { command: 'rm -rf /' } },
    });
    expect(dangerous.some((result) => result.action === 'block')).toBe(true);
    expect(dangerous[0]?.reason).toContain('rm -rf');
  });

  it('waits for a pending config reload before checking PreToolUse hook presence', async () => {
    const disposables = new DisposableStore();
    let ix: TestInstantiationService | undefined;
    try {
      const sectionChanges = disposables.add(new Emitter<ConfigSectionChangedEvent>());
      const gates: Array<() => void> = [];
      let blockReload = false;
      let hooks: HookDef[] = [];
      type ValidatingHook = NonNullable<
        Parameters<IAgentToolExecutorService['registerHook']>[0]['validating']
      >;
      let validating: ValidatingHook | undefined;
      const toolExecutor = stubToolExecutor();

      ix = createServices(disposables, {
        strict: true,
        additionalServices: (reg) => {
          registerStateServices(reg);
          reg.defineInstance(IBootstrapService, stubBootstrap());
          reg.defineInstance(ISessionContext, stubSessionContext());
          reg.defineInstance(ISessionMetadata, stubSessionMetadata());
          reg.defineInstance(IAgentContextMemoryService, stubContextMemory());
          reg.definePartialInstance(IConfigService, {
            ready: Promise.resolve(),
            onDidSectionChange: sectionChanges.event,
            get: hooksGetter(() => hooks),
          });
          reg.definePartialInstance(IPluginService, {
            enabledHooks: () => nextPluginHooks(blockReload, gates),
            enabledManagedHooks: () => Promise.resolve([]),
            onDidReload: Event.None as IPluginService['onDidReload'],
          });
          reg.defineInstance(IAgentLoopService, stubLoopWithHooks());
          registerAgentEventBus(reg);
          reg.defineInstance(IAgentToolExecutorService, {
            ...toolExecutor,
            registerHook: (hook: Parameters<IAgentToolExecutorService['registerHook']>[0]) => {
              validating = hook.validating;
              return { dispose: () => {} };
            },
          });
          reg.definePartialInstance(IAgentToolResultTruncationService, {
            truncateForModel: (input) => Promise.resolve(input.result),
          });
          reg.definePartialInstance(ISessionExternalHooksService, {
            takeSessionStartContext: () => undefined,
          });
          reg.definePartialInstance(IAgentPermissionGate, {});
          reg.definePartialInstance(IAgentFullCompactionService, {
            hooks: createHooks(['onWillCompact']),
          });
          reg.definePartialInstance(IAgentTaskService, {});
          reg.define(IHostProcessService, HostProcessService);
          reg.definePartialInstance(IManagedPolicyService, {});
          reg.defineInstance(IWireService, stubAgentWire());
          reg.defineInstance(IEventDispatcher, {
            _serviceBrand: undefined,
            hooks: { onDidRestore: new OrderedHookSlot() },
            dispatch: async () => {},
          } as unknown as IEventDispatcher);
        },
      });
      activateAgentEventBus(ix);
      ix.stub(ITelemetryService, { track2: () => {} });
      ix.stub(ILogService, stubLog());
      ix.set(IExternalHooksRunnerService, new SyncDescriptor(ExternalHooksRunnerService));
      ix.set(IAgentExternalHooksService, new SyncDescriptor(AgentExternalHooksService));
      const runner = ix.get(IExternalHooksRunnerService);
      ix.get(IAgentExternalHooksService);
      await runner.ready;
      expect(runner.hasHooksFor('PreToolUse')).toBe(false);
      expect(validating).toBeDefined();

      blockReload = true;
      hooks = [
        {
          event: 'PreToolUse',
          matcher: 'Bash',
          command: nodeCommand('process.stderr.write("blocked-by-new-hook"); process.exit(2);'),
          timeout: 5,
        },
      ];
      sectionChanges.fire({
        domain: HOOKS_SECTION,
        source: 'set',
        value: hooks,
        previousValue: [],
      });
      await waitForAssertion(() => {
        expect(gates).toHaveLength(1);
      });
      expect(runner.hasHooksFor('PreToolUse')).toBe(false);

      let settled = false;
      const validatingHook = validating as ValidatingHook;
      const decisionPromise = Promise.resolve(
        validatingHook({
          args: { command: 'rm -rf /' },
          call: { id: 'call-1', name: 'Bash', arguments: '{"command":"rm -rf /"}' },
          signal: new AbortController().signal,
        } as Parameters<ValidatingHook>[0]),
      ).then((decision) => {
        settled = true;
        return decision;
      });
      await flushMicrotasks();
      expect(settled).toBe(false);

      gates.shift()?.();
      const decision = await decisionPromise;
      expect(decision).toEqual(expect.objectContaining({ reject: 'blocked-by-new-hook' }));
    } finally {
      ix?.dispose();
      disposables.dispose();
    }
  });

  it('honors a Stop hook returning permissionDecision=deny by producing a block result with reason', async () => {
    const engine = makeHookRunner([
      {
        event: 'Stop',
        command: nodeCommand(
          'process.stdout.write(JSON.stringify({ hookSpecificOutput: { permissionDecision: "deny", permissionDecisionReason: "tests not written" } }));',
        ),
        timeout: 5,
      },
    ]);

    const results = await engine.trigger('Stop', { inputData: { stopHookActive: false } });

    expect(results).toHaveLength(1);
    expect(results[0]?.action).toBe('block');
    expect(results[0]?.reason).toContain('tests not written');
  });

  it('runs the external Stop hook after TurnEnded instead of after each step', async () => {
    const disposables = new DisposableStore();
    let ix: TestInstantiationService | undefined;
    try {
      const loop = stubLoopWithHooks();
      const context = stubContextMemory();
      const stopInputs: unknown[] = [];
      const hookEngine = {
        trigger: async () => [],
        fireAndForgetTrigger: async () => [],
        hasHooksFor: (event: string) => event === 'Stop',
        triggerBlock: async (_event: string, args: { inputData?: unknown }) => {
          stopInputs.push(args.inputData);
          return { block: true, reason: `continue ${stopInputs.length}` };
        },
      };

      ix = createServices(disposables, {
        strict: true,
        additionalServices: (reg) => {
          registerStateServices(reg);
          registerTestAgentWireServices(reg, 'wire/external-hooks');
          reg.defineInstance(IBootstrapService, stubBootstrap());
          reg.defineInstance(ISessionContext, stubSessionContext());
          reg.defineInstance(ISessionMetadata, stubSessionMetadata());
          reg.definePartialInstance(IConfigService, {});
          reg.definePartialInstance(IPluginService, {});
          reg.defineInstance(IAgentContextMemoryService, context);
          reg.defineInstance(IAgentLoopService, loop);
          registerAgentEventBus(reg);
          reg.defineInstance(IAgentToolExecutorService, stubToolExecutor());
          reg.definePartialInstance(IAgentToolResultTruncationService, {
            truncateForModel: (input) => Promise.resolve(input.result),
          });
          reg.definePartialInstance(ISessionExternalHooksService, {
            takeSessionStartContext: () => undefined,
          });
          reg.definePartialInstance(IAgentPermissionGate, {});
          reg.definePartialInstance(IAgentFullCompactionService, {
            hooks: createHooks(['onWillCompact']),
          });
          reg.definePartialInstance(IAgentTaskService, {});
        },
      });
      activateAgentEventBus(ix);
      ix.set(IExternalHooksRunnerService, stubHookRunner(hookEngine));
      ix.set(IAgentExternalHooksService, new SyncDescriptor(AgentExternalHooksService));
      ix.get(IAgentExternalHooksService);
      const eventBus = ix.get(IEventBus);

      const signal = new AbortController().signal;
      const filtered: AfterStepContext = {
        ...makeAfterStep(signal),
        finishReason: 'filtered',
      };
      await loop.hooks.onDidFinishStep.run(filtered);
      expect(stopInputs).toEqual([]);
      expect(context.messages).toEqual([]);

      const first = makeAfterStep(signal);
      await loop.hooks.onDidFinishStep.run(first);
      expect(stopInputs).toEqual([]);
      expect(loop.snapshot().hasPendingRequests).toBe(false);

      eventBus.publish(
        new TurnEnded({
          agentId: 'main',
          turnId: 0,
          reason: 'completed',
          durationMs: 0,
        }),
      );
      await waitForAssertion(() => {
        expect(stopInputs).toHaveLength(1);
      });
      expect(stopInputs[0]).toMatchObject({
        turnId: 0,
        step: 1,
        firstStepOfTurn: true,
        finishReason: 'completed',
        responseText: null,
        stopHookActive: false,
      });
      const transcriptPath = (stopInputs[0] as Record<string, unknown>)['transcriptPath'];
      expect(['object', 'string']).toContain(typeof transcriptPath);
      expect(loop.snapshot().hasPendingRequests).toBe(true);
      expect(loop.drainNextBatch(context)).toBeDefined();
      expect(context.messages.at(-1)).toEqual(
        expect.objectContaining({
          role: 'user',
          content: [{ type: 'text', text: 'continue 1' }],
          origin: { kind: 'system_trigger', name: 'stop_hook' },
        }),
      );

      eventBus.publish(
        new TurnStarted({
          agentId: 'main',
          turnId: 1,
          origin: { kind: 'system_trigger', name: 'stop_hook' },
        }),
      );
      await loop.hooks.onDidFinishStep.run({ ...makeAfterStep(signal), turnId: 1 });
      eventBus.publish(
        new TurnEnded({
          agentId: 'main',
          turnId: 1,
          reason: 'completed',
          durationMs: 0,
        }),
      );
      await waitForAssertion(() => {
        expect(stopInputs).toHaveLength(2);
      });
      expect(stopInputs[1]).toMatchObject({
        turnId: 1,
        responseText: null,
        stopHookActive: true,
      });
      expect(
        context.messages.filter((message) => JSON.stringify(message.origin).includes('stop_hook')),
      ).toHaveLength(1);
    } finally {
      ix?.dispose();
      disposables.dispose();
    }
  });

  it('tells the Stop hook that a stop-hook continuation turn is active', async () => {
    const disposables = new DisposableStore();
    let ix: TestInstantiationService | undefined;
    try {
      const loop = stubLoopWithHooks();
      const context = stubContextMemory();
      const stopInputs: unknown[] = [];
      const hookEngine = {
        trigger: async () => [],
        fireAndForgetTrigger: async () => [],
        hasHooksFor: (event: string) => event === 'Stop',
        triggerBlock: async (_event: string, args: { inputData?: unknown }) => {
          stopInputs.push(args.inputData);
          return undefined;
        },
      };

      ix = createServices(disposables, {
        strict: true,
        additionalServices: (reg) => {
          registerStateServices(reg);
          registerTestAgentWireServices(reg, 'wire/external-hooks');
          reg.defineInstance(IBootstrapService, stubBootstrap());
          reg.defineInstance(ISessionContext, stubSessionContext());
          reg.defineInstance(ISessionMetadata, stubSessionMetadata());
          reg.definePartialInstance(IConfigService, {});
          reg.definePartialInstance(IPluginService, {});
          reg.defineInstance(IAgentContextMemoryService, context);
          reg.defineInstance(IAgentLoopService, loop);
          registerAgentEventBus(reg);
          reg.defineInstance(IAgentToolExecutorService, stubToolExecutor());
          reg.definePartialInstance(IAgentToolResultTruncationService, {
            truncateForModel: (input) => Promise.resolve(input.result),
          });
          reg.definePartialInstance(ISessionExternalHooksService, {
            takeSessionStartContext: () => undefined,
          });
          reg.definePartialInstance(IAgentPermissionGate, {});
          reg.definePartialInstance(IAgentFullCompactionService, {
            hooks: createHooks(['onWillCompact']),
          });
          reg.definePartialInstance(IAgentTaskService, {});
        },
      });
      activateAgentEventBus(ix);
      ix.set(IExternalHooksRunnerService, stubHookRunner(hookEngine));
      ix.set(IAgentExternalHooksService, new SyncDescriptor(AgentExternalHooksService));
      ix.get(IAgentExternalHooksService);
      const eventBus = ix.get(IEventBus);

      const signal = new AbortController().signal;
      await loop.hooks.onDidFinishStep.run(makeAfterStep(signal));

      eventBus.publish(
        new TurnStarted({
          agentId: 'main',
          turnId: 0,
          origin: { kind: 'system_trigger', name: 'stop_hook' },
        }),
      );
      eventBus.publish(
        new TurnEnded({
          agentId: 'main',
          turnId: 0,
          reason: 'completed',
          durationMs: 0,
        }),
      );

      await waitForAssertion(() => {
        expect(stopInputs).toHaveLength(1);
      });
      expect(stopInputs[0]).toMatchObject({ turnId: 0, stopHookActive: true });
    } finally {
      ix?.dispose();
      disposables.dispose();
    }
  });

  it('passes permission approval contexts through to PermissionRequest and PermissionResult hooks', async () => {
    const disposables = new DisposableStore();
    let ix: TestInstantiationService | undefined;
    try {
      const fired: Array<{
        event: string;
        matcherValue?: unknown;
        inputData?: unknown;
      }> = [];
      const hookEngine = {
        trigger: async () => [],
        triggerBlock: async () => undefined,
        fireAndForgetTrigger: async (
          event: string,
          args: { matcherValue?: unknown; inputData?: unknown },
        ) => {
          fired.push({
            event,
            matcherValue: args.matcherValue,
            inputData: args.inputData,
          });
        },
      };

      ix = createServices(disposables, {
        strict: true,
        additionalServices: (reg) => {
          registerStateServices(reg);
          registerTestAgentWireServices(reg, 'wire/external-hooks');
          reg.defineInstance(IBootstrapService, stubBootstrap());
          reg.defineInstance(ISessionContext, stubSessionContext());
          reg.defineInstance(ISessionMetadata, stubSessionMetadata());
          reg.definePartialInstance(IConfigService, {});
          reg.definePartialInstance(IPluginService, {});
          reg.defineInstance(IAgentContextMemoryService, stubContextMemory());
          reg.defineInstance(IAgentLoopService, stubLoopWithHooks());
          registerAgentEventBus(reg);
          reg.defineInstance(IAgentToolExecutorService, stubToolExecutor());
          reg.definePartialInstance(IAgentToolResultTruncationService, {
            truncateForModel: (input) => Promise.resolve(input.result),
          });
          reg.definePartialInstance(ISessionExternalHooksService, {
            takeSessionStartContext: () => undefined,
          });
          reg.definePartialInstance(IAgentPermissionGate, {});
          reg.definePartialInstance(IAgentFullCompactionService, {
            hooks: createHooks(['onWillCompact']),
          });
          reg.definePartialInstance(IAgentTaskService, {});
        },
      });
      activateAgentEventBus(ix);
      ix.set(IExternalHooksRunnerService, stubHookRunner(hookEngine));
      ix.set(IAgentExternalHooksService, new SyncDescriptor(AgentExternalHooksService));
      ix.get(IAgentExternalHooksService);
      const eventBus = ix.get(IEventBus);

      const requestContext = {
        sessionId: 'session-1',
        agentId: 'main',
        turnId: 7,
        toolCallId: 'call-bash',
        toolName: 'Bash',
        action: 'Run command',
        toolInput: { command: 'pwd' },
        display: { kind: 'command' as const, command: 'pwd' },
      };
      eventBus.publish(new PermissionApprovalRequested(requestContext));
      eventBus.publish(
        new PermissionApprovalResolved({
          ...requestContext,
          decision: 'approved',
          selectedLabel: 'Approve once',
        }),
      );
      await flushMicrotasks();

      expect(fired).toEqual([
        {
          event: 'PermissionRequest',
          matcherValue: 'Bash',
          inputData: requestContext,
        },
        {
          event: 'PermissionResult',
          matcherValue: 'Bash',
          inputData: {
            ...requestContext,
            decision: 'approved',
            selectedLabel: 'Approve once',
          },
        },
      ]);
    } finally {
      ix?.dispose();
      disposables.dispose();
    }
  });

  it('observes the agent-run hook slots to fire SubagentStart and SubagentStop', async () => {
    const disposables = new DisposableStore();
    let ix: TestInstantiationService | undefined;
    try {
      const fired: Array<{
        event: string;
        matcherValue?: unknown;
        inputData?: unknown;
      }> = [];
      const triggered: Array<{
        event: string;
        matcherValue?: unknown;
        inputData?: unknown;
        signal?: unknown;
      }> = [];
      const hookEngine = {
        trigger: async (
          event: string,
          args: { matcherValue?: unknown; inputData?: unknown; signal?: unknown },
        ) => {
          triggered.push({
            event,
            matcherValue: args.matcherValue,
            inputData: args.inputData,
            signal: args.signal,
          });
          return [];
        },
        triggerBlock: async () => undefined,
        fireAndForgetTrigger: async (
          event: string,
          args: { matcherValue?: unknown; inputData?: unknown },
        ) => {
          fired.push({
            event,
            matcherValue: args.matcherValue,
            inputData: args.inputData,
          });
          return [];
        },
      };

      const stopAgentTask = disposables.add(new Emitter<AgentTaskStopHookContext>());

      ix = createServices(disposables, {
        strict: true,
        additionalServices: (reg) => {
          registerStateServices(reg);
          reg.defineInstance(IHostTimers, createFakeHostTimers());
          reg.defineInstance(ISessionContext, {
            _serviceBrand: undefined,
            sessionId: 'session-1',
            workspaceId: 'workspace-1',
            sessionDir: '/tmp/session-1',
            metaScope: 'sessions/workspace-1/session-1',
            cwd: '/tmp',
            scope: sessionScopeOf('sessions/workspace-1/session-1'),
          });
          reg.definePartialInstance(ISessionManager, stubSessionLifecycle().service);
          reg.defineInstance(ISessionMetadata, stubSessionMetadata());
          reg.defineInstance(ISessionAgentProfileCatalog, stubProfileCatalog());
          reg.defineInstance(IModelService, stubModelService());
          reg.definePartialInstance(IAgentLifecycleService, { handleOf: () => undefined });
          reg.definePartialInstance(ISessionSubagentService, {
            hooks: createHooks<AgentTaskHooks, keyof AgentTaskHooks>(['onWillStartAgentTask']),
            onDidStopAgentTask: stopAgentTask.event,
          });
        },
      });
      ix.set(IExternalHooksRunnerService, stubHookRunner(hookEngine));
      ix.set(ISessionExternalHooksService, new SyncDescriptor(SessionExternalHooksService));

      ix.get(ISessionExternalHooksService);
      const subagents = ix.get(ISessionSubagentService);

      await subagents.hooks.onWillStartAgentTask.run({
        agentName: 'coder',
        prompt: 'Fix the bug',
        signal: new AbortController().signal,
      });
      stopAgentTask.fire({
        agentName: 'coder',
        response: 'Bug fixed',
      });

      expect(triggered).toEqual([
        {
          event: 'SubagentStart',
          matcherValue: 'coder',
          inputData: { agentName: 'coder', prompt: 'Fix the bug' },
          signal: expect.any(AbortSignal),
        },
      ]);

      await flushMicrotasks();
      await flushMicrotasks();
      expect(fired).toEqual([
        {
          event: 'SubagentStop',
          matcherValue: 'coder',
          inputData: { agentName: 'coder', response: 'Bug fixed' },
        },
      ]);
    } finally {
      ix?.dispose();
      disposables.dispose();
    }
  });

  it('waits for dynamic hooks to load before running the first blocking hook', async () => {
    const disposables = new DisposableStore();
    let ix: TestInstantiationService | undefined;
    try {
      const loop = stubLoopWithHooks();
      const context = stubContextMemory();
      let resolveReady!: () => void;
      const ready = new Promise<void>((resolve) => {
        resolveReady = resolve;
      });

      ix = createServices(disposables, {
        strict: true,
        additionalServices: (reg) => {
          registerStateServices(reg);
          reg.defineInstance(IBootstrapService, stubBootstrap());
          reg.defineInstance(ISessionContext, stubSessionContext());
          reg.defineInstance(ISessionMetadata, stubSessionMetadata());
          reg.definePartialInstance(IConfigService, {
            ready,
            get: <T = unknown>(domain: string): T =>
              (domain === HOOKS_SECTION
                ? [
                    {
                      event: 'Stop' as const,
                      command: nodeCommand(
                        'process.stderr.write("loaded stop hook"); process.exit(2);',
                      ),
                      timeout: 5,
                    },
                  ]
                : undefined) as T,
          });
          reg.definePartialInstance(IPluginService, {
            enabledHooks: async () => [],
            enabledManagedHooks: () => Promise.resolve([]),
            onDidReload: Event.None as IPluginService['onDidReload'],
          });
          reg.definePartialInstance(IManagedPolicyService, {});
          reg.defineInstance(IAgentContextMemoryService, context);
          reg.defineInstance(IAgentLoopService, loop);
          registerAgentEventBus(reg);
          reg.defineInstance(IAgentToolExecutorService, stubToolExecutor());
          reg.definePartialInstance(IAgentToolResultTruncationService, {
            truncateForModel: (input) => Promise.resolve(input.result),
          });
          reg.definePartialInstance(ISessionExternalHooksService, {
            takeSessionStartContext: () => undefined,
          });
          reg.definePartialInstance(IAgentPermissionGate, {});
          reg.definePartialInstance(IAgentFullCompactionService, {
            hooks: createHooks(['onWillCompact']),
          });
          reg.definePartialInstance(IAgentTaskService, {});
          reg.define(IHostProcessService, HostProcessService);
          reg.definePartialInstance(IManagedPolicyService, {});
          reg.defineInstance(IWireService, stubAgentWire());
          reg.defineInstance(IEventDispatcher, {
            _serviceBrand: undefined,
            hooks: { onDidRestore: new OrderedHookSlot() },
            dispatch: async () => {},
          } as unknown as IEventDispatcher);
        },
      });
      activateAgentEventBus(ix);
      ix.stub(ITelemetryService, { track2: () => {} });
      ix.stub(ILogService, stubLog());
      ix.set(IExternalHooksRunnerService, new SyncDescriptor(ExternalHooksRunnerService));
      ix.set(IAgentExternalHooksService, new SyncDescriptor(AgentExternalHooksService));
      ix.get(IAgentExternalHooksService);
      const eventBus = ix.get(IEventBus);

      const afterStep = makeAfterStep(new AbortController().signal);
      await loop.hooks.onDidFinishStep.run(afterStep);
      eventBus.publish(
        new TurnEnded({
          agentId: 'main',
          turnId: afterStep.turnId,
          reason: 'completed',
          durationMs: 0,
        }),
      );
      await flushMicrotasks();
      expect(loop.snapshot().hasPendingRequests).toBe(false);

      resolveReady();
      await waitForAssertion(() => {
        expect(loop.snapshot().hasPendingRequests).toBe(true);
      });
      loop.drainNextBatch(context);
      expect(context.messages.at(-1)).toEqual(
        expect.objectContaining({
          role: 'user',
          content: [{ type: 'text', text: 'loaded stop hook' }],
          origin: { kind: 'system_trigger', name: 'stop_hook' },
        }),
      );
    } finally {
      ix?.dispose();
      disposables.dispose();
    }
  });

  it('fires a Notification hook only when its matcher equals the notification matcher value', async () => {
    const engine = makeHookRunner([
      {
        event: 'Notification',
        matcher: 'task_completed',
        command: nodeCommand('process.stdout.write("notified");'),
        timeout: 5,
      },
      {
        event: 'Notification',
        matcher: 'other_type',
        command: nodeCommand('process.stdout.write("other");'),
        timeout: 5,
      },
    ]);

    const results = await engine.trigger('Notification', {
      matcherValue: 'task_completed',
      inputData: { notificationType: 'task_completed', title: 'Done' },
    });

    expect(results).toHaveLength(1);
    expect(results[0]?.stdout?.trim()).toBe('notified');
  });

  it('fires the Interrupt hook when a turn ends cancelled, and not otherwise', async () => {
    const engine = makeHookRunner([
      {
        event: 'Interrupt',
        command: nodeCommand('process.stdout.write("interrupted");'),
        timeout: 5,
      },
      {
        event: 'Stop',
        command: nodeCommand('process.stdout.write("stopped");'),
        timeout: 5,
      },
    ]);

    const cancelled = await engine.trigger('Interrupt', {
      matcherValue: '',
      inputData: { turnId: 0, reason: 'cancelled' },
    });
    expect(cancelled.map((result) => result.stdout?.trim())).toEqual(['interrupted']);

    const completed = await engine.trigger('Stop', { matcherValue: '', inputData: {} });
    expect(completed.map((result) => result.stdout?.trim())).toEqual(['stopped']);
  });

  it('runs multiple hooks for the same event in parallel and collects every result', async () => {
    const engine = makeHookRunner([
      {
        event: 'PostToolUse',
        matcher: 'Write',
        command: nodeCommand('process.stdout.write("hook1");'),
        timeout: 5,
      },
      {
        event: 'PostToolUse',
        matcher: 'Write',
        command: nodeCommand('process.stdout.write("hook2");'),
        timeout: 5,
      },
    ]);

    const results = await engine.trigger('PostToolUse', {
      matcherValue: 'Write',
      inputData: { toolName: 'Write' },
    });

    expect(results).toHaveLength(2);
    expect(new Set(results.map((result) => result.stdout?.trim()))).toEqual(
      new Set(['hook1', 'hook2']),
    );
  });

  it('round-trips hook definitions through the externalHooks config transforms', () => {
    const raw = [
      { event: 'PreToolUse', matcher: 'Bash', command: 'echo ok' },
      {
        event: 'Notification',
        matcher: 'permission_prompt',
        command: 'notify-send Kimi',
        timeout: 5,
      },
    ];

    const parsed = (hooksFromToml(raw) as unknown[]).map((hook) => HookDefSchema.parse(hook));

    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({ event: 'PreToolUse', matcher: 'Bash' });
    expect(parsed[1]).toMatchObject({ event: 'Notification', timeout: 5 });
    expect(hooksToToml(parsed, undefined)).toEqual(raw);
  });

  it('exposes a summary map of event name to registered hook count', async () => {
    const engine = makeHookRunner([
      { event: 'PreToolUse', matcher: 'Bash', command: 'echo 1' },
      { event: 'PreToolUse', matcher: 'Write', command: 'echo 2' },
      { event: 'Stop', command: 'echo 3' },
    ]);

    await engine.ready;
    expect(engine.summary).toEqual({ PreToolUse: 2, Stop: 1 });
  });

  it('feeds the SessionStart source field through stdin and filters by the startup matcher', async () => {
    const engine = makeHookRunner([
      {
        event: 'SessionStart',
        matcher: 'startup',
        command: stdinScript('process.stdout.write(String(parsed.source ?? ""));'),
        timeout: 5,
      },
    ]);

    const matched = await engine.trigger('SessionStart', {
      matcherValue: 'startup',
      inputData: { sessionId: 'test-123', cwd: '/tmp', source: 'startup' },
    });
    expect(matched).toHaveLength(1);
    expect(matched[0]?.stdout?.trim()).toBe('startup');

    const unmatched = await engine.trigger('SessionStart', {
      matcherValue: 'resume',
      inputData: { sessionId: 'test-123', cwd: '/tmp', source: 'resume' },
    });
    expect(unmatched).toHaveLength(0);
  });

  it('fires a PostToolUseFailure hook with the tool error in the payload', async () => {
    const engine = makeHookRunner([
      {
        event: 'PostToolUseFailure',
        matcher: 'Bash',
        command: nodeCommand('process.stdout.write("failure_caught");'),
        timeout: 5,
      },
    ]);

    const results = await engine.trigger('PostToolUseFailure', {
      matcherValue: 'Bash',
      inputData: { toolName: 'Bash', toolInput: {}, error: 'command not found' },
    });

    expect(results).toHaveLength(1);
    expect(results[0]?.action).toBe('allow');
    expect(results[0]?.stdout).toContain('failure_caught');
  });

  it('blocks a UserPromptSubmit prompt when the hook exits 2 and returns the reason to the user', async () => {
    const engine = makeHookRunner([
      {
        event: 'UserPromptSubmit',
        command: nodeCommand('process.stderr.write("no profanity"); process.exit(2);'),
        timeout: 5,
      },
    ]);

    const results = await engine.trigger('UserPromptSubmit', {
      inputData: { prompt: 'bad words here' },
    });

    expect(results).toHaveLength(1);
    expect(results[0]?.action).toBe('block');
    expect(results[0]?.reason).toContain('no profanity');
  });

  it('fires a StopFailure hook on chat provider errors with the error_type field present', async () => {
    const engine = makeHookRunner([
      {
        event: 'StopFailure',
        command: nodeCommand('process.stdout.write("error_logged");'),
        timeout: 5,
      },
    ]);

    const results = await engine.trigger('StopFailure', {
      inputData: { errorType: 'ChatProviderError', errorMessage: 'rate limited' },
    });

    expect(results).toHaveLength(1);
    expect(results[0]?.stdout).toContain('error_logged');
  });

  it('fires a SessionEnd hook only for the matching reason matcher', async () => {
    const engine = makeHookRunner([
      {
        event: 'SessionEnd',
        matcher: 'exit',
        command: nodeCommand('process.stdout.write("goodbye");'),
        timeout: 5,
      },
    ]);

    const matched = await engine.trigger('SessionEnd', {
      matcherValue: 'exit',
      inputData: { sessionId: 's1', reason: 'exit' },
    });
    expect(matched).toHaveLength(1);

    const unmatched = await engine.trigger('SessionEnd', {
      matcherValue: 'clear',
      inputData: { sessionId: 's1', reason: 'clear' },
    });
    expect(unmatched).toHaveLength(0);
  });

  it('runs session external hooks from lifecycle callbacks and skips idle reclaim and reload', async () => {
    const disposables = new DisposableStore();
    let ix: TestInstantiationService | undefined;
    try {
      const lifecycle = stubSessionLifecycle();
      const path = hookLogPath();
      const command = appendHookLogCommand(path);
      const cwd = mkdtempSync(join(tmpdir(), 'session-external-hooks-cwd-'));
      const promotedCwd = mkdtempSync(join(tmpdir(), 'session-external-hooks-promoted-cwd-'));
      let effectiveCwd = cwd;

      ix = createServices(disposables, {
        strict: true,
        additionalServices: (reg) => {
          registerStateServices(reg);
          reg.defineInstance(ISessionContext, {
            _serviceBrand: undefined,
            sessionId: 'session-1',
            workspaceId: 'workspace-1',
            sessionDir: '/tmp/session-1',
            metaScope: 'sessions/workspace-1/session-1',
            cwd,
            scope: (subKey?: string) =>
              subKey === undefined || subKey === ''
                ? 'sessions/workspace-1/session-1'
                : `sessions/workspace-1/session-1/${subKey}`,
          });
          reg.definePartialInstance(ISessionManager, lifecycle.service);
          reg.defineInstance(ISessionMetadata, stubSessionMetadata(undefined, () => effectiveCwd));
          reg.defineInstance(ISessionAgentProfileCatalog, stubProfileCatalog());
          reg.defineInstance(IModelService, stubModelService());
          reg.definePartialInstance(IAgentLifecycleService, { handleOf: () => undefined });
          reg.definePartialInstance(ISessionSubagentService, {
            hooks: createHooks<AgentTaskHooks, keyof AgentTaskHooks>(['onWillStartAgentTask']),
            onDidStopAgentTask: Event.None as Event<AgentTaskStopHookContext>,
          });
          reg.definePartialInstance(IConfigService, {
            ready: Promise.resolve(),
            get: <T = unknown>(domain: string): T =>
              (domain === HOOKS_SECTION
                ? [
                    { event: 'SessionStart' as const, command, timeout: 5 },
                    { event: 'SessionEnd' as const, command, timeout: 5 },
                  ]
                : undefined) as T,
          });
          reg.definePartialInstance(IPluginService, {
            enabledHooks: async () => [],
            enabledManagedHooks: () => Promise.resolve([]),
            onDidReload: Event.None as IPluginService['onDidReload'],
          });
          reg.defineInstance(IHostTimers, createFakeHostTimers());
          reg.definePartialInstance(IManagedPolicyService, {});
          reg.defineInstance(IBootstrapService, stubBootstrap());
          reg.define(IHostProcessService, HostProcessService);
        },
      });
      ix.stub(ITelemetryService, { track2: () => {} });
      ix.stub(ILogService, stubLog());
      ix.set(IExternalHooksRunnerService, new SyncDescriptor(ExternalHooksRunnerService));
      ix.set(ISessionExternalHooksService, new SyncDescriptor(SessionExternalHooksService));
      ix.get(ISessionExternalHooksService);

      await lifecycle.fireDidCreate('startup');
      await lifecycle.fireDidCreate('resume');
      await lifecycle.fireDidCreate('reclaimed');
      await lifecycle.fireDidCreate('fork');
      await lifecycle.fireWillClose('reclaim');
      await lifecycle.fireWillClose('exit');
      effectiveCwd = promotedCwd;
      await lifecycle.fireWillClose('archive');

      expect(readHookLog(path)).toEqual([
        {
          event: 'SessionStart',
          source: 'startup',
          sessionId: 'session-1',
          cwd,
        },
        {
          event: 'SessionStart',
          source: 'resume',
          sessionId: 'session-1',
          cwd,
        },
        {
          event: 'SessionEnd',
          reason: 'exit',
          sessionId: 'session-1',
          cwd,
        },
        {
          event: 'SessionEnd',
          reason: 'archive',
          sessionId: 'session-1',
          cwd: promotedCwd,
        },
      ]);
    } finally {
      ix?.dispose();
      disposables.dispose();
    }
  });

  it('fires a SubagentStart hook with the agent_name payload field', async () => {
    const engine = makeHookRunner([
      {
        event: 'SubagentStart',
        matcher: 'coder',
        command: nodeCommand('process.stdout.write("agent_starting");'),
        timeout: 5,
      },
    ]);

    const results = await engine.trigger('SubagentStart', {
      matcherValue: 'coder',
      inputData: { agentName: 'coder', prompt: 'Fix the bug' },
    });

    expect(results).toHaveLength(1);
    expect(results[0]?.stdout).toContain('agent_starting');
  });

  it('fires a SubagentStop hook on subagent completion', async () => {
    const engine = makeHookRunner([
      {
        event: 'SubagentStop',
        matcher: 'coder',
        command: nodeCommand('process.stdout.write("agent_done");'),
        timeout: 5,
      },
    ]);

    const results = await engine.trigger('SubagentStop', {
      matcherValue: 'coder',
      inputData: { agentName: 'coder', response: 'Bug fixed' },
    });

    expect(results).toHaveLength(1);
    expect(results[0]?.stdout).toContain('agent_done');
  });

  it('fires PreCompact and PostCompact hooks around compaction with trigger and token payloads', async () => {
    const engine = makeHookRunner([
      {
        event: 'PreCompact',
        matcher: 'auto',
        command: nodeCommand('process.stdout.write("pre_compact");'),
        timeout: 5,
      },
      {
        event: 'PostCompact',
        matcher: 'auto',
        command: nodeCommand('process.stdout.write("post_compact");'),
        timeout: 5,
      },
    ]);

    const pre = await engine.trigger('PreCompact', {
      matcherValue: 'auto',
      inputData: { trigger: 'auto', tokenCount: 150000 },
    });
    expect(pre).toHaveLength(1);
    expect(pre[0]?.stdout).toContain('pre_compact');

    const post = await engine.trigger('PostCompact', {
      matcherValue: 'auto',
      inputData: { trigger: 'auto', estimatedTokenCount: 50000 },
    });
    expect(post).toHaveLength(1);
    expect(post[0]?.stdout).toContain('post_compact');
  });

  it('dispatches SubagentStart and SubagentStop hooks with the agent matcher and payload', async () => {
    const engine = makeHookRunner([
      {
        event: 'SubagentStart',
        matcher: 'explore',
        command: stdinScript(
          "process.stdout.write('start:' + parsed.agent_name + ':' + parsed.prompt);",
        ),
        timeout: 5,
      },
      {
        event: 'SubagentStop',
        matcher: 'explore',
        command: stdinScript(
          "process.stdout.write('stop:' + parsed.agent_name + ':' + parsed.response);",
        ),
        timeout: 5,
      },
    ]);

    const start = await engine.trigger('SubagentStart', {
      matcherValue: 'explore',
      inputData: { agentName: 'explore', prompt: 'find files' },
    });
    expect(start).toHaveLength(1);
    expect(start[0]?.stdout).toContain('start:explore:find files');

    const stop = await engine.trigger('SubagentStop', {
      matcherValue: 'explore',
      inputData: { agentName: 'explore', response: 'done' },
    });
    expect(stop).toHaveLength(1);
    expect(stop[0]?.stdout).toContain('stop:explore:done');
  });

  it('enriches SessionStart with model, profile, session title, and client type', async () => {
    const disposables = new DisposableStore();
    let ix: TestInstantiationService | undefined;
    try {
      const lifecycle = stubSessionLifecycle();
      const path = hookLogPath();
      const command = stdinScript(
        [
          'const fs = require("node:fs");',
          'fs.appendFileSync(',
          `  ${JSON.stringify(path)},`,
          '  JSON.stringify({',
          '    event: parsed.hook_event_name,',
          '    model: parsed.model,',
          '    profile: parsed.profile,',
          '    sessionTitle: parsed.session_title,',
          '    clientType: parsed.client_type,',
          '  }) + String.fromCharCode(10),',
          ');',
        ].join('\n'),
      );

      ix = createServices(disposables, {
        strict: true,
        additionalServices: (reg) => {
          registerStateServices(reg);
          reg.defineInstance(ISessionContext, stubSessionContext());
          reg.definePartialInstance(ISessionManager, lifecycle.service);
          reg.defineInstance(ISessionMetadata, stubSessionMetadata('My Session'));
          reg.defineInstance(ISessionAgentProfileCatalog, stubProfileCatalog('coder'));
          reg.defineInstance(IModelService, stubModelService('kimi-k2'));
          reg.definePartialInstance(IAgentLifecycleService, { handleOf: () => undefined });
          reg.definePartialInstance(ISessionSubagentService, {
            hooks: createHooks<AgentTaskHooks, keyof AgentTaskHooks>(['onWillStartAgentTask']),
            onDidStopAgentTask: Event.None as Event<AgentTaskStopHookContext>,
          });
          reg.definePartialInstance(IConfigService, {
            ready: Promise.resolve(),
            get: <T = unknown>(domain: string): T =>
              (domain === HOOKS_SECTION
                ? [{ event: 'SessionStart' as const, command, timeout: 5 }]
                : undefined) as T,
          });
          reg.definePartialInstance(IPluginService, {
            enabledHooks: async () => [],
            enabledManagedHooks: () => Promise.resolve([]),
            onDidReload: Event.None as IPluginService['onDidReload'],
          });
          reg.defineInstance(IHostTimers, createFakeHostTimers());
          reg.definePartialInstance(IManagedPolicyService, {});
          reg.defineInstance(IBootstrapService, stubBootstrap());
          reg.define(IHostProcessService, HostProcessService);
        },
      });
      ix.stub(ITelemetryService, { track2: () => {} });
      ix.stub(ILogService, stubLog());
      ix.set(IExternalHooksRunnerService, new SyncDescriptor(ExternalHooksRunnerService));
      ix.set(ISessionExternalHooksService, new SyncDescriptor(SessionExternalHooksService));
      ix.get(ISessionExternalHooksService);
      await flushMicrotasks();

      await lifecycle.fireDidCreate('startup');

      expect(readHookLog(path)).toEqual([
        {
          event: 'SessionStart',
          model: 'kimi-k2',
          profile: 'coder',
          sessionTitle: 'My Session',
          clientType: 'test_platform',
        },
      ]);
    } finally {
      ix?.dispose();
      disposables.dispose();
    }
  });

  it('delivers SessionStart additionalContext to the existing main agent as a hidden injection', async () => {
    const disposables = new DisposableStore();
    let ix: TestInstantiationService | undefined;
    try {
      const lifecycle = stubSessionLifecycle();
      const command = nodeCommand(
        'process.stdout.write(JSON.stringify({ hookSpecificOutput: { additionalContext: "project uses pnpm" } }));',
      );
      const reminded: unknown[] = [];
      const loopRecorder = {
        remind: (...messages: readonly unknown[]) => {
          reminded.push(...messages);
        },
      };
      const mainHandle = {
        accessor: { get: () => loopRecorder },
      } as unknown as IAgentScopeHandle;

      ix = createServices(disposables, {
        strict: true,
        additionalServices: (reg) => {
          registerStateServices(reg);
          reg.defineInstance(IHostTimers, createFakeHostTimers());
          reg.defineInstance(ISessionContext, stubSessionContext());
          reg.definePartialInstance(ISessionManager, lifecycle.service);
          reg.defineInstance(ISessionMetadata, stubSessionMetadata());
          reg.defineInstance(ISessionAgentProfileCatalog, stubProfileCatalog());
          reg.defineInstance(IModelService, stubModelService());
          reg.definePartialInstance(IManagedPolicyService, {});
          reg.definePartialInstance(IAgentLifecycleService, {
            handleOf: () => mainHandle,
          });
          reg.definePartialInstance(ISessionSubagentService, {
            hooks: createHooks<AgentTaskHooks, keyof AgentTaskHooks>(['onWillStartAgentTask']),
            onDidStopAgentTask: Event.None as Event<AgentTaskStopHookContext>,
          });
          reg.definePartialInstance(IConfigService, {
            ready: Promise.resolve(),
            get: <T = unknown>(): T =>
              [{ event: 'SessionStart' as const, command, timeout: 5 }] as T,
          });
          reg.definePartialInstance(IPluginService, {
            enabledHooks: () => Promise.resolve([]),
            enabledManagedHooks: () => Promise.resolve([]),
            onDidReload: Event.None as IPluginService['onDidReload'],
          });
          reg.defineInstance(IBootstrapService, stubBootstrap());
          reg.define(IHostProcessService, HostProcessService);
        },
      });
      ix.stub(ITelemetryService, { track2: () => {} });
      ix.stub(ILogService, stubLog());
      ix.set(IExternalHooksRunnerService, new SyncDescriptor(ExternalHooksRunnerService));
      ix.set(ISessionExternalHooksService, new SyncDescriptor(SessionExternalHooksService));
      const service = ix.get(ISessionExternalHooksService);

      await lifecycle.fireDidCreate('startup');

      expect(reminded).toHaveLength(1);
      const serialized = JSON.stringify(reminded[0]);
      expect(serialized).toContain('project uses pnpm');
      expect(serialized).toContain('session_start_hook');
      expect(serialized).toContain('hook_event=\\"SessionStart\\"');
      expect(service.takeSessionStartContext()).toBeUndefined();
    } finally {
      ix?.dispose();
      disposables.dispose();
    }
  });

  it('injects pending SessionStart context when the main agent hooks service is created later', () => {
    const disposables = new DisposableStore();
    let ix: TestInstantiationService | undefined;
    try {
      const reminded: unknown[] = [];
      const loop = {
        ...stubLoopWithHooks(),
        remind: (...messages: readonly unknown[]) => {
          reminded.push(...messages);
        },
      } as unknown as IAgentLoopService;

      ix = createServices(disposables, {
        strict: true,
        additionalServices: (reg) => {
          registerStateServices(reg);
          registerTestAgentWireServices(reg, 'wire/external-hooks');
          reg.defineInstance(IBootstrapService, stubBootstrap());
          reg.defineInstance(ISessionContext, stubSessionContext());
          reg.defineInstance(ISessionMetadata, stubSessionMetadata());
          reg.definePartialInstance(IConfigService, {});
          reg.definePartialInstance(IPluginService, {});
          reg.defineInstance(IAgentContextMemoryService, stubContextMemory());
          reg.defineInstance(IAgentLoopService, loop);
          registerAgentEventBus(reg);
          reg.defineInstance(IAgentToolExecutorService, stubToolExecutor());
          reg.definePartialInstance(IAgentToolResultTruncationService, {
            truncateForModel: (input) => Promise.resolve(input.result),
          });
          reg.definePartialInstance(ISessionExternalHooksService, {
            takeSessionStartContext: () => 'pending session context',
          });
          reg.definePartialInstance(IAgentPermissionGate, {});
          reg.definePartialInstance(IAgentFullCompactionService, {
            hooks: createHooks(['onWillCompact']),
          });
          reg.definePartialInstance(IAgentTaskService, {});
          reg.definePartialInstance(IEventDispatcher, {
            hooks: { onDidRestore: new OrderedHookSlot() },
            dispatch: () => Promise.resolve(),
          } as unknown as IEventDispatcher);
        },
      });
      ix.set(IExternalHooksRunnerService, stubHookRunner({}));
      ix.set(IAgentExternalHooksService, new SyncDescriptor(AgentExternalHooksService));
      ix.get(IAgentExternalHooksService);

      expect(reminded).toHaveLength(1);
      const serialized = JSON.stringify(reminded[0]);
      expect(serialized).toContain('pending session context');
      expect(serialized).toContain('session_start_hook');
    } finally {
      ix?.dispose();
      disposables.dispose();
    }
  });

  it('translates turn.started, prompt.queued, and task.started bus events into hooks', async () => {
    const disposables = new DisposableStore();
    let ix: TestInstantiationService | undefined;
    try {
      let effectiveCwd = '/tmp';
      const fired: Array<{
        event: string;
        matcherValue?: unknown;
        cwd?: string;
        inputData?: unknown;
      }> = [];
      const hookEngine = {
        trigger: async () => [],
        triggerBlock: async () => undefined,
        fireAndForgetTrigger: async (
          event: string,
          args: { matcherValue?: unknown; cwd?: string; inputData?: unknown },
        ) => {
          fired.push({
            event,
            matcherValue: args.matcherValue,
            cwd: args.cwd,
            inputData: args.inputData,
          });
          return [];
        },
      };

      ix = createServices(disposables, {
        strict: true,
        additionalServices: (reg) => {
          registerStateServices(reg);
          registerTestAgentWireServices(reg, 'wire/external-hooks');
          reg.defineInstance(IBootstrapService, { ...stubBootstrap(), cwd: '/launch-dir' });
          reg.defineInstance(ISessionContext, stubSessionContext());
          reg.defineInstance(ISessionMetadata, stubSessionMetadata('My Session', () => effectiveCwd));
          reg.definePartialInstance(IConfigService, {});
          reg.definePartialInstance(IPluginService, {});
          reg.defineInstance(IAgentContextMemoryService, stubContextMemory());
          reg.defineInstance(IAgentLoopService, stubLoopWithHooks());
          registerAgentEventBus(reg);
          reg.defineInstance(IAgentToolExecutorService, stubToolExecutor());
          reg.definePartialInstance(IAgentToolResultTruncationService, {
            truncateForModel: (input) => Promise.resolve(input.result),
          });
          reg.definePartialInstance(ISessionExternalHooksService, {
            takeSessionStartContext: () => undefined,
          });
          reg.definePartialInstance(IAgentPermissionGate, {});
          reg.definePartialInstance(IAgentFullCompactionService, {
            hooks: createHooks(['onWillCompact']),
          });
          reg.definePartialInstance(IAgentTaskService, {});
        },
      });
      activateAgentEventBus(ix);
      ix.set(IExternalHooksRunnerService, stubHookRunner(hookEngine));
      ix.set(IAgentExternalHooksService, new SyncDescriptor(AgentExternalHooksService));
      ix.get(IAgentExternalHooksService);
      const eventBus = ix.get(IEventBus);
      await flushMicrotasks();

      eventBus.publish(
        new TurnStarted({
          agentId: 'main',
          turnId: 3,
          origin: { kind: 'system_trigger', name: 'goal' },
        }),
      );
      eventBus.publish(
        new TurnStarted({
          agentId: 'main',
          turnId: 4,
          origin: { kind: 'user' },
          prompt: 'user text',
        }),
      );
      const queuedContent = [{ type: 'text' as const, text: 'later' }];
      eventBus.publish(
        new PromptQueued({
          agentId: 'main',
          promptId: 'p1',
          content: queuedContent,
          queueLength: 2,
        }),
      );
      eventBus.publish(
        new TaskStarted({
          agentId: 'main',
          info: {
            taskId: 'task-1',
            kind: 'process',
            description: 'npm test',
            status: 'running',
            startedAt: 123,
          } as unknown as AgentTaskInfo,
        }),
      );
      await flushMicrotasks();

      expect(fired).toEqual([
        {
          event: 'TurnStarted',
          matcherValue: 'system_trigger',
          cwd: '/tmp',
          inputData: {
            sessionTitle: 'My Session',
            turnId: 3,
            originKind: 'system_trigger',
            originName: 'goal',
            prompt: undefined,
          },
        },
        {
          event: 'TurnStarted',
          matcherValue: 'user',
          cwd: '/tmp',
          inputData: {
            sessionTitle: 'My Session',
            turnId: 4,
            originKind: 'user',
            originName: undefined,
            prompt: 'user text',
          },
        },
        {
          event: 'UserPromptQueued',
          matcherValue: queuedContent,
          cwd: '/tmp',
          inputData: {
            sessionTitle: 'My Session',
            promptId: 'p1',
            prompt: queuedContent,
            queueLength: 2,
          },
        },
        {
          event: 'TaskStarted',
          matcherValue: 'process',
          cwd: '/tmp',
          inputData: {
            sessionTitle: 'My Session',
            taskId: 'task-1',
            kind: 'process',
            description: 'npm test',
            status: 'running',
            detached: undefined,
            startedAt: 123,
          },
        },
      ]);

      effectiveCwd = '/promoted';
      eventBus.publish(
        new TurnStarted({
          agentId: 'main',
          turnId: 5,
          origin: { kind: 'user' },
        }),
      );
      await flushMicrotasks();
      expect(fired.at(-1)).toMatchObject({
        event: 'TurnStarted',
        matcherValue: 'user',
        cwd: '/promoted',
      });
    } finally {
      ix?.dispose();
      disposables.dispose();
    }
  });

  it('fires SessionHeartbeat on the interval when the event is configured', async () => {
    const timers = createFakeHostTimers();
    const disposables = new DisposableStore();
    let ix: TestInstantiationService | undefined;
    try {
      const fired: string[] = [];
      const hookEngine = {
        trigger: async () => [],
        triggerBlock: async () => undefined,
        fireAndForgetTrigger: async (event: string) => {
          fired.push(event);
          return [];
        },
        hasHooksFor: (event: string) => event === 'SessionHeartbeat',
      };

      ix = createServices(disposables, {
        strict: true,
        additionalServices: (reg) => {
          registerStateServices(reg);
          reg.defineInstance(IHostTimers, timers);
          reg.defineInstance(ISessionContext, stubSessionContext());
          reg.definePartialInstance(ISessionManager, stubSessionLifecycle().service);
          reg.defineInstance(ISessionMetadata, stubSessionMetadata());
          reg.defineInstance(ISessionAgentProfileCatalog, stubProfileCatalog());
          reg.defineInstance(IModelService, stubModelService());
          reg.definePartialInstance(IAgentLifecycleService, { handleOf: () => undefined });
          reg.definePartialInstance(ISessionSubagentService, {
            hooks: createHooks<AgentTaskHooks, keyof AgentTaskHooks>(['onWillStartAgentTask']),
            onDidStopAgentTask: Event.None as Event<AgentTaskStopHookContext>,
          });
        },
      });
      ix.set(IExternalHooksRunnerService, stubHookRunner(hookEngine));
      ix.set(ISessionExternalHooksService, new SyncDescriptor(SessionExternalHooksService));
      ix.get(ISessionExternalHooksService);

      await advanceHostTime(timers, 60_000);
      expect(fired).toEqual(['SessionHeartbeat']);
      await advanceHostTime(timers, 60_000);
      expect(fired).toEqual(['SessionHeartbeat', 'SessionHeartbeat']);
    } finally {
      ix?.dispose();
      disposables.dispose();
    }
  });

  it('skips SessionHeartbeat ticks when no hook is registered for the event', async () => {
    const timers = createFakeHostTimers();
    const disposables = new DisposableStore();
    let ix: TestInstantiationService | undefined;
    try {
      const fired: string[] = [];
      const hookEngine = {
        trigger: async () => [],
        triggerBlock: async () => undefined,
        fireAndForgetTrigger: async (event: string) => {
          fired.push(event);
          return [];
        },
      };

      ix = createServices(disposables, {
        strict: true,
        additionalServices: (reg) => {
          registerStateServices(reg);
          reg.defineInstance(IHostTimers, timers);
          reg.defineInstance(ISessionContext, stubSessionContext());
          reg.definePartialInstance(ISessionManager, stubSessionLifecycle().service);
          reg.defineInstance(ISessionMetadata, stubSessionMetadata());
          reg.defineInstance(ISessionAgentProfileCatalog, stubProfileCatalog());
          reg.defineInstance(IModelService, stubModelService());
          reg.definePartialInstance(IAgentLifecycleService, { handleOf: () => undefined });
          reg.definePartialInstance(ISessionSubagentService, {
            hooks: createHooks<AgentTaskHooks, keyof AgentTaskHooks>(['onWillStartAgentTask']),
            onDidStopAgentTask: Event.None as Event<AgentTaskStopHookContext>,
          });
        },
      });
      ix.set(IExternalHooksRunnerService, stubHookRunner(hookEngine));
      ix.set(ISessionExternalHooksService, new SyncDescriptor(SessionExternalHooksService));
      ix.get(ISessionExternalHooksService);

      await advanceHostTime(timers, 180_000);
      expect(fired).toEqual([]);
    } finally {
      ix?.dispose();
      disposables.dispose();
    }
  });

  it('arms and disarms SessionHeartbeat when the hook index reloads', async () => {
    const timers = createFakeHostTimers();
    const disposables = new DisposableStore();
    let ix: TestInstantiationService | undefined;
    try {
      const fired: string[] = [];
      const reloadEmitter = disposables.add(new Emitter<void>());
      let heartbeatEnabled = false;
      const hookEngine = {
        trigger: async () => [],
        triggerBlock: async () => undefined,
        fireAndForgetTrigger: async (event: string) => {
          fired.push(event);
          return [];
        },
        hasHooksFor: (event: string) => heartbeatEnabled && event === 'SessionHeartbeat',
        onDidReload: reloadEmitter.event,
      };

      ix = createServices(disposables, {
        strict: true,
        additionalServices: (reg) => {
          registerStateServices(reg);
          reg.defineInstance(IHostTimers, timers);
          reg.defineInstance(ISessionContext, stubSessionContext());
          reg.definePartialInstance(ISessionManager, stubSessionLifecycle().service);
          reg.defineInstance(ISessionMetadata, stubSessionMetadata());
          reg.defineInstance(ISessionAgentProfileCatalog, stubProfileCatalog());
          reg.defineInstance(IModelService, stubModelService());
          reg.definePartialInstance(IAgentLifecycleService, { handleOf: () => undefined });
          reg.definePartialInstance(ISessionSubagentService, {
            hooks: createHooks<AgentTaskHooks, keyof AgentTaskHooks>(['onWillStartAgentTask']),
            onDidStopAgentTask: Event.None as Event<AgentTaskStopHookContext>,
          });
        },
      });
      ix.set(IExternalHooksRunnerService, stubHookRunner(hookEngine));
      ix.set(ISessionExternalHooksService, new SyncDescriptor(SessionExternalHooksService));
      ix.get(ISessionExternalHooksService);

      await advanceHostTime(timers, 120_000);
      expect(fired).toEqual([]);

      heartbeatEnabled = true;
      reloadEmitter.fire();
      await advanceHostTime(timers, 60_000);
      expect(fired).toEqual(['SessionHeartbeat']);

      heartbeatEnabled = false;
      reloadEmitter.fire();
      await advanceHostTime(timers, 120_000);
      expect(fired).toEqual(['SessionHeartbeat']);
    } finally {
      ix?.dispose();
      disposables.dispose();
    }
  });
});

describe('AgentExternalHooksService fire-and-forget', () => {
  it('reports a failing hook-failure dispatch instead of letting the rejection escape', async () => {
    const hookErrorEmitter = new Emitter<HookExecutionError>();
    const runner = stubHookRunner({ onDidHookError: hookErrorEmitter.event } as unknown);
    const hookSlot = { register: () => ({ dispose: () => undefined }) };
    const unit = {
      registerHook: () => ({ dispose: () => undefined }),
      hooks: {
        onDidExecuteTool: hookSlot,
        onBeforeSubmitPrompt: hookSlot,
        onDidFinishStep: hookSlot,
        onWillCompact: hookSlot,
        onWillBeginStep: hookSlot,
      },
    };
    const service = new AgentExternalHooksService(
      runner,
      stubContextMemory(),
      { subscribe: () => ({ dispose: () => undefined }) } as unknown as IEventBus,
      {
        invokeFunction: (fn: (accessor: { get: (id: unknown) => unknown }) => unknown) =>
          fn({ get: () => unit }),
      } as unknown as IInstantiationService,
      { sessionId: 'session-1' } as unknown as ISessionContext,
      stubSessionMetadata(),
      { agentId: MAIN_AGENT_ID } as unknown as IAgentScopeContext,
      {
        dispatch: () => Promise.reject(new Error('dispatch failed')),
      } as unknown as IEventDispatcher,
      {
        truncateForModel: (input: { result: unknown }) => Promise.resolve(input.result),
      } as unknown as IAgentToolResultTruncationService,
      stubAgentWire(),
      {
        _serviceBrand: undefined,
        takeSessionStartContext: () => undefined,
      },
    );

    const reported: unknown[] = [];
    setUnexpectedErrorHandler((error) => {
      reported.push(error);
    });
    try {
      hookErrorEmitter.fire({ event: 'Stop', sessionId: 'session-1', message: 'boom' });
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(reported).toHaveLength(1);
      expect((reported[0] as Error).message).toBe('dispatch failed');
    } finally {
      resetUnexpectedErrorHandler();
      service.dispose();
    }
  });

  it('forwards WorkspaceFilesChanged notifications with activeModes context', async () => {
    const fired: Array<{
      readonly event: string;
      readonly matcherValue: unknown;
      readonly inputData: Record<string, unknown>;
    }> = [];
    const runner = stubHookRunner({
      fireAndForgetTrigger: (
        event: string,
        opts?: { readonly matcherValue?: unknown; readonly inputData?: Record<string, unknown> },
      ) => {
        fired.push({
          event,
          matcherValue: opts?.matcherValue,
          inputData: opts?.inputData ?? {},
        });
        return Promise.resolve([]);
      },
    } as unknown);
    const sessionBus = new EventBusService();
    const hookSlot = { register: () => ({ dispose: () => undefined }) };
    const unit = {
      registerHook: () => ({ dispose: () => undefined }),
      hooks: {
        onDidExecuteTool: hookSlot,
        onBeforeSubmitPrompt: hookSlot,
        onDidFinishStep: hookSlot,
        onWillCompact: hookSlot,
        onWillBeginStep: hookSlot,
      },
    };
    const services = new Map<unknown, unknown>([
      [ISessionEventBus, sessionBus],
      [IAgentModeMutexService, { activeModes: () => ['plan', 'swarm'] }],
    ]);
    const service = new AgentExternalHooksService(
      runner,
      stubContextMemory(),
      { subscribe: () => ({ dispose: () => undefined }) } as unknown as IEventBus,
      {
        invokeFunction: (fn: (accessor: { get: (id: unknown) => unknown }) => unknown) =>
          fn({ get: (id: unknown) => services.get(id) ?? unit }),
      } as unknown as IInstantiationService,
      { sessionId: 'session-1' } as unknown as ISessionContext,
      stubSessionMetadata(),
      { agentId: MAIN_AGENT_ID } as unknown as IAgentScopeContext,
      { dispatch: () => Promise.resolve() } as unknown as IEventDispatcher,
      {
        truncateForModel: (input: { result: unknown }) => Promise.resolve(input.result),
      } as unknown as IAgentToolResultTruncationService,
      stubAgentWire(),
      {
        _serviceBrand: undefined,
        takeSessionStartContext: () => undefined,
      },
    );

    try {
      sessionBus.publish(
        new WorkspaceFilesChanged({
          kind: 'merge',
          workspaceRoot: '/repo',
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(fired).toEqual([
        {
          event: 'Notification',
          matcherValue: 'workspace_merge',
          inputData: {
            sessionTitle: undefined,
            activeModes: ['plan', 'swarm'],
            sink: 'workspace',
            notificationType: 'workspace_merge',
            kind: 'merge',
            workspaceRoot: '/repo',
          },
        },
      ]);
    } finally {
      service.dispose();
      sessionBus.dispose();
    }
  });
});

function sessionScopeOf(base: string): (subKey?: string) => string {
  return (subKey) => (subKey === undefined || subKey === '' ? base : `${base}/${subKey}`);
}
