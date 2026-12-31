import { AgentLoopEvent } from '#/agent/loop/agentLoopEvent';
import { AgentOpened } from '#/session/agentLifecycle/agentLifecycleEvents';
import { Error2, ErrorCodes } from '#/errors';
import { IAgentBlobService } from '#/agent/blob/agentBlobService';
import { IAgentConversationUndoService } from '#/agent/undo/undo';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { ILogService } from '#/_base/log/log';
import { IEventBus, ISessionEventBus } from '#/app/event/eventBus';
import { ISessionRequestAttributionService } from '#/session/requestAttribution/requestAttribution';
import type { Event2Class } from '#/app/event/event2';
import type { IAgentScopeHandle } from '#/_base/di/scope';
import type { IDisposable } from '#/_base/di/lifecycle';
import {
  TURN_ATTRIBUTION_SETTLED_TYPE,
  type CanonicalEvent,
  type CanonicalReplayFrame,
  type LlmPartSealedFrame,
  type StepObservedFrame,
} from '#/wire/v1x/index';
import { isMediaPart, type ContentPart, type StreamedMessagePart } from '@moonshot-ai/core/llm/message';
import type { LlmTiming } from '@moonshot-ai/core/llm/response';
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
} from '../protocol/conversation';
import { isCrashedTurnEnd } from './canonicalFrames';
import {
  createConversationState,
  reduceConversationFrame,
  settleOrphanTurns,
  type ConversationFork,
  type ConversationState,
  type FeedbackTurnAttribution,
  type RunningWork,
} from './conversationFold';
import { isoTime, mediaPartOf, mediaTypeOf, mediaUrlOf } from './conversationItems';
import {
  withModelContext,
  type DebugConversationItem,
  type DebugConversationTurn,
  type DebugConversationTurnsPage,
  type ModelContextEntry,
  type ModelContextItem,
  type ModelContextSnapshot,
} from './modelContext';

const UNDOABLE_ORIGINS: ReadonlySet<string> = new Set(['user', 'skill', 'plugin_command']);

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

interface OpenLivePart {
  readonly turnId: number;
  readonly step: number;
  readonly stepId: string;
  readonly block: number;
  readonly startedAt: number;
  endedAt: number;
  readonly kind: 'text' | 'think';
  text: string;
  hidden?: boolean;
}

const NON_OBSERVABLE_DOMAIN_EVENTS = [
  'interaction.request',
  'interaction.resolved',
  'profile.bind',
  'config.update',
  'llm.tools_snapshot',
  'context.apply_compaction',
  'full_compaction.cancel',
] as const;

function hasAgentTaskAttribution(fields: unknown): boolean {
  if (fields === null || typeof fields !== 'object') return false;
  const task = (fields as { readonly task?: unknown }).task;
  if (task === null || typeof task !== 'object') return false;
  const candidate = task as { readonly kind?: unknown; readonly agentId?: unknown };
  return candidate.kind === 'agent' && typeof candidate.agentId === 'string' && candidate.agentId.length > 0;
}

const BLOBREF_PREFIX = 'blobref:';
const PAGE_BYTES = 1024 * 1024;
const PAGE_ENVELOPE_BYTES = 4 * 1024;

const COMPACTION_CANCELLED_NOTICE: Notice = {
  level: 'warning',
  title: 'Context compaction did not finish',
  code: 'compaction.cancelled',
};

export class ConversationFeed implements IDisposable {
  private state: ConversationState;
  private sent: readonly ConversationTurn[] = [];
  private sentDebug: readonly DebugConversationTurn[] = [];
  private sentSnapshot: ModelContextSnapshot = {};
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
  private liveSeq = 0;
  private readonly openParts = new Map<string, OpenLivePart>();
  private readonly liveStepIds = new Map<string, string>();
  private readonly liveStepTimings = new Map<string, LlmTiming>();
  private readonly liveStepRequests = new Map<string, { protocol?: string; model?: string; thinkingEffort?: string }>();
  private undoQueue: Promise<unknown> = Promise.resolve();
  readonly ready: Promise<ConversationFeed>;

  constructor(
    private readonly handle: IAgentScopeHandle,
    fork?: ConversationFork,
  ) {
    this.state = createConversationState(handle.id, fork, true);
    this.ready = this.start().then(
      () => this,
      (error: unknown) => {
        this.dispose();
        throw error;
      },
    );
  }

  turns(): readonly ConversationTurn[] {
    return this.state.turns;
  }

  hasTrailingRejectedPrompt(): boolean {
    return this.state.trailingRejectedPrompt;
  }

  latestPromptId(): string | undefined {
    return this.state.latestPromptId;
  }

  feedbackTurn(turnId: string, replyId?: string): FeedbackTurnAttribution | undefined {
    const turn = this.state.turns.find((entry) => entry.turn_id === turnId);
    if (turn?.kind !== 'agent' || turn.status !== 'ended') return undefined;
    const replyIndex = turn.items.findLastIndex((item) =>
      item.type === 'assistant_message' && item.text.trim().length > 0 &&
      (replyId === undefined || item.item_id === replyId),
    );
    if (replyIndex === -1) return undefined;
    const saved = this.state.feedbackAttribution.get(turnId);
    const liveModelSteps = turn.turn_number === undefined
      ? undefined
      : this.handle.accessor.get(ISessionRequestAttributionService).turnSummary(this.handle.id, turn.turn_number)?.modelSteps;
    const modelSteps = liveModelSteps ?? saved?.modelSteps;
    const stepIndex = turn.items[replyIndex]?.step_index;
    const step = modelSteps?.find(entry => entry.step === stepIndex && entry.role === 'step');
    if (step !== undefined) return {
      requestId: step.requestId,
      replyModel: step,
      modelSteps: modelSteps?.filter(entry => entry.step <= step.step),
    };
    const lastStep = this.state.steps[turnId]?.at(-1);
    const finalRequest = lastStep === undefined
      ? turn.outcome === 'completed' && replyIndex === turn.items.length - 1
      : lastStep.index === stepIndex;
    if (!finalRequest || modelSteps !== undefined) return {};
    const lastReplyIndex = turn.items.findLastIndex(item =>
      (item.type === 'assistant_message' && item.text.trim().length > 0) || (item.type === 'user_message' && item.placement === 'steer'),
    );
    if (replyIndex !== lastReplyIndex) return {};
    return saved ?? {};
  }

  undo(turnId: string): Promise<readonly string[]> {
    const run = this.undoQueue.then(() => this.undoNow(turnId));
    this.undoQueue = run.catch(() => undefined);
    return run;
  }

  private async undoNow(turnId: string): Promise<readonly string[]> {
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
    this.flushPending();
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
      const loaded = await this.withLoadedMedia(turn);
      const size = turnBytes(loaded);
      if (page.length > 0 && size > remaining) break;
      bytes += size;
      page.unshift(loaded);
    }
    return { turns: page, has_more: start > 0 || page.length < selected.length };
  }

  flushPending(): void {
    this.flush();
  }

  dispose(): void {
    if (this.disposed) return;
    this.flushPending();
    this.disposed = true;
    for (const disposable of this.disposables.splice(0)) disposable.dispose();
    this.listeners.clear();
    this.live.clear();
    this.tools.clear();
    this.openParts.clear();
    this.liveStepIds.clear();
    this.liveStepTimings.clear();
    this.liveStepRequests.clear();
  }

  private async start(): Promise<void> {
    const bus = this.handle.accessor.get(IEventBus);
    const dispatcher = this.handle.accessor.get(IEventDispatcher);
    const loopService = this.handle.accessor.get(IAgentLoopService);
    const pending: unknown[] = [];
    let buffering = true;
    const receive = (event: unknown): void => {
      if (buffering) {
        pending.push(event);
        return;
      }
      this.onBusEvent(event);
    };
    this.disposables.push(bus.subscribe(receive));
    const sessionBusSubscription = this.handle.accessor
      .get(ISessionEventBus)
      ?.subscribe(AgentOpened, (opened) => {
        if (opened.parentAgentId !== this.handle.id || opened.parentToolCallId === undefined) return;
        receive(opened);
      });
    if (sessionBusSubscription !== undefined) this.disposables.push(sessionBusSubscription);
    for (const type of NON_OBSERVABLE_DOMAIN_EVENTS) {
      const descriptor = { type, durable: true } as unknown as Event2Class;
      this.disposables.push(dispatcher.onDidCommit(descriptor, receive));
    }
    try {
      this.rebuildState(loopService.restoredFrames());
      this.sent = this.state.turns;
      this.sentDebug = this.debugTurnsOf(this.state);
      this.sentSnapshot = this.state.modelContextSnapshot;
      this.started = true;
      buffering = false;
      for (const event of pending.splice(0)) this.onBusEvent(event);
    } catch (error) {
      throw new Error(`agent ${this.handle.id} failed to restore its conversation`, { cause: error });
    } finally {
      buffering = false;
    }
  }

  private rebuildState(frames: readonly CanonicalReplayFrame[]): void {
    const fork = this.state.fork;
    const debug = this.state.debug;
    const baseline = createConversationState(this.handle.id, fork, debug);
    const loopService = this.handle.accessor.get(IAgentLoopService);
    for (const [index, frame] of frames.entries()) {
      if (isCrashedTurnEnd(frame) && !frames.slice(index + 1).some((later) => later.event.type === 'turn.started')) {
        baseline.recordsTurnEnds = true;
        continue;
      }
      const event = frame.event as { readonly type: string; readonly turnId?: unknown; readonly outcome?: { readonly type?: string } };
      const persistedError = event.type === 'turn.ended' &&
        (event.outcome?.type === 'blocked' || event.outcome?.type === 'failed') &&
        typeof event.turnId === 'number'
        ? loopService.restoredTurnError(event.turnId)
        : undefined;
      reduceConversationFrame(baseline, frame, persistedError);
    }
    this.openParts.clear();
    this.liveStepIds.clear();
    this.liveStepTimings.clear();
    this.liveStepRequests.clear();
    this.beforeReplay = undefined;
    this.state = settleOrphanTurns(baseline, this.runningWork());
  }

  private onBusEvent(raw: unknown): void {
    if (this.disposed || raw === null || typeof raw !== 'object') return;
    if (raw instanceof AgentLoopEvent) {
      this.onLoopEnvelope(raw);
      return;
    }
    if (this.beforeReplay !== undefined) return;
    const event = raw as { readonly type?: unknown; readonly time?: unknown } & Record<string, unknown>;
    const eventTime = typeof event.time === 'number' ? event.time : Date.now();
    switch (event.type) {
      case 'context.undone':
        this.rebuildFromRestored();
        return;
      case 'interaction.request':
      case 'interaction.resolved':
      case 'subagent.spawned':
      case 'task.started':
      case 'config.update':
      case 'profile.bind':
      case 'llm.tools_snapshot':
      case 'prompt.completed':
      case 'prompt.aborted':
        this.applyCanonical(event as unknown as CanonicalEvent, eventTime);
        return;
      case 'agent.opened':
        if (event['parentAgentId'] === this.handle.id && typeof event['parentToolCallId'] === 'string' && event['parentToolCallId'].length > 0) {
          this.applyCanonical(event as unknown as CanonicalEvent, eventTime);
        }
        return;
      case 'compaction.started':
        this.applyCanonical({
          type: 'compaction.started',
          agentId: typeof event['agentId'] === 'string' ? event['agentId'] : this.handle.id,
          trigger: event['trigger'] === 'manual' ? 'manual' : 'auto',
          ...(typeof event['instruction'] === 'string' ? { instruction: event['instruction'] } : {}),
        }, eventTime);
        return;
      case 'context.apply_compaction': {
        const { type: _type, agentId: _agentId, time: _time, messages: _messages, ...result } = event;
        this.applyCanonical({
          type: 'compaction.completed',
          agentId: typeof event['agentId'] === 'string' ? event['agentId'] : this.handle.id,
          result: result as never,
        }, eventTime);
        return;
      }
      case 'full_compaction.cancel':
        this.applyCanonical({
          type: 'compaction.cancelled',
          agentId: typeof event['agentId'] === 'string' ? event['agentId'] : this.handle.id,
          ...(event['error'] === undefined ? {} : { error: event['error'] }),
        });
        return;
      case 'compaction.cancelled':
        this.notify(COMPACTION_CANCELLED_NOTICE);
        return;
      case 'warning':
        if (typeof event['message'] === 'string') {
          this.notify({
            level: 'warning',
            title: event['message'],
            ...(typeof event['code'] === 'string' ? { code: event['code'] } : {}),
          });
        }
        return;
      case 'error':
        if (typeof event['message'] === 'string' && typeof event['code'] === 'string') {
          this.notify(errorNotice(event as unknown as Parameters<typeof errorNotice>[0]));
        }
        return;
      default:
        return;
    }
  }

  private onLoopEnvelope(envelope: AgentLoopEvent): void {
    if (this.beforeReplay !== undefined) return;
    const { event, turn } = envelope;
    const now = envelope.time;
    const rawType: string = event.type;
    if (rawType === 'llm.part_sealed') {
      const sealed = event as unknown as LlmPartSealedFrame;
      this.openParts.delete(`${sealed.turnId}:${sealed.step}:${sealed.block}`);
      this.applyCanonical(sealed, now);
      return;
    }
    if (rawType === 'step.observed' || rawType === 'session.turn_attribution_settled') {
      this.applyCanonical(event as unknown as CanonicalEvent, now);
      return;
    }
    switch (event.type) {
      case 'turn.started':
      case 'turn.resumed':
        this.applyCanonical({
          ...event,
          promptIds: event.promptIds.length > 0 ? event.promptIds : (turn?.promptIds ?? []),
        });
        return;
      case 'step.started':
        this.liveStepIds.set(`${event.turnId}:${event.step}`, event.stepId);
        this.applyCanonical(event, now);
        return;
      case 'llm.delta.part':
        this.trackStreamPart(event, now);
        if (this.liveTarget(event.turnId)?.turn.retry?.delay_ms === 0) this.applyCanonical(event, now);
        this.onStreamPart(event.turnId, event.block, event.part);
        return;
      case 'llm.delta.timing': {
        const { type: _type, turnId: _turnId, step: _step, ...timing } = event;
        this.liveStepTimings.set(`${event.turnId}:${event.step}`, { ...this.liveStepTimings.get(`${event.turnId}:${event.step}`), ...timing });
        return;
      }
      case 'llm.started':
        this.alignStepStart(event.turnId, event.step, now);
        return;
      case 'llm.requested':
        this.liveStepRequests.set(`${event.turnId}:${event.step}`, {
          protocol: event.provider,
          model: event.model,
          ...(event.thinkingEffort === undefined ? {} : { thinkingEffort: event.thinkingEffort }),
        });
        this.applyCanonical(event, now);
        return;
      case 'llm.retry':
        this.onLlmRetry(event);
        return;
      case 'llm.ended':
      case 'context.settled':
        this.applyCanonical(event, now);
        return;
      case 'message.appended':
        this.applyCanonical(event, now);
        if (event.source === 'llm') this.sealParts(event.turnId, event.step, now);
        return;
      case 'tool.started':
        this.sealParts(event.turnId, event.step, now);
        this.applyCanonical(event, now);
        return;
      case 'tool.delta':
        this.onToolDelta(event);
        if (hasAgentTaskAttribution(event.fields)) this.applyCanonical(event, now);
        return;
      case 'tool.ended':
        this.applyCanonical(event, now);
        return;
      case 'step.ended':
        this.sealParts(event.turnId, event.step, now);
        this.emitStepObserved(event.turnId, event.step, now);
        this.applyCanonical(event, now);
        this.liveStepIds.delete(`${event.turnId}:${event.step}`);
        this.liveStepTimings.delete(`${event.turnId}:${event.step}`);
        this.liveStepRequests.delete(`${event.turnId}:${event.step}`);
        return;
      case 'turn.ended': {
        this.sealTurnParts(event.turnId, now);
        const attribution = this.handle.accessor.get(ISessionRequestAttributionService);
        const summary = attribution.turnSummary(envelope.agentId, event.turnId);
        if (summary !== undefined && (summary.requestId !== undefined || summary.replyModel !== undefined || summary.modelSteps !== undefined)) {
          this.applyCanonical({
            type: TURN_ATTRIBUTION_SETTLED_TYPE,
            agentId: envelope.agentId,
            turnId: event.turnId,
            ...(summary.requestId === undefined ? {} : { requestId: summary.requestId }),
            ...(summary.replyModel === undefined ? {} : { replyModel: summary.replyModel }),
            ...(summary.modelSteps === undefined ? {} : { modelSteps: summary.modelSteps }),
          } as CanonicalEvent, now);
        }
        this.applyCanonical({
          ...event,
          promptIds: turn?.promptIds ?? [],
        } as CanonicalEvent, now);
        return;
      }
      case 'context.rejected':
      case 'hook.failed':
      case 'llm.delta.finish':
      case 'llm.delta.message_id':
      case 'llm.delta.request_id':
      case 'llm.delta.response_header':
      case 'llm.delta.tool_call_end':
      case 'llm.delta.usage':
      case 'llm.notice':
      case 'prompt.canceled':
      case 'prompt.notified':
      case 'prompt.reminded':
      case 'prompt.steered':
      case 'prompt.submitted':
      case 'system_prompt.settled':
      case 'tool.async_ended':
      case 'tools.settled':
        return;
    }
  }

  private trackStreamPart(
    event: Extract<LoopEmitted, { type: 'llm.delta.part' }>,
    now: number,
  ): void {
    if (event.part.type !== 'text' && event.part.type !== 'think') return;
    if (event.part.type === 'think' && event.part.hidden === true) return;
    const block = event.block ?? 0;
    const key = `${event.turnId}:${event.step}:${block}`;
    const existing = this.openParts.get(key);
    const delta = event.part.type === 'text' ? event.part.text : event.part.think;
    if (existing !== undefined) {
      existing.text += delta;
      existing.endedAt = now;
      return;
    }
    const stepId = this.liveStepIds.get(`${event.turnId}:${event.step}`) ?? `step-${event.turnId}-${event.step}`;
    this.openParts.set(key, {
      turnId: event.turnId,
      step: event.step,
      stepId,
      block,
      startedAt: now,
      endedAt: now,
      kind: event.part.type,
      text: delta,
      ...(event.part.type === 'think' ? { hidden: event.part.hidden } : {}),
    });
  }

  private sealParts(turnId: number, step: number | undefined, now: number): void {
    for (const [key, part] of Array.from(this.openParts)) {
      if (part.turnId !== turnId || (step !== undefined && part.step !== step)) continue;
      this.openParts.delete(key);
      if (part.text.length === 0) continue;
      const content: ContentPart = part.kind === 'text'
        ? { type: 'text', text: part.text }
        : { type: 'think', think: part.text, ...(part.hidden === undefined ? {} : { hidden: part.hidden }) };
      const sealed: LlmPartSealedFrame = {
        type: 'llm.part_sealed',
        turnId: part.turnId,
        step: part.step,
        stepId: part.stepId,
        block: part.block,
        part: content,
        startedAt: part.startedAt,
        durationMs: Math.max(0, part.endedAt - part.startedAt),
      };
      this.applyCanonical(sealed, now);
    }
  }

  private sealTurnParts(turnId: number, now: number): void {
    this.sealParts(turnId, undefined, now);
  }

  private alignStepStart(turnNumber: number, stepIndex: number, time: number): void {
    const turn = this.state.turns.findLast((candidate) => candidate.turn_number === turnNumber && candidate.status === 'running');
    const steps = turn === undefined ? undefined : this.state.steps[turn.turn_id];
    const step = steps?.at(-1);
    if (turn === undefined || steps === undefined || step === undefined || step.ended || step.index !== stepIndex || step.startedAt === time) return;
    const next = this.mutableStateFor({ type: 'step.started', turnId: turnNumber, step: stepIndex, stepId: step.id });
    const nextSteps = next.steps[turn.turn_id]!;
    nextSteps[nextSteps.length - 1] = { ...step, startedAt: time };
    this.commit(next);
  }

  private emitStepObserved(turnId: number, step: number, now: number): void {
    const key = `${turnId}:${step}`;
    const stepId = this.liveStepIds.get(key);
    if (stepId === undefined) return;
    const attribution = this.handle.accessor.get(ISessionRequestAttributionService);
    const modelStep = attribution.modelStep(this.handle.id, turnId, step);
    const requested = this.liveStepRequests.get(key);
    const timing = this.liveStepTimings.get(key);
    if (modelStep === undefined && requested === undefined && timing === undefined) return;
    const provider = modelStep?.providerName ?? modelStep?.provider;
    const protocol = modelStep?.provider ?? requested?.protocol;
    const model = requested?.model ?? modelStep?.model;
    const thinkingEffort = modelStep?.thinkingEffort ?? requested?.thinkingEffort;
    const observed: StepObservedFrame = {
      type: 'step.observed',
      turnId,
      step,
      stepId,
      ...(provider === undefined ? {} : { provider }),
      ...(protocol === undefined ? {} : { protocol }),
      ...(model === undefined ? {} : { model }),
      ...(thinkingEffort === undefined ? {} : { thinkingEffort }),
      ...(timing === undefined ? {} : { timing }),
    };
    this.applyCanonical(observed, now);
  }

  private rebuildFromRestored(): void {
    this.willReplay();
    try {
      const frames = this.handle.accessor.get(IAgentLoopService).restoredFrames();
      this.rebuildState(frames);
    } catch (error) {
      const kept = this.beforeReplay;
      this.beforeReplay = undefined;
      if (kept !== undefined) this.state = settleOrphanTurns(kept, this.runningWork());
      this.handle.accessor.get(ILogService).warn('conversation rebuild from restored frames failed', {
        agentId: this.handle.id,
        error,
      });
    }
    if (this.started) this.flush();
  }

  private willReplay(): void {
    this.beforeReplay ??= this.state;
    this.dropLive(() => true);
    this.tools.clear();
  }

  private runningWork(): RunningWork {
    const loop = this.handle.accessor.get(IAgentLoopService).snapshot();
    return { turnNumber: loop.state === 'running' ? loop.activeTurnId : undefined };
  }

  private applyCanonical(event: CanonicalEvent, time = Date.now()): void {
    if (this.beforeReplay !== undefined) return;
    const next = this.mutableStateFor(event);
    reduceConversationFrame(next, { seq: ++this.liveSeq, time, event });
    this.commit(next);
  }

  private mutableStateFor(event: CanonicalEvent): ConversationState {
    const current = this.state;
    const next: ConversationState = {
      ...current,
      turns: [...current.turns],
      feedbackAttribution: new Map(current.feedbackAttribution),
      steps: { ...current.steps },
      tools: { ...current.tools },
      interactions: { ...current.interactions },
      anchors: [...current.anchors],
      implicitlyEnded: { ...current.implicitlyEnded },
      provisionalEnds: { ...current.provisionalEnds },
      promptTurnNumbers: new Map(current.promptTurnNumbers),
      stepParts: { ...current.stepParts },
      stepNextBlock: { ...current.stepNextBlock },
      stepIds: { ...current.stepIds },
      stepSettlements: { ...current.stepSettlements },
      stepObserved: { ...current.stepObserved },
      pendingAgentRefs: new Map(current.pendingAgentRefs),
      modelContext: { ...current.modelContext },
      pendingModelContext: [...current.pendingModelContext],
    };
    const eventTurnId = 'turnId' in event && typeof event.turnId === 'number' ? event.turnId : undefined;
    const pendingTurnNumber = current.pendingPrompt?.turnNumber;
    const openId = current.openTurnId;
    next.turns = next.turns.map((turn, index) => {
      const targeted = turn.turn_id === openId ||
        (eventTurnId !== undefined && turn.turn_number === eventTurnId) ||
        (pendingTurnNumber !== undefined && turn.turn_number === pendingTurnNumber) ||
        index === next.turns.length - 1;
      if (!targeted) return turn;
      const cloned = { ...turn, items: turn.items.map((item) => ({ ...item })), steps: [...turn.steps] };
      if (current.steps[turn.turn_id] !== undefined) next.steps[turn.turn_id] = [...current.steps[turn.turn_id]!];
      if (current.modelContext[turn.turn_id] !== undefined) next.modelContext[turn.turn_id] = [...current.modelContext[turn.turn_id]!];
      return cloned;
    });
    return next;
  }

  private commit(next: ConversationState): void {
    this.state = next;
    if (!this.started || this.beforeReplay !== undefined) return;
    this.flush();
  }

  private flush(): void {
    this.flushQueued = false;
    if (this.disposed || this.beforeReplay !== undefined) return;
    const live = new Map(this.live);
    const next = this.state.turns;
    if (this.sent !== next) {
      const previous = this.sent;
      this.sent = next;
      this.flushTurns(previous, next, { send: (event) => { this.emitTo(false, event); }, live, owner: true });
    }
    const nextDebug = this.debugTurnsOf(this.state);
    if (this.sentDebug !== nextDebug) {
      const previous = this.sentDebug;
      this.sentDebug = nextDebug;
      this.flushTurns(previous, nextDebug, { send: (event) => { this.emitTo(true, event); }, live, owner: false });
    }
    if (this.sentSnapshot !== this.state.modelContextSnapshot) {
      this.sentSnapshot = this.state.modelContextSnapshot;
      this.emitTo(true, { type: 'model_context.snapshot', ...this.sentSnapshot });
    }
  }

  private flushTurns(previous: readonly DebugConversationTurn[], next: readonly DebugConversationTurn[], target: FlushTarget): void {
    const nextById = new Map(next.map((turn) => [turn.turn_id, turn]));
    const removed = previous.filter((turn) => !nextById.has(turn.turn_id)).map((turn) => turn.turn_id);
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
      const before = previousById.get(turn.turn_id);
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

  private emitTurnChanges(before: DebugConversationTurn | undefined, turn: DebugConversationTurn, target: FlushTarget): void {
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

  private emitItemChanges(before: DebugConversationTurn | undefined, turn: DebugConversationTurn, target: FlushTarget): void {
    const previous = new Map<string, DebugConversationItem>(before?.items.map((item) => [item.item_id, item]));
    const kept = new Set(turn.items.map((item) => item.item_id));
    for (const itemId of previous.keys()) {
      if (!kept.has(itemId)) target.send({ type: 'item.removed', turn_id: turn.turn_id, item_id: itemId });
    }
    for (const item of turn.items) {
      const old = previous.get(item.item_id);
      if (old === item) continue;
      if (item.type === 'model_context') {
        if (old === undefined) target.send({ type: 'item.ended', turn_id: turn.turn_id, item });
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
        if (sameJson({ ...before, debug: undefined }, { ...after, debug: undefined })) {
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
    for (const [key, part] of this.openParts) {
      if (part.turnId === turnId && part.step === event.step) this.openParts.delete(key);
    }
    const target = this.liveTarget(turnId);
    if (target !== undefined) {
      const stepId = target.stepId;
      this.dropLive((entry) => entry.stepId === stepId);
    }
    if (event.reason === 'recovery') return;
    this.applyCanonical(event);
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

  private onToolDelta(event: Extract<LoopEmitted, { type: 'tool.delta' }>): void {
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
    this.flushPending();
    this.emit({ type: 'notice', ...notice });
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

  private async withLoadedMedia(turn: DebugConversationTurn): Promise<DebugConversationTurn> {
    const refs = new Map<string, Media['kind']>();
    for (const media of turn.items.flatMap(mediaOf)) {
      if (media.kind !== 'file' && media.url?.startsWith(BLOBREF_PREFIX) === true) refs.set(media.url, media.kind);
    }
    if (refs.size === 0) return turn;
    const loaded = new Map<string, string>();
    await Promise.all([...refs].map(async ([ref, kind]) => {
      const url = await this.loadBlob(ref, kind);
      if (url !== undefined) loaded.set(ref, url);
    }));
    return loaded.size === 0 ? turn : { ...turn, items: turn.items.map((item) => withLoadedUrls(item, loaded)) };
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

function opensWithUserInput(turn: ConversationTurn): boolean {
  const opener = turn.items.find((item) => item.type === 'user_message' && item.placement === 'opener');
  return turn.kind === 'agent' && opener?.type === 'user_message' && UNDOABLE_ORIGINS.has(opener.origin.kind);
}

function headerOf(turn: DebugConversationTurn): ConversationTurnHeader {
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

function mediaOf(item: DebugConversationItem): readonly { readonly kind: Media['kind'] | 'file'; readonly url?: string }[] {
  if (item.type === 'user_message') return item.attachments;
  return item.type === 'tool_call' ? item.media ?? [] : [];
}

function withLoadedUrls(item: DebugConversationItem, loaded: ReadonlyMap<string, string>): DebugConversationItem {
  const swap = <M extends { readonly url?: string; readonly media_type?: string }>(media: M): M => {
    const url = media.url === undefined ? undefined : loaded.get(media.url);
    return url === undefined ? media : { ...media, url, media_type: mediaTypeOf(url) };
  };
  if (item.type === 'user_message') return { ...item, attachments: item.attachments.map(swap) };
  return item.type === 'tool_call' && item.media !== undefined ? { ...item, media: item.media.map(swap) } : item;
}

function turnBytes(turn: DebugConversationTurn): number {
  return Buffer.byteLength(JSON.stringify(turn)) + 1;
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
