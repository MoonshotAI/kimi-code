import { createHash } from 'node:crypto';

import {
  CompactionCancelled,
  Error2,
  ErrorCodes,
  IAgentBlobService,
  IAgentConversationUndoService,
  IAgentLoopService,
  IEventBus,
  IEventDispatcher,
  ILogService,
  IWireService,
  retryErrorFields,
  onCoreLoopEvent,
  type DurableAgentRuntimeParticipant,
  type IAgentScopeHandle,
  type IDisposable,
} from '@moonshot-ai/agent-core-v2';
import type { WireRecord } from '@moonshot-ai/agent-core-v2/wire/record';
import { WarningIssued } from '@moonshot-ai/agent-core-v2/agent/profile/profileOps';
import { AgentErrorEvent } from '@moonshot-ai/agent-core-v2/features/mcp/agent/mcpEvents';
import { ToolUpdated } from '@moonshot-ai/agent-core-v2/agent/toolExecutor/toolExecutorEvents';
import { isMediaPart, type StreamedMessagePart } from '@moonshot-ai/core/llm/message';
import type { LoopEmitted } from '@moonshot-ai/core/loop/index';

import type {
  AssistantMessageItem,
  ConversationItem,
  ConversationMessage,
  ConversationTurn,
  ConversationTurnHeader,
  ConversationTurnsPage,
  Media,
  Notice,
  ReasoningItem,
  ToolCallItem,
  TurnsFailedMessage,
  TurnsMessage,
} from '../../protocol/conversation';
import {
  applyConversationRecord,
  clearConversationRetry,
  createConversationState,
  settleOrphanTurns,
  withConversationRetry,
  type ConversationFork,
  type ConversationState,
  type FeedbackTurnAttribution,
  type RunningWork,
} from './conversationFold';
import { feedbackOf, opensWithUserInput, PAGE_BYTES, PAGE_ENVELOPE_BYTES, RECORD_EVENTS, turnBytes, withLoadedMedia } from './conversationPage';
import { ConversationWindow, conversationSummary, type FeedStorage } from './conversationWindow';
import { PageChanged } from './pageSubscription';
import { conversationRecord } from './turnPages';
import { isoTime, mediaPartOf, mediaUrlOf, retryStateOf } from './conversationItems';
import {
  withModelContext,
  type DebugConversationItem,
  type DebugConversationTurn,
  type DebugConversationTurnsPage,
  type ModelContextEntry,
  type ModelContextItem,
  type ModelContextSnapshot,
} from './modelContext';

type Unframed<T> = T extends unknown ? Omit<T, 'session_id' | 'agent_id' | 'event_created_at'> : never;

export type ConversationEvent = Unframed<Exclude<ConversationMessage, TurnsMessage | TurnsFailedMessage>>;

export type ModelContextEvent =
  | { readonly type: 'item.ended'; readonly turn_id: string; readonly item: ModelContextItem }
  | ({ readonly type: 'model_context.snapshot' } & ModelContextSnapshot);

export type FeedEvent = ConversationEvent | ModelContextEvent;

export type ConversationListener = (event: ConversationEvent) => void;

export type ModelContextListener = (event: FeedEvent) => void;

export interface ConversationPageOptions {
  readonly debugContext?: boolean;
  readonly signal?: AbortSignal;
}

interface FeedSubscriber {
  readonly debugContext: boolean;
  readonly send: ModelContextListener;
}

interface FlushTarget {
  readonly send: (event: FeedEvent) => void;
  readonly live: ReadonlyMap<string, LiveItem>;
  readonly owner: boolean;
}

type ColdItem = Pick<DebugConversationItem, 'item_id' | 'type'> & {
  digest: string;
  debug?: ConversationItem['debug'];
};

type ColdTurn = ConversationTurnHeader & { items: ColdItem[] };

function itemDigest(item: DebugConversationItem): string {
  return createHash('sha256').update(canonicalJson({ ...item, debug: undefined })!).digest('base64');
}

interface LiveItem {
  readonly turnId: string;
  readonly stepId: string;
  item: AssistantMessageItem | ReasoningItem | ToolCallItem;
}

type LiveToolFields = Pick<ToolCallItem, 'output' | 'fields'>;

interface LiveTool {
  readonly turnId: string;
  readonly fields: LiveToolFields;
  readonly outputOffset: number;
}

const COMPACTION_CANCELLED_NOTICE: Notice = {
  level: 'warning',
  title: 'Context compaction did not finish',
  code: 'compaction.cancelled',
};

const MAX_PENDING_RECORDS = 128;

type FeedState = ConversationState & { deferred?: WireRecord };

type Change = { line: number; record: WireRecord } | { start: number; end: number } | (() => void);

export class ConversationFeed implements IDisposable {
  private readonly changes: Change[] = [];
  private draining?: Promise<void>;
  private generation = new AbortController();
  private state: ConversationState;
  private window?: ConversationWindow;
  private sealing?: Promise<void>;
  private sealedState?: ConversationState;
  private readonly lifetime = new AbortController();
  private sent: readonly ConversationTurn[] = [];
  private sentDebug: readonly DebugConversationTurn[] = [];
  private sentSnapshot: ModelContextSnapshot = {};
  private readonly sentCold = new Map<string, ColdTurn>();
  private debugView: { readonly state: ConversationState; readonly turns: readonly DebugConversationTurn[] } | undefined;
  private readonly debugTurnCache = new WeakMap<ConversationTurn, { readonly entries: readonly ModelContextEntry[] | undefined; readonly turn: DebugConversationTurn }>();
  private started = false;
  private beforeReplay: ConversationState | undefined;
  private flushQueued = false;
  private disposed = false;
  private firstReplay: ((ok: boolean) => void) | undefined;
  private readonly live = new Map<string, LiveItem>();
  private readonly tools = new Map<string, LiveTool>();
  private readonly listeners = new Set<FeedSubscriber>();
  private readonly disposables: IDisposable[] = [];
  private undoQueue: Promise<unknown> = Promise.resolve();
  private readonly startedFeed: Promise<ConversationFeed>;

  get ready(): Promise<ConversationFeed> {
    return this.changes.length ? this.waitForChanges().then(() => this.startedFeed) : this.startedFeed;
  }

  constructor(
    private readonly handle: IAgentScopeHandle,
    private readonly fork?: ConversationFork,
    private readonly storage?: FeedStorage,
  ) {
    this.state = createConversationState(handle.id, fork, true);
    this.startedFeed = this.start().then(
      () => this,
      (error: unknown) => {
        this.dispose();
        throw error;
      },
    );
  }

  private rememberCold(window: ConversationWindow) {
    for (const turn of this.sentDebug) {
      if (!window.hasCold(turn.turn_id)) continue;
      this.sentCold.set(turn.turn_id, {
        ...headerOf(turn),
        items: turn.items.map(item => ({
          item_id: item.item_id, type: item.type, digest: itemDigest(item),
          debug: item.type === 'model_context' ? undefined : item.debug,
        })),
      });
    }
  }

  private seal() {
    if (!this.storage || this.disposed || this.beforeReplay || this.changes.length || this.state === this.sealedState) return;
    if (this.sealing) return this.sealing;
    const state = this.state;
    if (!state.turns.some(turn => turn.status === 'ended')) return;
    const wire = this.handle.accessor.get(IWireService);
    if (wire.readOnly || !wire.journalPath()) return;
    const current = () => !this.disposed && !this.beforeReplay && !this.changes.length && this.state === state;
    this.sealing = ConversationWindow.seal(this.storage, state, wire, this.fork, current, this.window).then(result => {
      if (!current() || !result) return;
      this.flushPending();
      if (!current()) return;
      this.rememberCold(result.window);
      this.window = result.window;
      this.sealedState = this.state = result.hot;
      this.sent = this.state.turns;
      this.sentDebug = this.debugTurnsOf(this.state);
      if (result.published && !this.storage?.keepWire) wire.confirmPublished?.(result.published);
    }).catch((error: unknown) => {
      this.handle.accessor.get(ILogService).warn('conversation page cache unavailable', { error });
    }).finally(() => {
      this.sealing = undefined;
      if (this.state !== state && this.state !== this.sealedState) void this.seal();
    });
    return this.sealing;
  }

  matches(reader: { generation: string; branch: string; throughSeq: number }) {
    const wire = this.handle.accessor.get(IWireService);
    const view = wire.spanView?.();
    return view?.revision.file === reader.generation && view.revision.branch === reader.branch &&
      wire.lineCount() === reader.throughSeq;
  }

  firstPage(limit: number, debugContext: boolean, signal: AbortSignal) {
    return this.readPage(undefined, limit, { debugContext }, AbortSignal.any([signal, this.lifetime.signal]));
  }

  summary() {
    return this.window?.summary() ?? conversationSummary(this.state);
  }

  async lookupFeedback(turnId: string, replyId?: string) {
    if (this.changes.length) await this.waitForChanges();
    return this.window ? this.window.feedbackTurn(turnId, replyId) : this.feedbackTurn(turnId, replyId);
  }

  turns(): readonly ConversationTurn[] {
    if (this.window) throw new Error('Use page() for windowed conversations');
    return this.state.turns;
  }

  feedbackTurn(turnId: string, replyId?: string): FeedbackTurnAttribution | undefined {
    const turn = this.state.turns.find((entry) => entry.turn_id === turnId);
    return feedbackOf(turn, replyId, this.state.feedbackAttribution.get(turnId), this.state.steps[turnId]?.at(-1)?.index);
  }

  undo(turnId: string): Promise<readonly string[]> {
    const run = this.undoQueue.then(() => this.undoNow(turnId));
    this.undoQueue = run.catch(() => undefined);
    return run;
  }

  private async undoNow(turnId: string): Promise<readonly string[]> {
    if (this.changes.length) await this.waitForChanges();
    if (this.window) {
      const plan = await this.window.undoPlan(turnId);
      if (plan) {
        await this.handle.accessor.get(IAgentConversationUndoService).undo(plan.anchors);
        return plan.removed;
      }
      if (this.window.hasCold(turnId)) throw new Error2(ErrorCodes.SESSION_UNDO_UNAVAILABLE, `turn ${turnId} does not open with user input`);
    }
    const turns = this.state.turns;
    const index = turns.findIndex((turn) => turn.turn_id === turnId);
    if (index === -1) throw new Error2(ErrorCodes.TURN_NOT_FOUND, `turn not found: ${turnId}`);
    const removed = turns.slice(index).map((turn) => turn.turn_id);
    const gone = new Set(removed);
    const anchors = this.state.anchors.filter((anchor) => gone.has(anchor.turnId)).length;
    if (!opensWithUserInput(turns[index]!) || anchors === 0) {
      throw new Error2(ErrorCodes.SESSION_UNDO_UNAVAILABLE, `turn ${turnId} does not open with user input`);
    }
    await this.handle.accessor.get(IAgentConversationUndoService).undo(anchors);
    return removed;
  }

  subscribe(listener: ConversationListener): IDisposable {
    return this.addSubscriber({
      debugContext: false,
      send: (event) => {
        if (!isModelContextEvent(event)) listener(event);
      },
    });
  }

  subscribeWithModelContext(listener: ModelContextListener): IDisposable {
    return this.addSubscriber({ debugContext: true, send: listener });
  }

  private addSubscriber(subscriber: FeedSubscriber): IDisposable {
    this.listeners.add(subscriber);
    return { dispose: () => { this.listeners.delete(subscriber); } };
  }

  modelContextSnapshot(): ModelContextSnapshot {
    this.flushPending();
    return (this.beforeReplay ?? this.state).modelContextSnapshot;
  }

  async page(before: number | undefined, limit: number): Promise<ConversationTurnsPage>;
  async page(before: number | undefined, limit: number, options: ConversationPageOptions): Promise<DebugConversationTurnsPage>;
  async page(before: number | undefined, limit: number, options: ConversationPageOptions = {}): Promise<DebugConversationTurnsPage> {
    const { signal } = options;
    if (this.storage) {
      void this.seal();
      for (let attempt = 0; ; attempt++) {
        try {
          return await this.readPage(before, limit, options, signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal);
        } catch (error) {
          if (attempt || !(error instanceof PageChanged)) throw error;
        }
      }
    }
    return this.readPage(before, limit, options, signal);
  }

  private async readPage(before: number | undefined, limit: number, options: ConversationPageOptions, signal?: AbortSignal): Promise<DebugConversationTurnsPage> {
    if (this.changes.length) await this.waitForChanges();
    signal?.throwIfAborted();
    this.flushPending();
    if (this.window) {
      const live = new Map<string, DebugConversationTurn>();
      for (const turn of this.state.turns) {
        if (turn.status === 'running') live.set(turn.turn_id, this.withLive(options.debugContext ? withModelContext(turn, this.state.modelContext[turn.turn_id]) : turn));
      }
      return this.window.page(before, limit, options, signal, turn => withLoadedMedia(live.get(turn.turn_id) ?? turn, (ref, kind) => this.loadBlob(ref, kind)));
    }
    const state = this.beforeReplay ?? this.state;
    const turns: readonly DebugConversationTurn[] = options.debugContext === true ? this.debugTurnsOf(state) : state.turns;
    const end = before === undefined ? turns.length : turns.findIndex((turn) => turn.ordinal >= before);
    const stop = end === -1 ? turns.length : end;
    const start = Math.max(0, stop - limit);
    const selected = turns.slice(start, stop).map((turn) => this.withLive(turn));
    const page: DebugConversationTurn[] = [];
    let bytes = 0;
    for (const turn of selected.toReversed()) {
      const remaining = PAGE_BYTES - PAGE_ENVELOPE_BYTES - bytes;
      if (page.length > 0 && turnBytes(turn) > remaining) break;
      const loaded = await withLoadedMedia(turn, (ref, kind) => this.loadBlob(ref, kind));
      const size = turnBytes(loaded);
      if (page.length > 0 && size > remaining) break;
      bytes += size;
      page.unshift(loaded);
    }
    return { turns: page, has_more: start > 0 || page.length < selected.length };
  }

  flushPending(): void {
    if (this.flushQueued) this.flush();
  }

  dispose(): void {
    if (this.disposed) return;
    this.flushPending();
    this.disposed = true;
    this.lifetime.abort();
    this.cancelChanges();
    for (const disposable of this.disposables.splice(0)) disposable.dispose();
    this.listeners.clear();
    this.live.clear();
    this.tools.clear();
  }

  private async start(): Promise<void> {
    const bus = this.handle.accessor.get(IEventBus);
    this.disposables.push(
      onCoreLoopEvent(bus, 'llm.delta.part', event => this.ordered(() => this.onStreamPart(event.turnId, event.block, event.part))),
      bus.subscribe(ToolUpdated, event => this.ordered(() => this.onToolUpdated(event))),
      onCoreLoopEvent(bus, 'llm.retry', event => this.ordered(() => this.onLlmRetry(event))),
      onCoreLoopEvent(bus, 'llm.requested', event => this.ordered(() => {
        if (this.beforeReplay !== undefined || !this.started) return;
        const cleared = clearConversationRetry(this.state, event.turnId);
        if (cleared !== this.state) this.commit(cleared);
      })),
      bus.subscribe(WarningIssued, (event) => {
        this.notify({ level: 'warning', title: event.message, code: event.code });
      }),
      bus.subscribe(AgentErrorEvent, (event) => {
        this.notify(errorNotice(event));
      }),
      bus.subscribe(CompactionCancelled, () => {
        this.notify(COMPACTION_CANCELLED_NOTICE);
      }),
    );
    const dispatcher = this.handle.accessor.get(IEventDispatcher);
    const participant: DurableAgentRuntimeParticipant<FeedState> = {
      id: 'kap.conversation',
      events: RECORD_EVENTS,
      undoable: true,
      transition: (draft, event) => {
        const record = event.serialize();
        if (!this.beforeReplay && (this.changes.length || this.window?.touchesCold(record))) {
          return { ...this.state, deferred: record };
        }
        applyConversationRecord(draft, record);
      },
      onWillReplay: () => {
        this.willReplay();
      },
      onDidReplay: (state, { ok }) => {
        this.didReplay(state, ok);
      },
      getState: () => this.state,
      commit: (next) => {
        if (next.deferred) this.enqueue(next.deferred);
        else this.commit(next);
      },
    };
    await new Promise<void>((resolve, reject) => {
      this.firstReplay = (ok) => {
        if (ok) resolve();
        else reject(new Error(`agent ${this.handle.id} failed to restore its conversation`));
      };
      this.disposables.push({
        dispose: () => reject(new Error(`agent ${this.handle.id} closed before its conversation was restored`)),
      });
      const attach = () => {
        if (!this.disposed) this.disposables.push(dispatcher.attach(participant));
      };
      if (dispatcher.restorePhase === 'ready') {
        void this.handle.accessor.get(IWireService).withReplayView(attach).catch(reject);
      } else {
        attach();
      }
    });
    if (this.storage) void this.seal();
    this.sent = this.state.turns;
    this.sentDebug = this.debugTurnsOf(this.state);
    this.sentSnapshot = this.state.modelContextSnapshot;
    this.started = true;
  }

  private async waitForChanges() {
    while (this.changes.length) {
      if (this.beforeReplay) throw new PageChanged();
      this.drain();
      await this.draining;
    }
  }

  private ordered(run: () => void) {
    if (this.changes.length) this.changes.push(run);
    else run();
  }

  private cancelChanges(keepPending = false) {
    this.generation.abort();
    this.generation = new AbortController();
    this.draining = undefined;
    if (!keepPending) this.changes.length = 0;
  }

  private enqueue(record: WireRecord) {
    this.window?.invalidate();
    if (record.type === 'context.clear') this.cancelChanges();
    const line = this.handle.accessor.get(IWireService).lineCount() + 1;
    const last = this.changes.at(-1);
    if (this.changes.length < MAX_PENDING_RECORDS) this.changes.push({ line, record });
    else if (last && typeof last !== 'function' && 'end' in last) last.end = line;
    else this.changes.push({ start: line, end: line });
    this.drain();
  }

  private drain() {
    if (this.draining || !this.changes.length || this.beforeReplay) return;
    const { signal } = this.generation;
    this.draining = Promise.resolve().then(async () => {
      while (!signal.aborted && this.changes.length) {
        const change = this.changes[0]!;
        if (typeof change === 'function') change();
        else if ('record' in change) await this.applyChange(change.record, change.line, signal);
        else {
          const wire = this.handle.accessor.get(IWireService);
          for await (const { line, record } of wire.stream('journal', signal)) {
            if (line < change.start) continue;
            if (line > change.end) break;
            const update = conversationRecord(this.handle.id, record);
            if (update) await this.applyChange(update, line, signal);
            change.start = line + 1;
          }
          if (change.start <= change.end) throw new PageChanged();
        }
        if (!signal.aborted) this.changes.shift();
      }
      if (!signal.aborted) {
        this.draining = undefined;
        void this.seal();
      }
    }).catch((error: unknown) => {
      if (signal.aborted) return;
      this.draining = undefined;
      throw error;
    });
    void this.draining.catch((error: unknown) => this.handle.accessor.get(ILogService).warn('conversation update failed', { error }));
  }

  private async applyChange(record: WireRecord, line: number, signal: AbortSignal) {
    this.flushPending();
    const previous = this.window!;
    const { hot, window } = await previous.applyLive(record, line - 1, signal);
    signal.throwIfAborted();
    previous.invalidate();
    this.rememberCold(window);
    this.window = window;
    this.state = hot;
    this.sealedState = undefined;
    this.flush(previous);
    for (const id of this.sentCold.keys()) if (!window.hasCold(id)) this.sentCold.delete(id);
  }

  private willReplay(): void {
    this.cancelChanges(true);
    this.window?.invalidate();
    this.beforeReplay ??= this.state;
    this.dropLive(() => true);
    this.tools.clear();
  }

  private didReplay(replayed: ConversationState, ok: boolean): void {
    const kept = ok ? undefined : this.beforeReplay;
    this.beforeReplay = undefined;
    const previous = ok ? this.window : undefined;
    if (previous) {
      this.changes.length = 0;
      this.window = undefined;
      this.sealedState = undefined;
    }
    this.state = settleOrphanTurns(kept ?? replayed, this.runningWork());
    if (this.started) this.flush(previous);
    if (previous) this.sentCold.clear();
    if (!ok) this.drain();
    this.firstReplay?.(ok);
    this.firstReplay = undefined;
  }

  private runningWork(): RunningWork {
    const loop = this.handle.accessor.get(IAgentLoopService).snapshot();
    return { turnNumber: loop.state === 'running' ? loop.activeTurnId : undefined };
  }

  private commit(next: ConversationState): void {
    this.state = next;
    if (!this.beforeReplay) {
      this.sealedState = undefined;
      this.window?.bind(next);
    }
    if (!this.started || this.beforeReplay !== undefined || this.flushQueued) return;
    this.flushQueued = true;
    queueMicrotask(() => {
      this.flushPending();
    });
  }

  private flush(history?: ConversationWindow): void {
    this.flushQueued = false;
    if (this.disposed || this.beforeReplay !== undefined) return;
    const live = new Map(this.live);
    const next = this.state.turns;
    if (this.sent !== next) {
      const previous = this.sent;
      this.sent = next;
      this.flushTurns(previous, next, { send: (event) => { this.emitTo(false, event); }, live, owner: true }, history);
    }
    const nextDebug = this.debugTurnsOf(this.state);
    if (this.sentDebug !== nextDebug) {
      const previous = this.sentDebug;
      this.sentDebug = nextDebug;
      this.flushTurns(previous, nextDebug, { send: (event) => { this.emitTo(true, event); }, live, owner: false }, history);
    }
    if (this.storage && this.state.turns.at(-1)?.status === 'ended') void this.seal();
    if (this.sentSnapshot !== this.state.modelContextSnapshot) {
      this.sentSnapshot = this.state.modelContextSnapshot;
      this.emitTo(true, { type: 'model_context.snapshot', ...this.sentSnapshot });
    }
  }

  private flushTurns(previous: readonly DebugConversationTurn[], next: readonly DebugConversationTurn[], target: FlushTarget, history?: ConversationWindow): void {
    const nextById = new Map(next.map((turn) => [turn.turn_id, turn]));
    const removed = history
      ? history.turnIds().filter(id => !nextById.has(id) && !this.window?.hasCold(id))
      : previous.filter((turn) => !nextById.has(turn.turn_id)).map((turn) => turn.turn_id);
    if (removed.length > 0) {
      if (target.owner) {
        const gone = new Set(removed);
        this.dropLive((entry) => gone.has(entry.turnId), false);
        for (const [toolCallId, tool] of this.tools) {
          if (gone.has(tool.turnId)) this.tools.delete(toolCallId);
        }
      }
      target.send({ type: 'turns.removed', turn_ids: removed });
    }
    const previousById = new Map(previous.map((turn) => [turn.turn_id, turn]));
    for (const turn of next) {
      const before = previousById.get(turn.turn_id) ?? (history && this.sentCold.get(turn.turn_id));
      if (before !== turn) this.emitTurnChanges(before, turn, target);
    }
  }

  private debugTurnsOf(state: ConversationState): readonly DebugConversationTurn[] {
    if (this.debugView?.state.turns === state.turns && this.debugView.state.modelContext === state.modelContext) {
      return this.debugView.turns;
    }
    const turns = state.turns.map((turn) => {
      const entries = state.modelContext[turn.turn_id];
      const cached = this.debugTurnCache.get(turn);
      if (cached !== undefined && cached.entries === entries) return cached.turn;
      const merged = withModelContext(turn, entries);
      this.debugTurnCache.set(turn, { entries, turn: merged });
      return merged;
    });
    this.debugView = { state, turns };
    return turns;
  }

  private emitTurnChanges(before: DebugConversationTurn | ColdTurn | undefined, turn: DebugConversationTurn, target: FlushTarget): void {
    const header = headerOf(turn);
    const previous = before === undefined ? undefined : headerOf(before);
    if (previous === undefined || (previous.status === 'ended' && header.status === 'running')) {
      target.send({ type: 'turn.started', turn: header });
    }
    this.emitItemChanges(before, turn, target);
    if (target.owner) this.dropLive((entry) => entry.turnId === turn.turn_id && !this.liveStepOpen(header, entry.stepId));
    if (previous !== undefined) this.emitTurnUpdates(previous, header, target.send);
    if (header.status === 'ended' && (previous?.status !== 'ended' || !sameJson(previous, header))) {
      target.send({ type: 'turn.ended', turn: header });
    }
  }

  private emitTurnUpdates(previous: ConversationTurnHeader, header: ConversationTurnHeader, send: (event: FeedEvent) => void): void {
    const earlier = new Map(previous.steps.map((step) => [step.index, step]));
    const steps = header.steps.filter((step) => !sameJson(earlier.get(step.index), step));
    for (const step of steps) send({ type: 'turn.updated', turn_id: header.turn_id, step, retry: header.retry });
    if (steps.length === 0 && header.status === 'running' && !sameJson(previous.retry, header.retry)) {
      send({ type: 'turn.updated', turn_id: header.turn_id, retry: header.retry });
    }
  }

  private emitItemChanges(before: DebugConversationTurn | ColdTurn | undefined, turn: DebugConversationTurn, target: FlushTarget): void {
    const previous = new Map<string, DebugConversationItem | ColdItem>();
    for (const item of before?.items ?? []) {
      if (!target.owner || item.type !== 'model_context') previous.set(item.item_id, item);
    }
    const kept = new Set(turn.items.map((item) => item.item_id));
    for (const itemId of previous.keys()) {
      if (!kept.has(itemId)) target.send({ type: 'item.removed', turn_id: turn.turn_id, item_id: itemId });
    }
    for (const item of turn.items) {
      const old = previous.get(item.item_id);
      if (old === item) continue;
      if (item.type === 'model_context') {
        if (!old || ('digest' in old && old.digest !== itemDigest(item))) {
          target.send({ type: 'item.ended', turn_id: turn.turn_id, item });
        }
        continue;
      }
      if (old && 'digest' in old) {
        if (old.digest !== itemDigest(item) || (old.debug !== undefined && item.debug === undefined)) {
          this.emitItemChange(turn.turn_id, undefined, item, target.send);
        } else if (!sameJson(old.debug, item.debug)) {
          target.send({ type: 'item.updated', turn_id: turn.turn_id, item_id: item.item_id, set: { debug: item.debug } });
        }
        continue;
      }
      const live = target.live.get(item.item_id);
      if (target.owner) this.live.delete(item.item_id);
      const earlier = live?.item ?? (old === undefined || old.type === 'model_context' ? undefined : this.withLiveFields(old));
      this.emitItemChange(turn.turn_id, earlier, this.withLiveFields(item), target.send);
      if (target.owner && item.type === 'tool_call' && item.status === 'ended') this.tools.delete(item.item_id);
    }
  }

  private emitItemChange(
    turnId: string,
    before: ConversationItem | undefined,
    after: ConversationItem,
    send: (event: FeedEvent) => void,
  ): void {
    if (after.status === 'ended') {
      if (before?.status !== 'ended') {
        send({ type: 'item.ended', turn_id: turnId, item: after });
        return;
      }
      if (!sameJson(before, after)) {
        if (after.debug !== undefined && sameJson({ ...before, debug: undefined }, { ...after, debug: undefined })) {
          send({ type: 'item.updated', turn_id: turnId, item_id: after.item_id, set: { debug: after.debug } });
        } else {
          send({ type: 'item.ended', turn_id: turnId, item: after });
        }
      }
      return;
    }
    if (before === undefined) {
      send({ type: 'item.started', turn_id: turnId, item: after });
      return;
    }
    if (before.type !== 'tool_call' || after.type !== 'tool_call') return;
    const set = changedFields(before, after);
    if (Object.keys(set).length > 0) send({ type: 'item.updated', turn_id: turnId, item_id: after.item_id, set });
  }

  private onStreamPart(
    turnNumber: number,
    block: number | undefined,
    part: StreamedMessagePart,
  ): void {
    if (this.beforeReplay !== undefined) return;
    switch (part.type) {
      case 'text':
        this.onTextDelta('assistant_message', turnNumber, block, part.text);
        return;
      case 'think':
        if (part.hidden === true) return;
        this.onTextDelta('reasoning', turnNumber, block, part.think);
        return;
      case 'function': {
        this.onToolCallDelta(turnNumber, part.id, part.name, part.arguments ?? undefined);
        return;
      }
      case 'tool_call_part': {
        if (part.toolCallId === undefined) return;
        this.onToolCallDelta(turnNumber, part.toolCallId, undefined, part.argumentsPart ?? undefined);
        return;
      }
      case 'image_url':
      case 'audio_url':
      case 'video_url':
        return;
    }
  }

  private onLlmRetry(event: Extract<LoopEmitted, { type: 'llm.retry' }>): void {
    const { turnId } = event;
    if (this.beforeReplay !== undefined || !this.started) return;
    this.flushPending();
    const target = this.liveTarget(turnId);
    if (target !== undefined) {
      const stepId = target.stepId;
      this.dropLive((entry) => entry.stepId === stepId);
    }
    if (event.reason === 'recovery') return;
    const fields = retryErrorFields(event.error);
    const withRetry = withConversationRetry(this.state, turnId, retryStateOf({
      attempt: event.failedAttempt,
      nextAttempt: event.nextAttempt,
      maxAttempts: event.maxAttempts,
      delayMs: event.delayMs,
      errorName: fields.errorName,
      errorMessage: fields.errorMessage,
      statusCode: fields.statusCode,
    }));
    if (withRetry === this.state) return;
    this.commit(withRetry);
  }

  private onTextDelta(
    type: 'assistant_message' | 'reasoning',
    turnNumber: number,
    block: number | undefined,
    delta: string,
  ): void {
    if (block === undefined || delta.length === 0 || this.beforeReplay !== undefined) return;
    this.flushPending();
    const target = this.liveTarget(turnNumber);
    if (target === undefined) return;
    const itemId = `${target.stepId}:${block}`;
    const entry = this.live.get(itemId);
    if (entry !== undefined) {
      if (entry.item.type === 'tool_call' || entry.item.type !== type) return;
      entry.item = { ...entry.item, text: entry.item.text + delta };
      this.emit({ type: 'item.delta', turn_id: target.turn.turn_id, item_id: itemId, field: 'text', delta });
      return;
    }
    if (target.turn.items.some((item) => item.item_id === itemId)) return;
    const now = Date.now();
    const base = { item_id: itemId, step_index: target.stepIndex, status: 'running', created_at: isoTime(now), text: delta } as const;
    const item: AssistantMessageItem | ReasoningItem = type === 'reasoning'
      ? { type, ...base, started_at: isoTime(now) }
      : { type, ...base };
    this.live.set(itemId, { turnId: target.turn.turn_id, stepId: target.stepId, item });
    this.emit({ type: 'item.started', turn_id: target.turn.turn_id, item });
  }

  private onToolCallDelta(
    turnNumber: number,
    toolCallId: string,
    name: string | undefined,
    argumentsPart: string | undefined,
  ): void {
    if (this.beforeReplay !== undefined) return;
    this.flushPending();
    const entry = this.live.get(toolCallId);
    if (entry?.item.type === 'tool_call') {
      if (argumentsPart === undefined || argumentsPart.length === 0) return;
      entry.item = { ...entry.item, input_text: (entry.item.input_text ?? '') + argumentsPart };
      this.emit({ type: 'item.delta', turn_id: entry.turnId, item_id: toolCallId, field: 'input_text', delta: argumentsPart });
      return;
    }
    if (name === undefined || entry !== undefined) return;
    const target = this.liveTarget(turnNumber);
    if (target === undefined || target.turn.items.some((item) => item.item_id === toolCallId)) return;
    const now = Date.now();
    const item: ToolCallItem = {
      type: 'tool_call',
      item_id: toolCallId,
      step_index: target.stepIndex,
      status: 'running',
      created_at: isoTime(now),
      name,
      stage: 'input',
      input_text: argumentsPart ?? '',
      started_at: isoTime(now),
    };
    this.live.set(toolCallId, { turnId: target.turn.turn_id, stepId: target.stepId, item });
    this.emit({ type: 'item.started', turn_id: target.turn.turn_id, item });
  }

  private onToolUpdated(event: ToolUpdated): void {
    if (this.beforeReplay !== undefined) return;
    this.flushPending();
    const target = this.runningTool(event.toolCallId);
    if (target === undefined) return;
    const current = this.tools.get(event.toolCallId);
    const outputOffset = current?.outputOffset ?? 0;
    const before = this.withLiveFields(target.item);
    const fields: LiveToolFields = { output: current?.fields.output, fields: event.fields };
    this.tools.set(event.toolCallId, { turnId: target.turn.turn_id, fields, outputOffset });
    this.emitItemChange(target.turn.turn_id, before, this.withLiveFields(target.item), (event) => { this.emit(event); });
    if (event.output === undefined || event.output.offset !== outputOffset || event.output.text.length === 0) return;
    const text = event.output.text;
    this.tools.set(event.toolCallId, {
      turnId: target.turn.turn_id,
      fields: { ...fields, output: (fields.output ?? '') + text },
      outputOffset: outputOffset + Buffer.byteLength(text),
    });
    this.emit({ type: 'item.delta', turn_id: target.turn.turn_id, item_id: event.toolCallId, field: 'output', delta: text });
  }

  private notify(notice: Notice): void {
    this.ordered(() => {
      this.flushPending();
      this.emit({ type: 'notice', ...notice });
    });
  }

  private liveTarget(turnNumber: number): { turn: ConversationTurn; stepId: string; stepIndex: number } | undefined {
    const turn = this.state.turns.findLast((candidate) => candidate.turn_number === turnNumber && candidate.status === 'running');
    const step = turn === undefined ? undefined : this.state.steps[turn.turn_id]?.at(-1);
    if (turn === undefined || step === undefined || step.ended) return undefined;
    return { turn, stepId: step.id, stepIndex: step.index };
  }

  private liveStepOpen(turn: ConversationTurnHeader, stepId: string): boolean {
    if (turn.status !== 'running') return false;
    const step = this.state.steps[turn.turn_id]?.findLast((candidate) => candidate.id === stepId);
    return step !== undefined && !step.ended;
  }

  private runningTool(toolCallId: string): { turn: ConversationTurn; item: ToolCallItem } | undefined {
    const turnId = this.state.tools[toolCallId]?.turnId;
    const turn = turnId === undefined ? undefined : this.state.turns.findLast((candidate) => candidate.turn_id === turnId);
    const item = turn?.items.find((candidate) => candidate.item_id === toolCallId);
    if (turn === undefined || item?.type !== 'tool_call' || item.status !== 'running') return undefined;
    return { turn, item };
  }

  private withLiveFields(item: ConversationItem): ConversationItem {
    if (item.type !== 'tool_call' || item.status !== 'running') return item;
    const tool = this.tools.get(item.item_id);
    return tool === undefined ? item : { ...item, ...tool.fields };
  }

  private withLive(turn: DebugConversationTurn): DebugConversationTurn {
    const live = [...this.live.values()].filter((entry) => entry.turnId === turn.turn_id).map((entry) => entry.item);
    const items = turn.items.map((item) => (item.type === 'model_context' ? item : this.withLiveFields(item)));
    return { ...turn, items: [...items, ...live] };
  }

  private dropLive(match: (entry: LiveItem) => boolean, announce = true): void {
    for (const [itemId, entry] of this.live) {
      if (!match(entry)) continue;
      this.live.delete(itemId);
      if (announce) this.emit({ type: 'item.removed', turn_id: entry.turnId, item_id: itemId });
    }
  }

  private async loadBlob(url: string, kind: Media['kind']): Promise<string | undefined> {
    try {
      const [loaded] = await this.handle.accessor.get(IAgentBlobService).loadParts([mediaPartOf({ kind, url })]);
      return loaded === undefined || !isMediaPart(loaded) ? undefined : mediaUrlOf(loaded);
    } catch (error) {
      this.handle.accessor.get(ILogService).warn('conversation media failed to load; serving its reference', {
        agentId: this.handle.id,
        error,
      });
      return undefined;
    }
  }

  private emit(event: FeedEvent): void {
    for (const subscriber of this.listeners) {
      try {
        subscriber.send(event);
      } catch {
      }
    }
  }

  private emitTo(debugContext: boolean, event: FeedEvent): void {
    for (const subscriber of this.listeners) {
      if (subscriber.debugContext !== debugContext) continue;
      try {
        subscriber.send(event);
      } catch {
      }
    }
  }
}

function isModelContextEvent(event: FeedEvent): event is ModelContextEvent {
  return event.type === 'model_context.snapshot' || (event.type === 'item.ended' && event.item.type === 'model_context');
}

function headerOf(turn: DebugConversationTurn | ColdTurn): ConversationTurnHeader {
  const { items: _items, ...header } = turn;
  return header;
}

function errorNotice(error: {
  readonly code: string;
  readonly message: string;
  readonly name?: string;
  readonly retryable?: boolean;
  readonly details?: unknown;
  readonly cause?: unknown;
}): Notice {
  const { name, retryable, details, cause } = error;
  const rest = Object.fromEntries(Object.entries({ name, retryable, details, cause }).filter(([, value]) => value !== undefined));
  return {
    level: 'error',
    title: error.message,
    code: error.code,
    detail: Object.keys(rest).length === 0 ? undefined : JSON.stringify(rest, null, 2),
  };
}

function changedFields<T extends object>(before: T, after: T): Partial<T> {
  const set: Partial<T> = {};
  for (const key of Object.keys(after) as (keyof T)[]) {
    if (after[key] !== undefined && !sameJson(before[key], after[key])) set[key] = after[key];
  }
  return set;
}

function sameJson(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

function canonicalJson(value: unknown): string | undefined {
  return JSON.stringify(value, (_key, field: unknown) =>
    field !== null && typeof field === 'object' && !Array.isArray(field)
      ? Object.fromEntries(Object.entries(field).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : field,
  );
}
