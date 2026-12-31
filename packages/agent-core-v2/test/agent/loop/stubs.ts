import { toDisposable } from '#/_base/di/lifecycle';
import { Event } from '#/_base/event';
import type {
  IAgentLoopService,
  LoopNotify,
  LoopNotifyMessage,
  PromptSnapshot,
  TerminalPromptState,
  TurnResult,
} from '#/agent/loop/loop';
import { Error2, ErrorCodes } from '#/errors';
import { abortError } from '#/_base/utils/abort';
import { createLoopHookRegistry } from '@moonshot-ai/core/hook/loop/registry';
import { runStepStarting } from '@moonshot-ai/core/hook/loop/run';
import type { LoopState } from '@moonshot-ai/core/loop/index';
import type { LoopHooks } from '@moonshot-ai/core/loop/contract/hook';
import { createPolicyRegistry } from '@moonshot-ai/core/llm/policy/registry';
import { ToolExecutor } from '@moonshot-ai/core/tool/tool-executor';
import { createUserMessage, type Message, type UserMessage } from '@moonshot-ai/core/llm/message';
import { UNKNOWN_CAPABILITY, type ModelCapability } from '#/features/providerCatalog/catalog/capability';

export type TestPromptWaitMode = 'launched' | 'launched-or-completed' | 'completed' | 'settled';

export interface TestPromptWaitOptions {
  readonly signal?: AbortSignal;
}

export interface TestTurnHandle {
  readonly id?: number;
  readonly state?: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  readonly signal: AbortSignal;
  readonly ready: Promise<void>;
  readonly result: Promise<TurnResult>;
  cancel(reason?: unknown): boolean;
}

export interface TestPromptCompletion {
  readonly promptId: string;
  readonly state: TerminalPromptState;
  readonly result: TurnResult | undefined;
}

export interface TestPromptLaunchOutcome {
  readonly snapshot: PromptSnapshot;
  readonly turn?: TestTurnHandle;
}

export function waitForPrompt(
  loop: IAgentLoopService,
  id: string,
  mode: 'launched',
  options?: TestPromptWaitOptions,
): Promise<TestTurnHandle | undefined>;
export function waitForPrompt(
  loop: IAgentLoopService,
  id: string,
  mode: 'completed' | 'settled',
  options?: TestPromptWaitOptions,
): Promise<TestPromptCompletion>;
export function waitForPrompt(
  loop: IAgentLoopService,
  id: string,
  mode: 'launched-or-completed',
  options?: TestPromptWaitOptions,
): Promise<TestPromptLaunchOutcome>;
export async function waitForPrompt(
  loop: IAgentLoopService,
  id: string,
  mode: TestPromptWaitMode,
  options: TestPromptWaitOptions = {},
): Promise<unknown> {
  if (loop.promptSnapshot(id) === undefined) {
    throw new Error2(ErrorCodes.PROMPT_NOT_FOUND, `prompt ${id} not found`);
  }
  const signal = options.signal;
  const value = await new Promise<unknown>((resolve, reject) => {
    let active = true;
    let unsubscribe: (() => void) | undefined;
    const dispose = (): void => {
      if (!active) return;
      active = false;
      unsubscribe?.();
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = (): void => {
      if (!active) return;
      dispose();
      reject(abortError());
    };
    const check = (): void => {
      if (!active) return;
      const snapshot = loop.promptSnapshot(id);
      if (snapshot === undefined) return;
      const state = snapshot.state;
      const terminal = state === 'completed' || state === 'failed' || state === 'cancelled' || state === 'blocked';
      const turnId = snapshot.turnId;
      if (mode === 'launched') {
        if (turnId !== undefined) {
          dispose();
          resolve(buildTurnHandle(loop, id, turnId));
          return;
        }
        if (terminal) {
          dispose();
          resolve(undefined);
        }
        return;
      }
      if (mode === 'launched-or-completed') {
        if (turnId !== undefined) {
          dispose();
          resolve({ snapshot, turn: buildTurnHandle(loop, id, turnId) });
          return;
        }
        if (terminal) {
          dispose();
          resolve({ snapshot });
        }
        return;
      }
      if (!terminal) return;
      dispose();
      resolve({ promptId: id, state: state as TerminalPromptState, result: snapshot.result });
    };
    if (typeof loop.loop?.subscribe === 'function') {
      unsubscribe = loop.loop.subscribe(() => check());
    }
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    check();
  });
  if (mode === 'settled' && loop.promptSnapshot(id) !== undefined && typeof loop.settled === 'function') {
    await Promise.resolve();
  }
  return value;
}

function buildTurnHandle(loop: IAgentLoopService, promptId: string, turnId: number): TestTurnHandle {
  const controller = new AbortController();
  const completed = waitForPrompt(loop, promptId, 'completed');
  void completed.then((c) => {
    if (c.state === 'cancelled') controller.abort();
  }).catch(() => undefined);
  return {
    id: turnId,
    get state() {
      const state = loop.promptSnapshot(promptId)?.state;
      if (state === 'completed' || state === 'failed' || state === 'cancelled') return state;
      if (state === 'pending' || state === 'steered') return 'queued';
      return 'running';
    },
    signal: controller.signal,
    ready: Promise.resolve(),
    result: completed.then(
      (completion) => completion.result ?? { type: 'cancelled', steps: 0, reason: undefined } as TurnResult,
    ),
    cancel: (reason) => loop.cancel({ turnId }, reason),
  };
}

export function submitPromptTurn(
  loop: IAgentLoopService,
  input: UserMessage,
): { readonly turn: TestTurnHandle } {
  void loop.ready();
  const { id } = loop.submit(input);
  const launched = waitForPrompt(loop, id, 'launched');
  const completed = waitForPrompt(loop, id, 'completed');
  let turnId: number | undefined;
  let settledState: 'completed' | 'failed' | 'cancelled' | undefined;
  void launched.then((turn) => {
    turnId = turn?.id;
  });
  void completed.then((completion) => {
    settledState = completion.state === 'failed' ? 'failed' : completion.state === 'cancelled' ? 'cancelled' : 'completed';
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
        return turnId;
      },
      get state() {
        return settledState ?? (turnId === undefined ? 'queued' : 'running');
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
export type StubTurn = { readonly id: number; readonly state?: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'; readonly signal: AbortSignal; readonly ready: Promise<void>; readonly result: Promise<TurnResult>; cancel(reason?: unknown): boolean };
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
const turnControllers = new WeakMap<object, AbortController>();
export function makeTurn(id: number): StubTurn {
  const controller = new AbortController();
  const turn: StubTurn = { id, state: 'queued', signal: controller.signal, ready: Promise.resolve(), result: Promise.resolve({ type: 'completed', steps: 0, truncated: false }), cancel: (reason) => { controller.abort(reason); return true; } };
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
  const loopHooks = createLoopHookRegistry();
  const launches: number[] = []; const cancels: { turnId?: number; reason?: unknown }[] = [];
  const pending: PendingEntry[] = [];
  const batchStartingHooks: Array<LoopHooks['tool.batch-starting']> = [];
  const snapshots = new Map<string, PromptSnapshot>();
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
  const admit = (input: UserMessage, lane: 'normal' | 'notify') => {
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
    return { id, acceptedAs: 'turn' as const };
  };
  const stub: StubLoop = {
    _serviceBrand: undefined, launches, cancels, startTurn, batchStartingHooks,
    onWillCancelActiveTurn: Event.None as IAgentLoopService['onWillCancelActiveTurn'],
    hasReleased: true,
    restoredFrames: () => [],
    lastRecordedTurnOutcome: () => undefined,
    restoredJournalRecords: () => [],
    restoredTurnError: () => undefined,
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
    ready: async () => {},
    beforeStart: () => toDisposable(() => {}),
    canDispatchImmediately: () => !hasPending() && active === undefined,
    moveQueued: () => false,
    registerSuspensionBarrier: () => toDisposable(() => {}),
    registerSteerCheck: () => toDisposable(() => {}),
    onDidChangeQueuedSteers: () => toDisposable(() => {}),
    queuedSteerState: () => undefined,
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
    messages: () => messages,
    rawHistory: () => messages,
    previewRequestContent: () => ({ systemPrompt: '', tools: [], messages }),
    historyRevision: () => 0,
    replaceHistory(next, _reason, onAccepted) {
      messages.splice(0, messages.length, ...next);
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
    submit: ((input: UserMessage) => admit(input, 'normal')) as StubLoop['submit'],
    steer: async () => {},
    remind(...entries: readonly Message[]): void {
      for (const entry of entries) {
        pending.push({ kind: 'message', message: entry, remind: entry });
      }
    },
    notifyClient: async (input: LoopNotifyMessage) => {
      const steerable = active !== undefined;
      const { id } = stub.notify(input);
      const snapshot = stub.promptSnapshot(id);
      return {
        prompt_id: id,
        created_at: snapshot?.createdAt ?? '',
        state: 'running',
        steered: steerable,
      };
    },
    notify: ((note: LoopNotify | LoopNotifyMessage = {}) => {
      if ('role' in note) {
        const { id } = admit(note, 'notify');
        return { id, dropped: false, drop: () => {} };
      }
      const message = note.message === undefined
        ? undefined
        : createUserMessage([...note.message.content], {
            ...note.message.attributes,
            promptId: note.message.attributes?.promptId ?? 'n',
            origin: note.message.attributes?.origin as PromptOrigin | undefined,
          });
      const entry: PendingEntry = {
        kind: note.bypassMaxSteps === true ? 'handoff' : message !== undefined ? 'message' : 'continuation',
        message,
        notify: { role: 'user', content: [...(note.message?.content ?? [])] },
        onConsume: note.onConsume,
      };
      pending.push(entry);
      let dropped = false;
      return {
        id: note.message?.attributes?.promptId ?? 'n',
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
    cancel(target, reason) { cancels.push({ turnId: target?.turnId, reason }); if (target?.promptId !== undefined) return true; if (active === undefined || (target?.turnId !== undefined && active.id !== target.turnId)) return false; active.cancel(reason); return true; },
    detachTool: () => {},
    suppressTaskNotifications: () => {},
    abortTool: () => {},
    loop: {
      policy: createPolicyRegistry(),
      tryAcquireHold: () => toDisposable(() => {}),
      subscribe: () => () => {},
      get state(): Pick<LoopState, 'status' | 'turn' | 'inbox' | 'hasPendingWork'> {
        return {
          status: active ? 'running' : 'idle',
          turn: active && { id: active.id, kind: 'prompt', trigger: 'normal', step: 1, bypassMaxSteps: false, promptOnly: false, pending: [], starting: false, startBlocked: false, gatePassed: true, promptIds: [] },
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
          context.replaceHistory([...context.messages(), entry.message], 'fork');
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
  const appended: Message[] = [];
  await runStepStarting(
    registry.hook,
    {
      turnId: 0,
      step: firstStepOfTurn ? 1 : 2,
      messages: loop.rawHistory(),
      profile: { systemPrompt: loop.getSystemPrompt() },
      append: (message) => { appended.push(message); },
    },
    new AbortController().signal,
  );
  if (appended.length > 0) {
    loop.remind(...appended);
    if ('flushReminders' in loop && typeof loop.flushReminders === 'function') loop.flushReminders();
    else if ('drainNextBatch' in loop && typeof loop.drainNextBatch === 'function') loop.drainNextBatch(loop, ['message']);
  }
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
    registerRetiredTool: () => toDisposable(() => {}),
    handlers: () => [],
    handler: () => undefined,
    handlerForCall: () => undefined,
    release: () => {},
    recordDupType: () => {},
  };
}
