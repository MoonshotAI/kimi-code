import { toDisposable } from '#/_base/di/lifecycle';
import type { IAgentLoopService, LoopNotify, LoopNotifyMessage, PromptPayload, PromptSnapshot, PromptWaitMode, Turn, TurnResult } from '#/agent/loop/loop';
import { PromptSubmitHookSlot } from '#/agent/loop/promptSubmitHooks';
import { createLoopHookRegistry } from '@moonshot-ai/core/hook/loop/registry';
import { runStepStarting } from '@moonshot-ai/core/hook/loop/run';
import type { LoopState } from '@moonshot-ai/core/loop/index';
import type { LoopHooks } from '@moonshot-ai/core/loop/contract/hook';
import { createPolicyRegistry } from '@moonshot-ai/core/llm/policy/registry';
import { ToolExecutor } from '@moonshot-ai/core/tool/tool-executor';
import type { Message, UserMessage } from '@moonshot-ai/core/llm/message';
import { contextFromHistoryEntry, historyEntryFromContext } from '#/agent/loop/history';
import { UNKNOWN_CAPABILITY, type ModelCapability } from '#/features/providerCatalog/catalog/capability';

export function submitPromptTurn(
  loop: IAgentLoopService,
  input: UserMessage,
): { readonly turn: Turn } {
  void loop.ready();
  const { id } = loop.submit(input);
  const launched = loop.waitPrompt(id, 'launched');
  const completed = loop.waitPrompt(id, 'completed');
  let backing: Turn | undefined;
  let settledCancelled = false;
  void launched.then((turn) => {
    backing = turn;
  });
  void completed.then((completion) => {
    settledCancelled = completion.state === 'cancelled';
  });
  const controller = new AbortController();
  const result: Promise<TurnResult> = launched.then(
    (turn) =>
      turn?.result ??
      completed.then((completion) => {
        if (completion.result !== undefined) return completion.result;
        if (completion.state === 'cancelled') {
          return { type: 'cancelled', steps: 0, reason: undefined } as TurnResult;
        }
        return new Promise<TurnResult>(() => {});
      }),
  );
  return {
    turn: {
      get id() {
        return backing?.id;
      },
      get state() {
        return backing?.state ?? (settledCancelled ? 'cancelled' : 'queued');
      },
      signal: controller.signal,
      ready: launched.then(async (turn) => {
        await turn?.ready;
      }),
      result,
      cancel: (reason) => loop.cancel({ promptId: id }, reason),
    },
  };
}
import type { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import type { IWireService } from '#/wire/wire';

import { stubAgentWire } from '../../wire/stubs';

export interface StubLoopOptions { readonly hasActiveTurn?: boolean; readonly currentId?: string | number; readonly pendingTurnResult?: boolean; readonly manualTurnResult?: boolean }
export type StubTurn = Turn & { readonly id: number };
export type StubLoop = IAgentLoopService & {
  readonly launches: readonly number[];
  readonly cancels: readonly { readonly turnId?: number; readonly reason?: unknown }[];
  readonly queue: { hasPendingRequests(): boolean };
  readonly batchStartingHooks: Array<LoopHooks['tool.batch-starting']>;
  startTurn(): StubTurn;
  resetLoop(): Promise<void>;
  settleActive(result?: TurnResult): void;
  drainNextBatch(context?: IAgentLoopService, kinds?: readonly string[]): { readonly driver: { readonly kind: string } } | undefined;
  flushReminders(): void;
};
const turnControllers = new WeakMap<Turn, AbortController>();
export function makeTurn(id: number): StubTurn {
  const controller = new AbortController();
  const turn: StubTurn = { id, signal: controller.signal, ready: Promise.resolve(), result: Promise.resolve({ type: 'completed', steps: 0, truncated: false }), cancel: (reason) => { controller.abort(reason); return true; } };
  turnControllers.set(turn, controller);
  return turn;
}
interface PendingEntry {
  readonly kind: string;
  readonly message?: ContextMessage;
  readonly onConsume?: () => void;
  readonly normal?: UserMessage;
  readonly notify?: UserMessage;
  readonly remind?: Message;
}
export class StubEffectiveProfileReader {
  async applyProfile(): Promise<void> {}
  useProfile(): void {}
  update(): void {}
  setThinking(): void {}
  data() { return { modelCapabilities: UNKNOWN_CAPABILITY, thinkingLevel: 'off', systemPrompt: '' }; }
  getEffectiveThinkingLevel() { return 'off' as const; }
  resolveModelContext(): never { throw new Error('model is not configured'); }
  resolveRequestParams() { return {}; }
  getModelCapabilities(): ModelCapability { return UNKNOWN_CAPABILITY; }
  getModelProviderType() { return undefined; }
  getMaxOutputSize() { return undefined; }
  hasModel() { return false; }
  isRunnable() { return false; }
  hasProvider() { return false; }
  getModel() { return ''; }
  getSystemPrompt() { return ''; }
  getActiveToolNames() { return undefined; }
  getAgentsMdWarning() { return undefined; }
  getManagedFallbackWarnings() { return []; }
  republishStatus(): void {}
  addActiveTool(): void {}
  removeActiveTool(): void {}
}

export function stubLoopWithHooks(options: StubLoopOptions = {}): StubLoop {
  const hooks = { onBeforeSubmitPrompt: new PromptSubmitHookSlot() };
  const loopHooks = createLoopHookRegistry();
  const launches: number[] = []; const cancels: { turnId?: number; reason?: unknown }[] = [];
  const pending: PendingEntry[] = [];
  const batchStartingHooks: Array<LoopHooks['tool.batch-starting']> = [];
  const snapshots = new Map<string, PromptSnapshot>();
  const launchedTurns = new Map<string, Turn>();
  let active: StubTurn | undefined; let nextId = typeof options.currentId === 'number' ? options.currentId : 0;
  let releaseActiveResult: ((result: TurnResult) => void) | undefined;
  const startTurn = () => {
    const turn = makeTurn(nextId++);
    const result = options.manualTurnResult === true
      ? new Promise<TurnResult>((resolve) => { releaseActiveResult = resolve; })
      : options.pendingTurnResult === true ? new Promise<never>(() => {}) : turn.result;
    const configured = { ...turn, result };
    launches.push(configured.id); active = configured; return configured;
  };
  const hasPending = () => pending.length > 0;
  const messages: ContextMessage[] = [];
  const admit = (input: UserMessage | PromptPayload, lane: 'normal' | 'notify') => {
    if ('input' in input) throw new Error('client submit is not supported by this stub');
    const turn = startTurn();
    const id = input.attributes?.promptId ?? 'p';
    const { attributes: _attributes, ...coreMessage } = input;
    const message: ContextMessage = {
      ...coreMessage,
      origin: input.attributes?.origin as PromptOrigin | undefined,
    };
    pending.push({ kind: 'prompt', [lane]: input, message });
    snapshots.set(id, {
      id,
      userMessageId: id,
      createdAt: '',
      state: 'running',
      message,
      turnId: turn.id,
    });
    launchedTurns.set(id, turn);
    return { id };
  };
  const stub: StubLoop = {
    _serviceBrand: undefined, hooks, launches, cancels, startTurn, batchStartingHooks,
    requester: {} as IAgentLoopService['requester'],
    resolveMaxOutputTokens: () => undefined,
    addLoopHook(registration) {
      const id = loopHooks.addLoopHook(registration);
      if (registration.point !== 'tool.batch-starting') {
        return toDisposable(() => {
          loopHooks.remove(id);
        });
      }
      const hook = registration.hook;
      batchStartingHooks.push(hook);
      return toDisposable(() => {
        loopHooks.remove(id);
        const index = batchStartingHooks.indexOf(hook);
        if (index >= 0) batchStartingHooks.splice(index, 1);
      });
    },
    addLoopImplementer(registration) {
      const id = loopHooks.addLoopImplementer(registration);
      return toDisposable(() => {
        loopHooks.remove(id);
      });
    },
    stepTools: () => [],
    ready: async () => {},
    beforeStart: () => toDisposable(() => {}),
    canDispatchImmediately: () => !hasPending() && active === undefined,
    moveQueued: () => false,
    queuedPrompts: () => [],
    registerSuspensionBarrier: () => toDisposable(() => {}),
    acquireGate: () => ({ dispose: () => {} }),
    hasPersistedState: false,
    baselineTools: () => [],
    settledTools: () => undefined,
    bindingSnapshot: () => ({ thinkingLevel: 'off', systemPrompt: '' }),
    setProfile: async () => {},
    bindProfile: async () => {},
    applyBindingSnapshot: async () => {},
    setModel: async (model) => ({ model }),
    applyProfile: async () => {},
    useProfile: () => {},
    update: () => {},
    setThinking: () => {},
    data: () => ({ modelCapabilities: UNKNOWN_CAPABILITY, thinkingLevel: 'off', systemPrompt: '' }),
    getEffectiveThinkingLevel: () => 'off',
    resolveModelContext: () => { throw new Error('model is not configured'); },
    resolveRequestParams: () => ({}),
    getModelCapabilities: () => UNKNOWN_CAPABILITY,
    getModelProviderType: () => undefined,
    getMaxOutputSize: () => undefined,
    hasModel: () => false,
    isRunnable: () => false,
    hasProvider: () => false,
    getModel: () => '',
    getSystemPrompt: () => '',
    getActiveToolNames: () => undefined,
    getAgentsMdWarning: () => undefined,
    getManagedFallbackWarnings: () => [],
    republishStatus: () => {},
    addActiveTool: () => {},
    removeActiveTool: () => {},
    history: () => messages,
    rawHistory: () => messages,
    previewRequestContent: () => ({ systemPrompt: '', tools: [], messages }),
    historyRevision: () => 0,
    replaceHistory(next, _reason, onAccepted) {
      messages.splice(0, messages.length, ...next.map((entry) => contextFromHistoryEntry(entry)));
      onAccepted?.();
      return true;
    },
    initializeHistory: async (next) => { stub.replaceHistory(next); },
    queue: { hasPendingRequests: hasPending },
    settleActive(result = { type: 'completed', steps: 0, truncated: false }) {
      active = undefined;
      const release = releaseActiveResult;
      releaseActiveResult = undefined;
      release?.(result);
    },
    submit: ((input: UserMessage | PromptPayload) => admit(input, 'normal')) as StubLoop['submit'],
    steer: async () => {},
    remind(...entries: readonly Message[]): void {
      for (const entry of entries) {
        pending.push({ kind: 'message', message: contextFromHistoryEntry(entry), remind: entry });
      }
    },
    notifyClient: async (input: LoopNotifyMessage) => {
      const { id } = stub.notify(input);
      const snapshot = stub.promptSnapshot(id);
      const turn = await stub.waitPrompt(id, 'launched');
      await turn?.ready;
      if (turn?.id === undefined) {
        return {
          prompt_id: id,
          created_at: snapshot?.createdAt ?? '',
          state: snapshot?.state === 'blocked' ? 'blocked' : 'queued',
          steered: false,
        };
      }
      return {
        turn_id: turn.id,
        prompt_id: id,
        created_at: snapshot?.createdAt ?? '',
        state: 'running',
        steered: true,
      };
    },
    notify: ((note: LoopNotify | LoopNotifyMessage = {}) => {
      if ('role' in note) {
        const { id } = admit(note, 'notify');
        return { id, dropped: false, drop: () => {} };
      }
      const entry: PendingEntry = {
        kind: note.bypassMaxSteps === true ? 'handoff' : note.message !== undefined ? 'message' : 'continuation',
        message: note.message,
        notify: { role: 'user', content: [...(note.message?.content ?? [])] },
        onConsume: note.onConsume,
      };
      pending.push(entry);
      let dropped = false;
      return {
        id: note.message?.id ?? 'n',
        get dropped() { return dropped; },
        drop: () => {
          if (dropped) return;
          dropped = true;
          const index = pending.indexOf(entry);
          if (index >= 0) pending.splice(index, 1);
          note.onDrop?.();
        },
      };
    }) as unknown as StubLoop['notify'],
    sendNow: ((input: LoopNotifyMessage | readonly string[]) => {
      if (Array.isArray(input)) return Promise.resolve();
      return stub.submit(input as LoopNotifyMessage);
    }) as unknown as StubLoop['sendNow'],
    snapshot() {
      return {
        state: active !== undefined ? 'running' : 'idle',
        activeTurnId: active?.id,
        activePromptId: undefined,
        queue: [],
        notificationCount: 0,
        paused: false,
        hasPendingRequests: hasPending(),
        turn: undefined,
        activeTraceId: undefined,
      };
    },
    promptSnapshot: (id) => snapshots.get(id),
    waitPrompt: (async (id: string, mode: PromptWaitMode) => {
      const snapshot = snapshots.get(id);
      const turn = launchedTurns.get(id);
      if (mode === 'launched') return turn;
      if (snapshot === undefined) return new Promise<never>(() => {});
      if (mode === 'launched-or-completed') return turn === undefined ? { snapshot } : { snapshot, turn };
      return new Promise<never>(() => {});
    }) as StubLoop['waitPrompt'],
    cancel(target, reason) { cancels.push({ turnId: target?.turnId, reason }); if (target?.promptId !== undefined) return true; if (active === undefined || (target?.turnId !== undefined && active.id !== target.turnId)) return false; active.cancel(reason); return true; },
    detachTool: () => {},
    suppressTaskNotifications: () => {},
    abortTool: () => {},
    loop: {
      policy: createPolicyRegistry(),
      tryAcquireHold: () => toDisposable(() => {}),
      get state(): Pick<LoopState, 'status' | 'turn' | 'inbox' | 'hasPendingWork'> {
        return {
          status: active ? 'running' : 'idle',
          turn: active && { id: active.id, trigger: 'normal', step: 1, bypassMaxSteps: false },
          inbox: {
            normal: pending.flatMap((entry) => entry.normal ? [entry.normal] : []),
            notify: pending.flatMap((entry) => entry.notify ? [entry.notify] : []),
            remind: pending.flatMap((entry) => entry.remind ? [entry.remind] : []),
          },
          hasPendingWork: active !== undefined || hasPending(),
        };
      },
    } as unknown as StubLoop['loop'],
    tryAcquireHold: () => ({ kind: 'quiescence', dispose: () => {} }),
    beginPromptAdmission: () => ({ dispose: () => {} }),
    quiesceAndClose: () => Promise.resolve(),
    resetLoop: () => Promise.resolve(),
    settled: () => Promise.resolve(undefined),
    retry: async () => { throw new Error('retry is not supported by this stub'); },
    close: () => Promise.resolve(),
    drainNextBatch(context, kinds) {
      const batch = kinds === undefined
        ? pending.splice(0)
        : pending.filter((entry) => {
            if (!kinds.includes(entry.kind)) return false;
            const index = pending.indexOf(entry);
            if (index >= 0) pending.splice(index, 1);
            return true;
          });
      if (batch.length === 0) return undefined;
      for (const entry of batch) {
        entry.onConsume?.();
        if (context !== undefined && entry.message !== undefined && entry.message.content.length > 0) {
          context.replaceHistory([...context.history(), entry.message].map(historyEntryFromContext), 'fork');
        }
      }
      return { driver: { kind: batch[0]!.kind } };
    },
    flushReminders() {
      stub.drainNextBatch(stub, ['message']);
    },
    continueTurn() {},
  };
  stubLoopHookRegistries.set(stub, loopHooks);
  return stub;
}
const stubLoopHookRegistries = new WeakMap<IAgentLoopService, ReturnType<typeof createLoopHookRegistry>>();

export function stubLoopHookRegistry(loop: IAgentLoopService): ReturnType<typeof createLoopHookRegistry> {
  const registry = stubLoopHookRegistries.get(loop) ?? (Reflect.get(loop, 'loopHooks') as ReturnType<typeof createLoopHookRegistry> | undefined);
  if (registry === undefined) throw new Error('loop has no hook registry');
  return registry;
}

export async function runWillBeginStepHooks(
  loop: IAgentLoopService,
  firstStepOfTurn = false,
): Promise<void> {
  const registry = stubLoopHookRegistry(loop);
  await runStepStarting(
    registry.hook,
    {
      turnId: 0,
      step: firstStepOfTurn ? 1 : 2,
      messages: loop.rawHistory(),
      profile: { systemPrompt: loop.getSystemPrompt() },
    },
    new AbortController().signal,
  );
  if ('flushReminders' in loop && typeof loop.flushReminders === 'function') loop.flushReminders();
  else if ('drainNextBatch' in loop && typeof loop.drainNextBatch === 'function') loop.drainNextBatch(loop);
}
export function stubWire(): IWireService { return stubAgentWire(); }
export function stubToolExecutor(): IAgentToolExecutorService {
  return {
    _serviceBrand: undefined,
    executor: new ToolExecutor([]),
    registerHook: () => toDisposable(() => {}),
    registerArgumentRewriter: () => toDisposable(() => {}),
    registerPermitting: () => toDisposable(() => {}),
    registerResultSettler: () => toDisposable(() => {}),
    handlers: () => [],
    handler: () => undefined,
    handlerForCall: () => undefined,
    release: () => {},
    recordDupType: () => {},
  };
}
