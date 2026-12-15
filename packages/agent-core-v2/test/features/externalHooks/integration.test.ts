import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { nodeShellCommand } from '@moonshot-ai/testkit/fixtures';
import { describe, expect, it, test as base, vi } from 'vitest';
import { call, finishWith, held, reply, say } from '@moonshot-ai/testkit/model';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import type { ISessionScopeHandle, IAgentScopeHandle } from '#/_base/di/scope';
import {
  createServices,
  type ServiceRegistration,
  type TestInstantiationService,
} from '#/_base/di/test';
import { AsyncEmitter, Emitter, Event, type IWaitUntil } from '#/_base/event';
import { userCancellationReason } from '#/_base/utils/abort';
import { appendContext, stubContextMemory } from '../../agent/contextMemory/stubs';
import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import { HOOKS_SECTION } from '#/features/externalHooks/configSection';
import type { ConfigSectionChangedEvent } from '#/app/config/config';
import type { HookDef } from '#/features/externalHooks/internal/types';
import { HookDefSchema, hooksFromToml, hooksToToml } from '#/features/externalHooks/hookConfig';
import { IAgentExternalHooksService } from '#/features/externalHooks/agent/agentExternalHooks';
import {
  AgentExternalHooksService,
  HookResult,
} from '#/features/externalHooks/agent/agentExternalHooksService';
import { IAgentFullCompactionService } from '#/agent/fullCompaction/fullCompaction';
import {
  IAgentScopeContext,
  makeAgentScopeContext,
} from '#/agent/scopeContext/scopeContext';
import type { TurnOutcome } from '@moonshot-ai/core/loop/index';
import { CoreLoopEvent } from '#/agent/loop/coreLoopEvent';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentPermissionGate } from '#/agent/permissionGate/permissionGate';
import { PromptQueued } from '#/agent/prompt/promptEvents';
import { IAgentTaskService } from '#/agent/task/task';
import { TaskStarted } from '#/agent/task/taskOps';
import {
  PermissionApprovalRequested,
  PermissionApprovalResolved,
} from '#/agent/toolApproval/toolApprovalService';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { stubNativeTool } from '../../tools/fixtures/execute-tool';
import { IExternalHooksRunnerService } from '#/features/externalHooks/app/externalHooksRunner';
import { ExternalHooksRunnerService } from '#/features/externalHooks/app/externalHooksRunnerService';
import { makeHookRunner } from './runner-stub';
import type { AgentTaskInfo } from '#/agent/task/task';
import type { FullCompactionTask } from '#/agent/fullCompaction/fullCompaction';
import type { CompactionResult } from '#/agent/fullCompaction/types';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { IManagedPolicyService } from '#/app/managedPolicy/managedPolicy';
import { IEventBus, ISessionEventBus } from '#/app/event/eventBus';
import { AgentEventBusView, EventBusService } from '#/app/event/eventBusService';
import { IPluginService } from '#/app/plugin/plugin';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { IHostProcessService } from '#/os/interface/hostProcess';
import { HostProcessService } from '#/os/backends/node-local/hostProcessService';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import {
  type SessionCloseReason,
  type SessionCreatedEvent,
  type SessionCreateSource,
  type SessionWillCloseEvent,
} from '#/project/sessionLifecycle/sessionLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { IEventDispatcher } from '#/state/eventDispatcher';
import {
  type AgentTaskStartHookContext,
  type AgentTaskStopHookContext,
  ISessionSubagentService,
} from '#/session/subagent/subagent';
import { ISessionExternalHooksService } from '#/features/externalHooks/session/sessionExternalHooks';
import { SessionExternalHooksService } from '#/features/externalHooks/session/sessionExternalHooksService';
import {
  ISessionAgentProfileCatalog,
} from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalog';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';

import { openTestAgent, testkitAgentFixtures, useTestkitModel, type TestkitAgentFixtures } from '../../harness';
import { stubBootstrap } from '../../app/bootstrap/stubs';
import { registerLogServices } from '../../_base/log/stubs';
import { stubLoopHookRegistry, stubLoopWithHooks, stubToolExecutor } from '../../agent/loop/stubs';
import { runStepEnding } from '@moonshot-ai/core/hook/loop/run';
import { registerStateServices } from '../../state/stubs';
import { registerTestAgentWireServices, stubAgentWire } from '../../wire/stubs';
import { IWireService } from '#/wire/wire';
import { IAgentToolResultTruncationService } from '#/agent/toolResultTruncation/toolResultTruncation';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

function stdinScript(body: string): string {
  return nodeShellCommand([
    'let input = "";',
    'process.stdin.on("data", (chunk) => { input += chunk; });',
    'process.stdin.on("end", () => {',
    '  const parsed = input.length === 0 ? {} : JSON.parse(input);',
    body,
    '});',
  ].join('\n'));
}

async function runAfterStep(loop: IAgentLoopService, signal: AbortSignal): Promise<void> {
  await runStepEnding(
    stubLoopHookRegistry(loop).hook,
    { turnId: 0, step: 1, draft: { type: 'continue' }, messages: loop.rawHistory() },
    signal,
  );
}

function stubCompactionListeners() {
  const listeners = new Set<(task: FullCompactionTask) => void | Promise<void>>();
  return {
    onWillCompact: (listener: (task: FullCompactionTask) => void | Promise<void>) => {
      listeners.add(listener);
      return { dispose: () => { listeners.delete(listener); } };
    },
    runWillCompact: async (task: FullCompactionTask) => {
      await Promise.all([...listeners].map(async (listener) => listener(task)));
    },
  };
}

function stubSubagentStartListeners(onDidStopAgentTask: ISessionSubagentService['onDidStopAgentTask']) {
  const listeners = new Set<(context: AgentTaskStartHookContext) => void | Promise<void>>();
  return {
    onWillStartAgentTask: (listener: (context: AgentTaskStartHookContext) => void | Promise<void>) => {
      listeners.add(listener);
      return { dispose: () => { listeners.delete(listener); } };
    },
    runWillStartAgentTask: async (context: AgentTaskStartHookContext) => {
      await Promise.all([...listeners].map(async (listener) => listener(context)));
    },
    onDidStopAgentTask,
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
      'trigger' | 'triggerBlock' | 'fireAndForgetTrigger' | 'hasHooksFor' | 'onDidHookError'
    >
  >;
  return {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    settled: async () => {},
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

function stubModelService(model = 'kimi-test'): IProviderCatalogService {
  return {
    _serviceBrand: undefined,
    getDefaultModelId: () => model,
  } as unknown as IProviderCatalogService;
}

function hookLogPath(): string {
  return join(mkdtempSync(join(tmpdir(), 'session-external-hooks-')), 'events.jsonl');
}

function appendHookLogCommand(path: string): string {
  return stdinScript([
    'const fs = require("node:fs");',
    'fs.appendFileSync(',
    `  ${JSON.stringify(path)},`,
    '  JSON.stringify({',
    '    event: parsed.hook_event_name,',
    '    source: parsed.source,',
    '    reason: parsed.reason,',
    '    sessionId: parsed.session_id,',
    '    cwd: parsed.cwd,',
    '  }) + "\\n",',
    ');',
  ].join('\n'));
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

function registerHookTestServices(reg: ServiceRegistration, cwd = '/tmp'): void {
  registerStateServices(reg);
  reg.defineInstance(IBootstrapService, stubBootstrap());
  reg.defineInstance(ISessionMetadata, stubSessionMetadata(undefined, cwd));
  reg.definePartialInstance(IConfigService, {});
  reg.definePartialInstance(IPluginService, {});
  reg.definePartialInstance(IManagedPolicyService, {});
  reg.defineInstance(IAgentLoopService, stubContextMemory());
  registerAgentEventBus(reg);
  reg.defineInstance(IAgentToolExecutorService, stubToolExecutor());
  reg.defineInstance(IWireService, stubAgentWire());
  reg.definePartialInstance(IAgentToolResultTruncationService, {
    truncateForModel: (input) => Promise.resolve(input.result),
  });
  reg.definePartialInstance(ISessionExternalHooksService, {
    takeSessionStartContext: () => undefined,
  });
  reg.definePartialInstance(IAgentPermissionGate, {});
  reg.definePartialInstance(IAgentTaskService, {});
}

function activateAgentEventBus(ix: TestInstantiationService): IEventBus {
  const agent = ix.get(IAgentScopeContext).agentContext;
  ix.get(ISessionEventBus).activateAgent(agent);
  return ix.get(IEventBus);
}

function publishCoreTurnStarted(
  eventBus: IEventBus,
  turnId: number,
  origin: PromptOrigin,
  prompt?: string,
): void {
  eventBus.publish(
    new CoreLoopEvent({
      agentId: 'main',
      event: {
        type: 'turn.started',
        turnId,
        trigger: 'normal',
        message: {
          role: 'user',
          content: prompt === undefined ? [] : [{ type: 'text', text: prompt }],
          attributes: { origin },
        },
      },
    }),
  );
  eventBus.publish(
    new CoreLoopEvent({
      agentId: 'main',
      event: { type: 'step.started', turnId, step: 1, stepId: `step-${String(turnId)}` },
    }),
  );
}

function publishCoreTurnEnded(eventBus: IEventBus, turnId: number, outcome: TurnOutcome): void {
  eventBus.publish(
    new CoreLoopEvent({
      agentId: 'main',
      event: { type: 'step.started', turnId, step: 1, stepId: `step-${String(turnId)}` },
    }),
  );
  eventBus.publish(new CoreLoopEvent({ agentId: 'main', event: { type: 'turn.ended', turnId, outcome } }));
}

describe('IExternalHooksRunnerService integration', () => {
  const model = useTestkitModel();
  it('blocks a dangerous Bash command and allows a safe one via a PreToolUse script hook', async () => {
    const engine = makeHookRunner([
      {
        event: 'PreToolUse',
        matcher: 'Bash',
        command: stdinScript([
          'const command = parsed.tool_input?.command ?? "";',
          'if (String(command).includes("rm -rf")) {',
          '  process.stderr.write("Blocked: rm -rf");',
          '  process.exit(2);',
          '}',
        ].join('\n')),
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
      type ValidatingHook = Parameters<IAgentToolExecutorService['registerArgumentRewriter']>[0];
      let validating: ValidatingHook | undefined;
      const toolExecutor = stubToolExecutor();

      ix = createServices(disposables, {
        strict: true,
        additionalServices: (reg) => {
          registerStateServices(reg);
          registerLogServices(reg);
          reg.defineInstance(IBootstrapService, stubBootstrap());
          reg.defineInstance(ISessionContext, stubSessionContext());
          reg.defineInstance(ISessionMetadata, stubSessionMetadata());
          reg.definePartialInstance(IConfigService, {
            ready: Promise.resolve(),
            onDidSectionChange: sectionChanges.event,
            get: (<T = unknown,>(domain: string): T =>
              (domain === HOOKS_SECTION ? hooks : undefined) as T) as IConfigService['get'],
          });
          reg.definePartialInstance(IPluginService, {
            enabledManagedHooks: async () => [],
            enabledHooks: async () => {
              if (!blockReload) return [];
              await new Promise<void>((resolve) => gates.push(resolve));
              return [];
            },
            onDidReload: Event.None as IPluginService['onDidReload'],
          });
          reg.definePartialInstance(IManagedPolicyService, {});
          reg.defineInstance(IAgentLoopService, stubLoopWithHooks());
          registerAgentEventBus(reg);
          reg.defineInstance(IAgentToolExecutorService, {
            ...toolExecutor,
            registerArgumentRewriter: (hook: ValidatingHook) => {
              validating = hook;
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
            ...stubCompactionListeners(),
          });
          reg.definePartialInstance(IAgentTaskService, {});
          reg.define(IHostProcessService, HostProcessService);
          reg.defineInstance(IWireService, stubAgentWire());
          reg.defineInstance(IEventDispatcher, {
            _serviceBrand: undefined,
            dispatch: async () => {},
          } as unknown as IEventDispatcher);
        },
      });
      activateAgentEventBus(ix);
      ix.stub(ITelemetryService, { track2: () => {} });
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
          command: nodeShellCommand('process.stderr.write("blocked-by-new-hook"); process.exit(2);'),
          timeout: 5,
        },
      ];
      sectionChanges.fire({
        domain: HOOKS_SECTION,
        source: 'set',
        value: hooks,
        previousValue: [],
      });
      await vi.waitFor(() => expect(gates).toHaveLength(1));
      expect(runner.hasHooksFor('PreToolUse')).toBe(false);

      let settled = false;
      const decisionPromise = Promise.resolve(
        validating!({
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

      gates.shift()!();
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
        command: nodeShellCommand(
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

  it('defers Stop until a scheduled turn-boundary compaction finishes when no prompts remain queued', async () => {
    const stopInputs: Array<Record<string, unknown>> = [];
    const stops = new Emitter<number>();
    const ctx = await openTestAgent({
      model: model(),
      hookEngine: {
        trigger: async () => [],
        fireAndForgetTrigger: async () => [],
        hasHooksFor: (event: string) => event === 'Stop',
        triggerBlock: async (event: string, args?: { inputData?: unknown }) => {
          if (event !== 'Stop') return undefined;
          stopInputs.push(args?.inputData as Record<string, unknown>);
          stops.fire(stopInputs.length);
          return undefined;
        },
      },
    });
    const loop = ctx.get(IAgentLoopService);
    const compaction = ctx.get(IAgentFullCompactionService);
    try {
      model().script(held('hold-stop-turn', say('Turn reply.')));
      model().lane('compaction').script(held('hold-stop-compact', say('Compacted summary.')));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Run then compact' }], promptId: 'p_turn' });
      await model().hold('hold-stop-turn').reached();
      expect(compaction.submitManual({ promptId: 'p_compact' })).toEqual({ promptId: 'p_compact', acceptedAs: 'queue' });

      model().hold('hold-stop-turn').release();
      await model().hold('hold-stop-compact').reached();
      expect(stopInputs).toEqual([]);

      const stopped = new Promise<number>((resolve) => {
        Event.once(stops.event)(resolve);
      });
      model().hold('hold-stop-compact').release();
      await stopped;
      await loop.settled();

      expect(stopInputs).toHaveLength(1);
      expect(stopInputs[0]).toMatchObject({ responseText: 'Turn reply.', stopHookActive: false });
    } finally {
      model().hold('hold-stop-turn').release();
      model().hold('hold-stop-compact').release();
    }
  });

  it('runs external Stop after TurnEnded with final step facts and limits continuation reentry', async () => {
    const stopInputs: Array<Record<string, unknown>> = [];
    const stopStates: string[] = [];
    const stops = new Emitter<number>();
    const ctx = await openTestAgent({
      model: model(),
      hookEngine: {
        trigger: async () => [],
        fireAndForgetTrigger: async () => [],
        hasHooksFor: (event: string) => event === 'Stop',
        triggerBlock: async (event: string, args?: { inputData?: unknown }) => {
          if (event !== 'Stop') return undefined;
          stopStates.push(loop.snapshot().state);
          const inputData = args?.inputData as Record<string, unknown>;
          stopInputs.push(inputData);
          stops.fire(stopInputs.length);
          const active = inputData?.['stop_hook_active'] === true;
          return stopInputs.length === 1 || active
            ? { block: true, reason: 'continue once from Stop' }
            : undefined;
        },
      },
    });
    const loop = ctx.get(IAgentLoopService);
    try {
      model().script(finishWith('filtered', say('filtered')));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'filtered turn' }] });
      await ctx.untilTurnEnd();
      await loop.settled();
      expect(stopInputs).toEqual([]);

      const lookupCall = call('Lookup', { query: 'moon' }, { id: 'call_lookup', invalid: true });
      const lookupTool = stubNativeTool<{ query: string }>({
        name: 'Lookup',
        description: 'Look up a short test value.',
        parameters: {
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
          additionalProperties: false,
        },
        execute: () => ({ output: 'lookup-result' }),
      });
      loop.update({ activeToolNames: ['Lookup'] });
      ctx.get(IAgentToolRegistryService).register(lookupTool);
      model().script(
        reply(say('I will look it up.'), lookupCall),
        say('First final answer.'),
        say('Continued answer.'),
        say('Next ordinary answer.'),
      );

      const continuedStop = new Promise<number>((resolve) => {
        Event.once(Event.filter(stops.event, (count) => count === 2))(resolve);
      });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'first ordinary turn' }] });
      await ctx.untilApproval(true);
      await model().waitForRequest((request) => request.index === 3);
      expect(model().requests()).toHaveLength(4);
      await continuedStop;
      await loop.settled();

      expect(stopStates).toEqual(['idle', 'idle']);
      expect(stopInputs).toHaveLength(2);
      expect(stopInputs[0]).toMatchObject({
        turnId: 1,
        step: 2,
        firstStepOfTurn: false,
        finishReason: 'completed',
        usage: expect.objectContaining({ output: expect.any(Number) }),
        responseText: 'First final answer.',
        stopHookActive: false,
      });
      expect(
        stopInputs[0]?.['transcriptPath'] === null ||
          typeof stopInputs[0]?.['transcriptPath'] === 'string',
      ).toBe(true);
      expect(stopInputs[1]).toMatchObject({
        turnId: 2,
        responseText: 'Continued answer.',
        stopHookActive: true,
      });
      expect(model().requests()).toHaveLength(4);
      expect(ctx.contextData().history).toContainEqual(
        expect.objectContaining({
          role: 'user',
          content: [{ type: 'text', text: 'continue once from Stop' }],
          origin: { kind: 'system_trigger', name: 'stop_hook' },
        }),
      );
      const continuations = ctx.contextData().history.filter(
        (message) => message.origin?.kind === 'system_trigger' && message.origin.name === 'stop_hook',
      );
      expect(continuations).toHaveLength(1);

      const nextStop = new Promise<number>((resolve) => {
        Event.once(Event.filter(stops.event, (count) => count === 3))(resolve);
      });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'next ordinary turn' }] });
      await model().waitForRequest((request) => request.index === 4);
      expect(model().requests()).toHaveLength(5);
      await nextStop;
      await loop.settled();

      expect(stopInputs).toHaveLength(3);
      expect(stopInputs[2]).toMatchObject({
        turnId: 3,
        step: 1,
        firstStepOfTurn: true,
        finishReason: 'completed',
        responseText: 'Next ordinary answer.',
        stopHookActive: false,
      });
      expect(stopStates).toEqual(['idle', 'idle', 'idle']);
      expect(model().requests()).toHaveLength(5);

      loop.addLoopHook({
        id: 'test-queued-notify',
        point: 'step.stopping',
        blocking: false,
        hook: (hookCtx) => {
          if (hookCtx.turnId !== 4) return;
          loop.notify({
            message: {
              role: 'user',
              content: [{ type: 'text', text: 'queued follow-up turn' }],
              origin: { kind: 'user' },
            },
          });
        },
      });
      model().script(say('Queued source answer.'), say('Queued follow-up answer.'));
      const queuedStop = new Promise<number>((resolve) => {
        Event.once(Event.filter(stops.event, (count) => count === 4))(resolve);
      });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'queued source turn' }] });
      await model().waitForRequest((request) => request.index === 6);
      expect(model().requests()).toHaveLength(7);
      await queuedStop;
      await loop.settled();

      expect(stopInputs).toHaveLength(4);
      expect(stopInputs[3]).toMatchObject({ turnId: 5, step: 1 });
      expect(stopStates).toEqual(['idle', 'idle', 'idle', 'idle']);
    } finally {
      await ctx.dispose();
      stops.dispose();
    }
  });

  it('keeps a pending Stop hook and its blocking continuation inside settled()', async () => {
    let releaseStop: (() => void) | undefined;
    const stopGate = new Promise<void>((resolve) => {
      releaseStop = resolve;
    });
    let stopCalls = 0;
    const ctx = await openTestAgent({
      model: model(),
      hookEngine: {
        trigger: async () => [],
        fireAndForgetTrigger: async () => [],
        hasHooksFor: (event: string) => event === 'Stop',
        triggerBlock: async (event: string) => {
          if (event !== 'Stop') return undefined;
          stopCalls += 1;
          if (stopCalls === 1) await stopGate;
          return stopCalls === 1 ? { block: true, reason: 'continue from Stop' } : undefined;
        },
      },
    });
    const loop = ctx.get(IAgentLoopService);
    try {
      model().script(say('answer'), say('continued answer'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'ordinary turn' }] });
      await vi.waitFor(() => {
        expect(stopCalls).toBe(1);
      });
      let settled = false;
      const settling = loop.settled().then(() => {
        settled = true;
      });
      for (let tick = 0; tick < 5; tick += 1) await flushMicrotasks();
      expect(settled).toBe(false);
      releaseStop?.();
      await settling;
      expect(stopCalls).toBe(2);
      expect(model().requests()).toHaveLength(2);
      expect(ctx.contextData().history).toContainEqual(
        expect.objectContaining({
          role: 'assistant',
          content: [{ type: 'text', text: 'continued answer' }],
        }),
      );
    } finally {
      releaseStop?.();
      await ctx.dispose();
    }
  });

  it('waits for a pending Stop hook and its blocking continuation before close()', async () => {
    let releaseStop: (() => void) | undefined;
    const stopGate = new Promise<void>((resolve) => {
      releaseStop = resolve;
    });
    let stopCalls = 0;
    const ctx = await openTestAgent({
      model: model(),
      hookEngine: {
        trigger: async () => [],
        fireAndForgetTrigger: async () => [],
        hasHooksFor: (event: string) => event === 'Stop',
        triggerBlock: async (event: string) => {
          if (event !== 'Stop') return undefined;
          stopCalls += 1;
          if (stopCalls === 1) await stopGate;
          return stopCalls === 1 ? { block: true, reason: 'continue from Stop before close' } : undefined;
        },
      },
    });
    const loop = ctx.get(IAgentLoopService);
    ctx.skipResumeCheck('closes the loop under test before teardown');
    try {
      model().script(say('answer'), say('continued answer before close'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'ordinary turn' }] });
      await vi.waitFor(() => {
        expect(stopCalls).toBe(1);
      });
      let closed = false;
      const closing = loop.close().then(() => {
        closed = true;
      });
      for (let tick = 0; tick < 5; tick += 1) await flushMicrotasks();
      expect(closed).toBe(false);
      releaseStop?.();
      await closing;
      expect(closed).toBe(true);
      expect(model().requests()).toHaveLength(2);
      expect(ctx.contextData().history).toContainEqual(
        expect.objectContaining({
          role: 'assistant',
          content: [{ type: 'text', text: 'continued answer before close' }],
        }),
      );
    } finally {
      releaseStop?.();
      await loop.close();
      await ctx.dispose();
    }
  });

  it('interrupts a pending Stop hook on cancel() without launching a continuation or blocking later turns', async () => {
    const signals: AbortSignal[] = [];
    let stopCalls = 0;
    const ctx = await openTestAgent({
      model: model(),
      hookEngine: {
        trigger: async () => [],
        fireAndForgetTrigger: async () => [],
        hasHooksFor: (event: string) => event === 'Stop',
        triggerBlock: async (event: string, args?: { signal?: AbortSignal }) => {
          if (event !== 'Stop') return undefined;
          stopCalls += 1;
          const signal = args?.signal;
          if (signal !== undefined) signals.push(signal);
          if (stopCalls !== 1) return undefined;
          await new Promise<void>((resolve) => {
            if (signal?.aborted === true) {
              resolve();
              return;
            }
            signal?.addEventListener('abort', () => resolve(), { once: true });
          });
          return { block: true, reason: 'continue from Stop' };
        },
      },
    });
    const loop = ctx.get(IAgentLoopService);
    try {
      model().script(say('first answer'), say('second answer'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'first turn' }] });
      await vi.waitFor(() => {
        expect(stopCalls).toBe(1);
      });
      let settled = false;
      const settling = loop.settled().then(() => {
        settled = true;
      });
      expect(loop.cancel(undefined, userCancellationReason(), { continue: false })).toBe(true);
      expect(signals[0]?.aborted).toBe(true);
      await settling;
      expect(settled).toBe(true);
      expect(model().requests()).toHaveLength(1);

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'second turn' }] });
      await loop.settled();
      expect(stopCalls).toBe(2);
      expect(model().requests()).toHaveLength(2);
      expect(
        ctx.contextData().history.filter(
          (message) => message.origin?.kind === 'system_trigger' && message.origin.name === 'stop_hook',
        ),
      ).toHaveLength(0);
    } finally {
      await ctx.dispose();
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
          reg.defineInstance(IAgentLoopService, stubContextMemory());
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
            ...stubCompactionListeners(),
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
          reg.defineInstance(ISessionContext, {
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
          });
          reg.definePartialInstance(ISessionManager, stubSessionLifecycle().service);
          reg.defineInstance(ISessionMetadata, stubSessionMetadata());
          reg.defineInstance(ISessionAgentProfileCatalog, stubProfileCatalog());
          reg.defineInstance(IProviderCatalogService, stubModelService());
          reg.definePartialInstance(IAgentLifecycleService, { handleOf: () => undefined });
          reg.definePartialInstance(ISessionSubagentService, {
            ...stubSubagentStartListeners(stopAgentTask.event),
          });
        },
      });
      ix.set(IExternalHooksRunnerService, stubHookRunner(hookEngine));
      ix.set(ISessionExternalHooksService, new SyncDescriptor(SessionExternalHooksService));

      ix.get(ISessionExternalHooksService);
      const subagents = ix.get(ISessionSubagentService);

      await subagents.runWillStartAgentTask({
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
          registerLogServices(reg);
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
                    command: nodeShellCommand('process.stderr.write("loaded stop hook"); process.exit(2);'),
                    timeout: 5,
                  },
                ]
                : undefined) as T,
          });
          reg.definePartialInstance(IPluginService, {
            enabledHooks: async () => [],
            enabledManagedHooks: async () => [],
            onDidReload: Event.None as IPluginService['onDidReload'],
          });
          reg.definePartialInstance(IManagedPolicyService, {});
          reg.defineInstance(IAgentLoopService, context);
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
            ...stubCompactionListeners(),
          });
          reg.definePartialInstance(IAgentTaskService, {});
          reg.define(IHostProcessService, HostProcessService);
          reg.defineInstance(IWireService, stubAgentWire());
          reg.defineInstance(IEventDispatcher, {
            _serviceBrand: undefined,
            dispatch: async () => {},
          } as unknown as IEventDispatcher);
        },
      });
      activateAgentEventBus(ix);
      ix.stub(ITelemetryService, { track2: () => {} });
      ix.set(IExternalHooksRunnerService, new SyncDescriptor(ExternalHooksRunnerService));
      ix.set(IAgentExternalHooksService, new SyncDescriptor(AgentExternalHooksService));
      ix.get(IAgentExternalHooksService);
      const eventBus = ix.get(IEventBus);

      await runAfterStep(loop, new AbortController().signal);
      publishCoreTurnEnded(eventBus, 0, { type: 'done' });
      await flushMicrotasks();
      expect(loop.snapshot().hasPendingRequests).toBe(false);

      resolveReady();
      await vi.waitFor(() => {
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
        command: nodeShellCommand('process.stdout.write("notified");'),
        timeout: 5,
      },
      {
        event: 'Notification',
        matcher: 'other_type',
        command: nodeShellCommand('process.stdout.write("other");'),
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

  it('runs multiple hooks for the same event in parallel and collects every result', async () => {
    const engine = makeHookRunner([
      {
        event: 'PostToolUse',
        matcher: 'Write',
        command: nodeShellCommand('process.stdout.write("hook1");'),
        timeout: 5,
      },
      {
        event: 'PostToolUse',
        matcher: 'Write',
        command: nodeShellCommand('process.stdout.write("hook2");'),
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
        command: nodeShellCommand('process.stdout.write("failure_caught");'),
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
        command: nodeShellCommand('process.stderr.write("no profanity"); process.exit(2);'),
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
        command: nodeShellCommand('process.stdout.write("error_logged");'),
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
        command: nodeShellCommand('process.stdout.write("goodbye");'),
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
          registerLogServices(reg);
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
          reg.defineInstance(IProviderCatalogService, stubModelService());
          reg.definePartialInstance(IAgentLifecycleService, { handleOf: () => undefined });
          reg.definePartialInstance(ISessionSubagentService, {
            ...stubSubagentStartListeners(Event.None as Event<AgentTaskStopHookContext>),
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
            enabledManagedHooks: async () => [],
            onDidReload: Event.None as IPluginService['onDidReload'],
          });
          reg.definePartialInstance(IManagedPolicyService, {});
          reg.defineInstance(IBootstrapService, stubBootstrap());
          reg.define(IHostProcessService, HostProcessService);
        },
      });
      ix.stub(ITelemetryService, { track2: () => {} });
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

  it('delivers SessionStart additionalContext to the existing main agent as a hidden injection', async () => {
    const disposables = new DisposableStore();
    let ix: TestInstantiationService | undefined;
    try {
      const lifecycle = stubSessionLifecycle();
      const command = nodeShellCommand(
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
          registerLogServices(reg);
          reg.defineInstance(ISessionContext, stubSessionContext());
          reg.definePartialInstance(ISessionManager, lifecycle.service);
          reg.defineInstance(ISessionMetadata, stubSessionMetadata());
          reg.defineInstance(ISessionAgentProfileCatalog, stubProfileCatalog());
          reg.defineInstance(IProviderCatalogService, stubModelService());
          reg.definePartialInstance(IAgentLifecycleService, {
            handleOf: (agentId: string) => (agentId === 'main' ? mainHandle : undefined),
          });
          reg.definePartialInstance(ISessionSubagentService, {
            ...stubSubagentStartListeners(Event.None as Event<AgentTaskStopHookContext>),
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
            enabledManagedHooks: async () => [],
            onDidReload: Event.None as IPluginService['onDidReload'],
          });
          reg.definePartialInstance(IManagedPolicyService, {});
          reg.defineInstance(IBootstrapService, stubBootstrap());
          reg.define(IHostProcessService, HostProcessService);
        },
      });
      ix.stub(ITelemetryService, { track2: () => {} });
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

  it('injects pending SessionStart context when the main agent hooks service is created later', async () => {
    const disposables = new DisposableStore();
    let ix: TestInstantiationService | undefined;
    try {
      const reminded: unknown[] = [];

      ix = createServices(disposables, {
        strict: true,
        additionalServices: (reg) => {
          registerHookTestServices(reg);
          reg.defineInstance(ISessionContext, stubSessionContext());
          reg.defineInstance(IAgentLoopService, {
            ...stubContextMemory(),
            remind: (...messages: readonly unknown[]) => {
              reminded.push(...messages);
            },
          } as unknown as IAgentLoopService);
          reg.definePartialInstance(ISessionExternalHooksService, {
            takeSessionStartContext: () => 'pending session context',
          });
          reg.defineInstance(IEventDispatcher, {
            _serviceBrand: undefined,
            dispatch: async () => {},
          } as unknown as IEventDispatcher);
          reg.definePartialInstance(IAgentFullCompactionService, {
            ...stubCompactionListeners(),
          });
          reg.definePartialInstance(IAgentTaskService, {});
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

  it('fires a SubagentStart hook with the agent_name payload field', async () => {
    const engine = makeHookRunner([
      {
        event: 'SubagentStart',
        matcher: 'coder',
        command: nodeShellCommand('process.stdout.write("agent_starting");'),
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
        command: nodeShellCommand('process.stdout.write("agent_done");'),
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
        command: nodeShellCommand('process.stdout.write("pre_compact");'),
        timeout: 5,
      },
      {
        event: 'PostCompact',
        matcher: 'auto',
        command: nodeShellCommand('process.stdout.write("post_compact");'),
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
      const command = stdinScript([
        'const fs = require("node:fs");',
        'fs.appendFileSync(',
        `  ${JSON.stringify(path)},`,
        '  JSON.stringify({',
        '    event: parsed.hook_event_name,',
        '    model: parsed.model,',
        '    profile: parsed.profile,',
        '    sessionTitle: parsed.session_title,',
        '    clientType: parsed.client_type,',
        '  }) + "\\n",',
        ');',
      ].join('\n'));

      ix = createServices(disposables, {
        strict: true,
        additionalServices: (reg) => {
          registerStateServices(reg);
          registerLogServices(reg);
          reg.defineInstance(ISessionContext, stubSessionContext());
          reg.definePartialInstance(ISessionManager, lifecycle.service);
          reg.defineInstance(ISessionMetadata, stubSessionMetadata('My Session'));
          reg.defineInstance(ISessionAgentProfileCatalog, stubProfileCatalog('coder'));
          reg.defineInstance(IProviderCatalogService, stubModelService('kimi-k2'));
          reg.definePartialInstance(IAgentLifecycleService, { handleOf: () => undefined });
          reg.definePartialInstance(ISessionSubagentService, {
            ...stubSubagentStartListeners(Event.None as Event<AgentTaskStopHookContext>),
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
            enabledManagedHooks: async () => [],
            onDidReload: Event.None as IPluginService['onDidReload'],
          });
          reg.definePartialInstance(IManagedPolicyService, {});
          reg.defineInstance(IBootstrapService, stubBootstrap());
          reg.define(IHostProcessService, HostProcessService);
        },
      });
      ix.stub(ITelemetryService, { track2: () => {} });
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
        trigger: async (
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
          reg.defineInstance(IAgentLoopService, stubContextMemory());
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
            ...stubCompactionListeners(),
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

      publishCoreTurnStarted(eventBus, 3, { kind: 'system_trigger', name: 'goal' });
      publishCoreTurnStarted(eventBus, 4, { kind: 'user' }, 'user text');
      const queuedContent = [
        { type: 'text' as const, text: 'later' },
        {
          type: 'image_url' as const,
          imageUrl: { url: 'https://example.com/queued.png', name: 'queued.png' },
        },
      ];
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
      const submittedContent = [
        { type: 'text' as const, text: 'submit' },
        {
          type: 'image_url' as const,
          imageUrl: { url: 'https://example.com/submitted.png', name: 'submitted.png' },
        },
      ];
      await ix.get(IAgentLoopService).hooks.onBeforeSubmitPrompt.run({
        promptMessage: { role: 'user', content: submittedContent, origin: { kind: 'user' } },
        isSteer: false,
        hookParts: [],
        signal: new AbortController().signal,
        block: false,
      });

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
            prompt: [
              { type: 'text', text: 'later' },
              {
                type: 'image_url',
                imageUrl: { url: 'https://example.com/queued.png', name: 'queued.png' },
              },
            ],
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
        {
          event: 'UserPromptSubmit',
          matcherValue: submittedContent,
          cwd: '/tmp',
          inputData: {
            sessionTitle: 'My Session',
            prompt: [
              { type: 'text', text: 'submit' },
              {
                type: 'image_url',
                imageUrl: { url: 'https://example.com/submitted.png', name: 'submitted.png' },
              },
            ],
            isSteer: false,
          },
        },
      ]);

      effectiveCwd = '/promoted';
      publishCoreTurnStarted(eventBus, 5, { kind: 'user' });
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
    vi.useFakeTimers();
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
          reg.defineInstance(ISessionContext, stubSessionContext());
          reg.definePartialInstance(ISessionManager, stubSessionLifecycle().service);
          reg.defineInstance(ISessionMetadata, stubSessionMetadata());
          reg.defineInstance(ISessionAgentProfileCatalog, stubProfileCatalog());
          reg.defineInstance(IProviderCatalogService, stubModelService());
          reg.definePartialInstance(IAgentLifecycleService, { handleOf: () => undefined });
          reg.definePartialInstance(ISessionSubagentService, {
            ...stubSubagentStartListeners(Event.None as Event<AgentTaskStopHookContext>),
          });
        },
      });
      ix.set(IExternalHooksRunnerService, stubHookRunner(hookEngine));
      ix.set(ISessionExternalHooksService, new SyncDescriptor(SessionExternalHooksService));
      ix.get(ISessionExternalHooksService);

      await vi.advanceTimersByTimeAsync(60_000);
      expect(fired).toEqual(['SessionHeartbeat']);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(fired).toEqual(['SessionHeartbeat', 'SessionHeartbeat']);
    } finally {
      ix?.dispose();
      disposables.dispose();
      vi.useRealTimers();
    }
  });

  it('skips SessionHeartbeat ticks when no hook is registered for the event', async () => {
    vi.useFakeTimers();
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
          reg.defineInstance(ISessionContext, stubSessionContext());
          reg.definePartialInstance(ISessionManager, stubSessionLifecycle().service);
          reg.defineInstance(ISessionMetadata, stubSessionMetadata());
          reg.defineInstance(ISessionAgentProfileCatalog, stubProfileCatalog());
          reg.defineInstance(IProviderCatalogService, stubModelService());
          reg.definePartialInstance(IAgentLifecycleService, { handleOf: () => undefined });
          reg.definePartialInstance(ISessionSubagentService, {
            ...stubSubagentStartListeners(Event.None as Event<AgentTaskStopHookContext>),
          });
        },
      });
      ix.set(IExternalHooksRunnerService, stubHookRunner(hookEngine));
      ix.set(ISessionExternalHooksService, new SyncDescriptor(SessionExternalHooksService));
      ix.get(ISessionExternalHooksService);

      await vi.advanceTimersByTimeAsync(180_000);
      expect(fired).toEqual([]);
    } finally {
      ix?.dispose();
      disposables.dispose();
      vi.useRealTimers();
    }
  });

  it('arms and disarms SessionHeartbeat when the hook index reloads', async () => {
    vi.useFakeTimers();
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
          reg.defineInstance(ISessionContext, stubSessionContext());
          reg.definePartialInstance(ISessionManager, stubSessionLifecycle().service);
          reg.defineInstance(ISessionMetadata, stubSessionMetadata());
          reg.defineInstance(ISessionAgentProfileCatalog, stubProfileCatalog());
          reg.defineInstance(IProviderCatalogService, stubModelService());
          reg.definePartialInstance(IAgentLifecycleService, { handleOf: () => undefined });
          reg.definePartialInstance(ISessionSubagentService, {
            ...stubSubagentStartListeners(Event.None as Event<AgentTaskStopHookContext>),
          });
        },
      });
      ix.set(IExternalHooksRunnerService, stubHookRunner(hookEngine));
      ix.set(ISessionExternalHooksService, new SyncDescriptor(SessionExternalHooksService));
      ix.get(ISessionExternalHooksService);

      await vi.advanceTimersByTimeAsync(120_000);
      expect(fired).toEqual([]);

      heartbeatEnabled = true;
      reloadEmitter.fire();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(fired).toEqual(['SessionHeartbeat']);

      heartbeatEnabled = false;
      reloadEmitter.fire();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(fired).toEqual(['SessionHeartbeat']);
    } finally {
      ix?.dispose();
      disposables.dispose();
      vi.useRealTimers();
    }
  });

  it('runs every agent-scope hook trigger with the session local cwd', async () => {
    const disposables = new DisposableStore();
    let ix: TestInstantiationService | undefined;
    try {
      const loop = stubLoopWithHooks();
      const seen: Array<{ event: string; cwd: unknown }> = [];
      const hookEngine = {
        trigger: async (event: string, args: { cwd?: unknown }) => {
          seen.push({ event, cwd: args.cwd });
          return [];
        },
        triggerBlock: async (event: string, args: { cwd?: unknown }) => {
          seen.push({ event, cwd: args.cwd });
          return undefined;
        },
        fireAndForgetTrigger: async (event: string, args: { cwd?: unknown }) => {
          seen.push({ event, cwd: args.cwd });
          return [];
        },
        hasHooksFor: () => true,
      };
      const compactionHooks = stubCompactionListeners();

      ix = createServices(disposables, {
        strict: true,
        additionalServices: (reg) => {
          registerTestAgentWireServices(reg, 'wire/external-hooks-cwd');
          registerHookTestServices(reg, '/local/session-cwd');
          reg.defineInstance(ISessionContext, {
            _serviceBrand: undefined,
            sessionId: 'session-1',
            workspaceId: 'workspace-1',
            sessionDir: '/tmp/session-1',
            metaScope: 'sessions/workspace-1/session-1',
            cwd: '/local/session-cwd',
            scope: (subKey?: string) =>
              subKey === undefined || subKey === ''
                ? 'sessions/workspace-1/session-1'
                : `sessions/workspace-1/session-1/${subKey}`,
          });
          reg.defineInstance(IAgentLoopService, loop);
          reg.definePartialInstance(IAgentFullCompactionService, { onWillCompact: compactionHooks.onWillCompact });
        },
      });
      activateAgentEventBus(ix);
      ix.set(IExternalHooksRunnerService, stubHookRunner(hookEngine));
      ix.set(IAgentExternalHooksService, new SyncDescriptor(AgentExternalHooksService));
      ix.get(IAgentExternalHooksService);
      const eventBus = ix.get(IEventBus);

      eventBus.publish(
        new PermissionApprovalRequested({
          sessionId: 'session-1',
          agentId: 'main',
          turnId: 1,
          toolCallId: 'call-bash',
          toolName: 'Bash',
          action: 'Run command',
          toolInput: { command: 'pwd' },
          display: { kind: 'command' as const, command: 'pwd' },
        }),
      );
      await loop.hooks.onBeforeSubmitPrompt.run({
        promptMessage: { role: 'user', content: [{ type: 'text', text: 'hi' }] },
        isSteer: false,
        hookParts: [],
        signal: new AbortController().signal,
        block: false,
      });
      await runAfterStep(loop, new AbortController().signal);
      publishCoreTurnEnded(eventBus, 0, { type: 'done' });
      await compactionHooks.runWillCompact({
        abortController: new AbortController(),
        promise: Promise.resolve({ tokensAfter: 0 } as unknown as CompactionResult),
        trigger: 'auto',
        tokenCount: 1,
        startedAt: Date.now(),
      });
      await flushMicrotasks();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));

      expect(seen.map((call) => call.event).toSorted()).toEqual([
        'PermissionRequest',
        'PostCompact',
        'PreCompact',
        'Stop',
        'TurnStarted',
        'UserPromptSubmit',
      ]);
      expect(seen.every((call) => call.cwd === '/local/session-cwd')).toBe(true);
    } finally {
      ix?.dispose();
      disposables.dispose();
    }
  });
});

describe('UserPromptSubmit hook during a cancelled turn start', () => {
  const promptSubmitHook = vi.fn<IExternalHooksRunnerService['trigger']>(async () => []);
  const test = base.extend<TestkitAgentFixtures>(
    testkitAgentFixtures({
      hookEngine: {
        trigger: (event, args) =>
          event === 'UserPromptSubmit' ? promptSubmitHook(event, args) : Promise.resolve([]),
        triggerBlock: async () => undefined,
        fireAndForgetTrigger: async () => [],
      },
    }),
  );

  test('aborts the hook and drops the block it returns after the whole turn is cancelled', async ({
    agent,
    model,
  }) => {
    model.script(say('second answer'));
    const loop = agent.get(IAgentLoopService);
    const hookResults: HookResult[] = [];
    agent.get(IEventBus).subscribe(HookResult, (event) => hookResults.push(event));

    let markHookEntered!: () => void;
    const hookEntered = new Promise<void>((resolve) => {
      markHookEntered = resolve;
    });
    let finishHook!: () => void;
    const hookFinished = new Promise<void>((resolve) => {
      finishHook = resolve;
    });
    let hookAbortedOnReturn: boolean | undefined;
    promptSubmitHook.mockImplementationOnce(async (_event, args) => {
      markHookEntered();
      await hookFinished;
      hookAbortedOnReturn = args?.signal?.aborted;
      return [{ action: 'block', message: 'blocked by policy' }];
    });
    let markHookChainSettled!: () => void;
    const hookChainSettled = new Promise<void>((resolve) => {
      markHookChainSettled = resolve;
    });
    const slot = loop.hooks.onBeforeSubmitPrompt;
    const entries = Reflect.get(slot, 'entries') as Array<{ readonly id: string }>;
    const externalIndex = entries.findIndex((entry) => entry.id === 'externalHooks');
    const [externalEntry] = externalIndex >= 0 ? entries.splice(externalIndex, 1) : [];
    slot.register(
      'test-observe-external-hooks',
      async (_ctx, next) => {
        try {
          await next();
        } finally {
          markHookChainSettled();
        }
      },
    );
    if (externalEntry !== undefined) entries.push(externalEntry);

    const firstLaunch = agent.rpc.prompt({ promptId: 'first', input: [{ type: 'text', text: 'first' }] });
    await hookEntered;
    expect(loop.cancel()).toBe(true);
    finishHook();
    await hookChainSettled;

    await agent.rpc.prompt({ promptId: 'second', input: [{ type: 'text', text: 'second' }] });
    await expect(firstLaunch).resolves.toBeUndefined();
    await expect(loop.waitPrompt('first', 'settled')).resolves.toMatchObject({ state: 'cancelled' });
    await expect(loop.waitPrompt('second', 'settled')).resolves.toMatchObject({ state: 'completed' });
    await loop.settled();

    expect(promptSubmitHook).toHaveBeenCalledTimes(2);
    expect(hookResults).toEqual([]);
    expect(loop.history().filter((entry) => entry.origin?.kind === 'hook_result')).toEqual([]);
    const requests = model.requests('main');
    const promptTexts = requests.map((request) =>
      request.texts('user').filter((text) => !text.includes('<system-reminder>')),
    );
    expect(promptTexts).toEqual([['second']]);
    expect(loop.promptSnapshot('second')?.turnId).toBe(0);
    const requestTexts = requests.flatMap((request) => request.view.messages.map((message) => message.text));
    expect(requestTexts.join('\n')).not.toContain('blocked by policy');
    expect(hookAbortedOnReturn).toBe(true);
  });
});

describe('turn-boundary external hooks driven by committed core events', () => {
  interface FiredHook {
    readonly event: string;
    readonly inputData: Record<string, unknown>;
  }

  const fired: FiredHook[] = [];
  const flushStatesAtStop: boolean[] = [];
  let wireFlushed = false;
  const test = base.extend<TestkitAgentFixtures>(
    testkitAgentFixtures({
      hookEngine: {
        hasHooksFor: (event: string) => event === 'Stop',
        trigger: async (event: string) =>
          event === 'UserPromptSubmit' ? [{ action: 'allow', message: 'hook-only context' }] : [],
        triggerBlock: async (event: string, args?: { inputData?: unknown }) => {
          if (event !== 'Stop') return undefined;
          fired.push({ event, inputData: (args?.inputData ?? {}) as Record<string, unknown> });
          flushStatesAtStop.push(wireFlushed);
          return undefined;
        },
        fireAndForgetTrigger: async (event: string, args?: { inputData?: unknown }) => {
          fired.push({ event, inputData: (args?.inputData ?? {}) as Record<string, unknown> });
          return [];
        },
      },
    }),
  );

  test.beforeEach(() => {
    fired.length = 0;
    flushStatesAtStop.length = 0;
    wireFlushed = false;
  });

  test(
    'emits byte-compatible TurnStarted without hook parts, flushes wire before Stop, and routes failure/cancel/gate-block outcomes',
    async ({ agent, model }) => {
      const loop = agent.get(IAgentLoopService);
      const flushSpy = vi.spyOn(agent.wire, 'flush').mockImplementation(async () => {
        await Promise.resolve();
        wireFlushed = true;
      });

      model.script(say('first answer'));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'user-visible prompt' }] });
      await loop.settled();
      await vi.waitFor(() => {
        expect(fired.some((entry) => entry.event === 'Stop')).toBe(true);
        expect(fired.some((entry) => entry.event === 'TurnStarted')).toBe(true);
      });

      const started = fired.find((entry) => entry.event === 'TurnStarted');
      expect(started?.inputData).toEqual({
        sessionTitle: 'user-visible prompt',
        turnId: 0,
        originKind: 'user',
        originName: undefined,
        prompt: 'user-visible prompt',
      });
      expect(flushSpy).toHaveBeenCalled();
      expect(flushStatesAtStop).toEqual([true]);

      const failingStep = loop.addLoopHook({
        id: 'test-failing-step',
        point: 'step.starting',
        onFailure: 'block',
        hook: () => {
          throw new Error('step hook exploded');
        },
      });
      try {
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'fail in step hook' }] });
        await loop.settled();
      } finally {
        failingStep.dispose();
      }
      await vi.waitFor(() => {
        expect(fired.some((entry) => entry.event === 'StopFailure')).toBe(true);
      });
      expect(fired.find((entry) => entry.event === 'StopFailure')?.inputData).toMatchObject({
        errorMessage: 'step hook exploded',
      });
      expect(fired.filter((entry) => entry.event === 'Stop')).toHaveLength(1);

      model.script(held('cancel-turn', say('streaming until cancelled'), 1));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'cancel this turn' }] });
      await model.hold('cancel-turn').reached();
      expect(loop.cancel()).toBe(true);
      await loop.settled();
      await vi.waitFor(() => {
        expect(fired.some((entry) => entry.event === 'Interrupt')).toBe(true);
      });
      expect(fired.find((entry) => entry.event === 'Interrupt')?.inputData).toMatchObject({
        turnId: 2,
        reason: 'cancelled',
      });
      expect(fired.filter((entry) => entry.event === 'Stop')).toHaveLength(1);

      const startedBeforeBlock = fired.filter((entry) => entry.event === 'TurnStarted').length;
      const gate = loop.hooks.onBeforeSubmitPrompt.register('test-gate-block', async (ctx, next) => {
        ctx.block = true;
        await next();
      });
      try {
        await loop.submit({
          input: [{ type: 'text', text: 'blocked at gate' }],
          promptId: 'gate-blocked-prompt',
        });
        await expect(loop.waitPrompt('gate-blocked-prompt', 'settled')).resolves.toMatchObject({
          state: 'blocked',
        });
      } finally {
        gate.dispose();
      }
      await flushMicrotasks();
      expect(fired.filter((entry) => entry.event === 'TurnStarted')).toHaveLength(startedBeforeBlock);
      expect(fired.filter((entry) => entry.event === 'Stop')).toHaveLength(1);
    },
  );
});
