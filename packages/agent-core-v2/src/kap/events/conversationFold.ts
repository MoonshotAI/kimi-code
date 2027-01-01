import { createHash } from 'node:crypto';

import { retryErrorFields } from '#/_base/utils/retry';
import { toKimiErrorPayload } from '#/_base/errors/serialize';
import { turnStartingBlockedError } from '#/agent/loop/outcome';
import type { CanonicalReplayFrame, StepObservedFrame } from '#/wire/v1x/index';
import { annotateBundledSkillParts, isSkillActivationPart, stripBundledSkillBlocks } from '@moonshot-ai/core/llm/origin';
import type { ContentPart } from '@moonshot-ai/core/llm/message';
import type { LoopEmitted, LoopLlmSettlement } from '@moonshot-ai/core/loop/index';

import {
  isCrashedReason,
  isInterruptedOnResumeContent,
  isUndoAnchorOrigin,
  isUserCancelReason,
  isUserInterruptedToolContent,
  isUserPromptSubmitHookPart,
  messageToFold,
  parseModelSteps,
  stepEndFromCanonical,
  stepFinishReason,
  toolResultParts,
  type FoldCanonicalEvent,
  type FoldMessage,
  type TurnModelStep,
  type TurnReplyModel,
} from './canonicalFrames';

import {
  conversationContinuationSchema,
  type AgentRef,
  type CompactionItem,
  type ConversationItem,
  type ConversationOutcome,
  type ConversationTurn,
  type ErrorInfo,
  type NotificationItem,
  type ToolCallItem,
  type TurnEndReason,
  type UserMessageItem,
} from '../protocol/conversation';
import {
  agentRefOf,
  contentItem,
  endToolCall,
  errorInfoOf,
  isPlanTool,
  isoTime,
  notificationItem,
  promptIdsOf,
  refreshToolCall,
  requestDebug,
  retryStateOf,
  stepSummary,
  toolCallItem,
  totalUsage,
  userMessageItem,
  type ToolInteraction,
} from './conversationItems';
import {
  modelContextToolsOf,
  type ModelContextEntry,
  type ModelContextItem,
  type ModelContextSnapshot,
} from './modelContext';
import { parseTaskNotifications, plainTaskNotification } from './taskNotifications';

export interface TurnEnd {
  readonly outcome: ConversationOutcome;
  readonly reason?: TurnEndReason;
  readonly error?: ErrorInfo;
}

export interface ConversationFork {
  readonly source: 'btw' | 'fork';
  readonly forkedFrom: string;
}

export interface StepTrack {
  readonly id: string;
  readonly index: number;
  readonly startedAt: number;
  ended: boolean;
  failed?: boolean;
  interruptReason?: string;
}

export interface ToolTrack {
  turnId?: string;
  interaction?: ToolInteraction;
  planDisplay?: unknown;
}

type CompactionDetails = Pick<
  CompactionItem,
  'trigger' | 'instruction' | 'summary' | 'tokens_before' | 'tokens_after' | 'compacted_count'
>;

export interface PendingPrompt {
  readonly turnNumber?: number;
  readonly promptId?: string;
  readonly originKind?: string;
}

interface UndoAnchor {
  readonly turnId: string;
  readonly itemCount: number;
  readonly stepCount: number;
  readonly contextCount: number;
}

export interface FeedbackTurnAttribution {
  readonly requestId?: string;
  readonly replyModel?: TurnReplyModel;
  readonly modelSteps?: readonly TurnModelStep[];
}

export interface ConversationState {
  readonly agentId: string;
  readonly debug: boolean;
  fork?: ConversationFork;
  inheriting: boolean;
  clock: number;
  turns: ConversationTurn[];
  readonly feedbackAttribution: Map<string, FeedbackTurnAttribution>;
  steps: Record<string, StepTrack[]>;
  tools: Record<string, ToolTrack>;
  interactions: Record<string, string>;
  nextOrdinal: number;
  openTurnId?: string;
  pendingPrompt?: PendingPrompt;
  pendingSteers: number;
  anchors: UndoAnchor[];
  implicitlyEnded: Record<string, true>;
  provisionalEnds: Record<string, TurnEnd>;
  recordsTurnEnds: boolean;
  trailingRejectedPrompt: boolean;
  awaitingContinuationTurnNumber?: number;
  latestPromptId?: string;
  promptTurnNumbers: Map<string, number>;
  stepParts: Record<string, number>;
  stepNextBlock: Record<string, number>;
  stepIds: Record<string, string>;
  stepSettlements: Record<string, LoopLlmSettlement>;
  stepObserved: Record<string, StepObservedFrame>;
  pendingAgentRefs: Map<string, AgentRef[]>;
  compaction?: CompactionDetails;
  modelContext: Record<string, ModelContextEntry[]>;
  pendingModelContext: ModelContextItem[];
  modelContextSeq: number;
  modelContextSnapshot: ModelContextSnapshot;
}

export function createConversationState(agentId: string, fork?: ConversationFork, debug = false): ConversationState {
  return {
    agentId,
    debug,
    fork,
    inheriting: fork !== undefined,
    clock: 0,
    turns: [],
    feedbackAttribution: new Map(),
    steps: {},
    tools: {},
    interactions: {},
    nextOrdinal: 0,
    pendingSteers: 0,
    anchors: [],
    implicitlyEnded: {},
    provisionalEnds: {},
    recordsTurnEnds: false,
    trailingRejectedPrompt: false,
    promptTurnNumbers: new Map(),
    stepParts: {},
    stepNextBlock: {},
    stepIds: {},
    stepSettlements: {},
    stepObserved: {},
    pendingAgentRefs: new Map(),
    modelContext: {},
    pendingModelContext: [],
    modelContextSeq: 0,
    modelContextSnapshot: {},
  };
}

const COMPLETED: TurnEnd = { outcome: 'completed' };
const TASK_ORIGIN_KINDS: ReadonlySet<string> = new Set(['task', 'background_task', 'task_notification']);
const TURN_OPENING_SYSTEM_TRIGGERS: ReadonlySet<string> = new Set(['goal_continuation', 'subagent']);

function stepKey(turnId: number, step: number): string {
  return `${turnId}:${step}`;
}

export function reduceConversationFrame(
  state: ConversationState,
  frame: CanonicalReplayFrame,
  persistedTurnError?: unknown,
): void {
  const event = frame.event as FoldCanonicalEvent;
  if (applyModelContextFrame(state, event)) return;
  const time = Number.isFinite(frame.time) ? frame.time : state.clock;
  state.clock = time;
  if (state.fork !== undefined) {
    addForkBoundary(state, state.fork, time);
    state.fork = undefined;
  }
  if (state.inheriting) {
    if (event.type !== 'turn.started' && event.type !== 'turn.resumed') return;
    state.inheriting = false;
  }
  switch (event.type) {
    case 'turn.started':
    case 'turn.resumed': {
      state.trailingRejectedPrompt = false;
      state.pendingSteers = 0;
      const promptId = event.promptIds[0];
      const turnNumber = event.turnId;
      state.awaitingContinuationTurnNumber =
        event.trigger === 'continue' && promptId === undefined ? turnNumber : undefined;
      if (promptId !== undefined) {
        state.latestPromptId = promptId;
        state.promptTurnNumbers.set(promptId, turnNumber);
      }
      state.pendingPrompt = { turnNumber, promptId };
      return;
    }
    case 'message.appended': {
      if (event.message.role === 'assistant' && event.source === 'llm') {
        const turn = turnForNumber(state, event.turnId, time);
        const activeStep = state.steps[turn.turn_id]?.at(-1);
        if (activeStep !== undefined && !activeStep.ended && (event.step === undefined || activeStep.index === event.step)) {
          return;
        }
      }
      if (event.message.role === 'tool' && event.source === 'tool' && event.message.attributes?.isError === true) {
        if (isInterruptedOnResumeContent(event.message.content)) {
          const found = findToolCall(state, event.message.toolCallId);
          if (found !== undefined && found.item.status !== 'ended') {
            endToolCall(found.item, event.message.content, 'interrupted', undefined, time);
            refreshTool(state, found.item);
          }
          return;
        }
      }
      applyMessage(state, messageToFold(event.message, event.promptId), time);
      return;
    }
    case 'step.started':
      applyStepBegin(state, event.turnId, event.step, event.stepId, time);
      return;
    case 'llm.part_sealed':
      applyContentPart(state, event, time);
      return;
    case 'tool.started':
      applyToolCall(state, event.turnId, event.step, event.toolCall.id, event.toolCall.name, event.args ?? safeToolArgs(event.toolCall.arguments), event.display, time);
      return;
    case 'tool.delta': {
      const agentId = agentIdFromToolFields(event.fields);
      if (agentId !== undefined) {
        const existing = findToolCall(state, event.toolCallId)?.item.agent_refs
          ?? state.pendingAgentRefs.get(event.toolCallId)
          ?? [];
        if (!existing.some((ref) => ref.agent_id === agentId)) {
          attachAgentRef(state, event.toolCallId, agentRefOf(agentId, undefined, undefined));
        }
      }
      return;
    }
    case 'tool.ended': {
      if (event.detached) return;
      const found = findToolCall(state, event.toolCallId);
      if (found === undefined) return;
      const result = toolResultParts(event.outcome);
      if (event.outcome.type === 'aborted' || (result.isError && isUserInterruptedToolContent(result.content))) {
        if (event.outcome.type === 'aborted') {
          state.provisionalEnds[found.turn.turn_id] ??= {
            outcome: 'interrupted',
            reason: isUserCancelReason(event.outcome.reason) ? 'user_cancelled' : 'aborted',
          };
        }
        if (found.item.status !== 'ended') {
          endToolCall(found.item, result.content, 'interrupted', result.note, time);
          refreshTool(state, found.item);
          attachOutputAgentRefs(state, found.item, result.content);
        }
        return;
      }
      finishToolCall(state, found, result.content, result.isError, result.note, time, false);
      attachOutputAgentRefs(state, found.item, result.content);
      return;
    }
    case 'llm.ended':
      state.stepSettlements[stepKey(event.turnId, event.step)] = event.outcome;
      return;
    case 'step.observed': {
      state.stepObserved[stepKey(event.turnId, event.step)] = event;
      if (!state.debug) return;
      const stepId = state.stepIds[stepKey(event.turnId, event.step)];
      const found = findStep(state, stepId);
      if (found === undefined || !found.step.ended) return;
      const key = stepKey(event.turnId, event.step);
      const last = found.turn.items.findLast((item) => item.step_index === found.step.index);
      if (last !== undefined) {
        const finishReason = last.debug?.finish_reason
          ?? found.turn.steps.find((summary) => summary.index === found.step.index)?.finish_reason
          ?? 'end_turn';
        last.debug = requestDebug({
          ...stepEndFromCanonical({ type: 'done' }, state.stepSettlements[key], event),
          finishReason,
        });
      }
      return;
    }
    case 'step.ended':
      applyStepEnd(state, event.turnId, event.step, event.outcome, time);
      return;
    case 'llm.requested': {
      const turn = findTurnByNumber(state, event.turnId) ?? unnumberedOpenTurn(state);
      if (turn?.retry !== undefined) turn.retry = turn.retry.next_attempt === event.attempt ? { ...turn.retry, delay_ms: 0 } : undefined;
      return;
    }
    case 'llm.delta.part': {
      const turn = findTurnByNumber(state, event.turnId) ?? unnumberedOpenTurn(state);
      if (turn !== undefined) turn.retry = undefined;
      return;
    }
    case 'llm.retry': {
      if (event.reason === 'recovery') return;
      const fields = retryErrorFields(event.error);
      applyStepRetrying(state, {
        turnId: event.turnId,
        failedAttempt: event.failedAttempt,
        nextAttempt: event.nextAttempt,
        maxAttempts: event.maxAttempts,
        delayMs: event.delayMs,
        errorName: fields.errorName,
        errorMessage: fields.errorMessage,
        statusCode: fields.statusCode,
      });
      return;
    }
    case 'session.turn_attribution_settled': {
      const turn = findTurnByNumber(state, event.turnId) ?? openTurn(state);
      if (turn === undefined) return;
      const modelSteps = parseModelSteps(event.modelSteps);
      const requestId = stringField(event.requestId);
      const replyModel = feedbackReplyModel(event.replyModel);
      state.feedbackAttribution.set(turn.turn_id, {
        ...(requestId === undefined ? {} : { requestId }),
        ...(replyModel === undefined ? {} : { replyModel }),
        ...(modelSteps === undefined ? {} : { modelSteps }),
      });
      return;
    }
    case 'turn.ended': {
      const outcome = event.outcome;
      const reason = outcome.type === 'done' ? 'completed'
        : outcome.type === 'aborted' ? 'cancelled'
        : outcome.type === 'blocked'
          ? (outcome.at === 'turn.starting' && outcome.cause.reason !== 'blocked' ? 'failed' : 'blocked')
          : 'failed';
      const liveError = outcome.type === 'failed'
        ? (outcome.error === undefined ? undefined : toKimiErrorPayload(outcome.error))
        : outcome.type === 'blocked'
          ? (outcome.at === 'turn.starting'
              ? toKimiErrorPayload(turnStartingBlockedError(outcome.cause))
              : { code: 'internal', message: outcome.cause.message ?? outcome.cause.reason })
          : undefined;
      const error = persistedTurnError ?? liveError;
      const rawPromptIds = (event as { readonly promptIds?: unknown }).promptIds;
      const target = findTurnByNumber(state, event.turnId) ?? unnumberedOpenTurn(state);
      if (outcome.type === 'aborted' && !isUserCancelReason(outcome.reason) && !isCrashedReason(outcome.reason)) {
        if (target?.status === 'running') {
          state.provisionalEnds[target.turn_id] = { outcome: 'interrupted', reason: 'aborted' };
        }
      }
      if (target !== undefined) {
        const openStep = state.steps[target.turn_id]?.at(-1);
        if (openStep !== undefined && !openStep.ended) {
          const stepOutcome: Extract<LoopEmitted, { type: 'step.ended' }>['outcome'] = outcome.type === 'done'
            ? { type: 'done' }
            : outcome.type === 'failed'
              ? { type: 'failed', error: outcome.error }
              : outcome.type === 'blocked'
                ? { type: 'failed', error: persistedTurnError }
                : { type: 'aborted', reason: outcome.reason };
          applyStepEnd(state, event.turnId, openStep.index, stepOutcome, time);
        }
      }
      applyTurnEnded(state, {
        turnId: event.turnId,
        reason,
        ...(error === undefined ? {} : { error }),
        ...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
        ...(event.continuation === undefined ? {} : { continuation: event.continuation }),
        ...(Array.isArray(rawPromptIds) ? { promptIds: rawPromptIds.filter((id): id is string => typeof id === 'string') } : {}),
      }, time);
      return;
    }
    case 'prompt.steered': {
      applySteer(state, event);
      return;
    }
    case 'prompt.completed': {
      const promptId = stringField(event.promptId);
      if (event.reason === 'blocked' || event.reason === 'failed') {
        applyPromptRejected(state, promptId, event.reason === 'blocked', time);
      } else {
        state.awaitingContinuationTurnNumber = undefined;
      }
      if (promptId !== undefined) state.promptTurnNumbers.delete(promptId);
      return;
    }
    case 'prompt.aborted': {
      state.awaitingContinuationTurnNumber = undefined;
      const promptId = stringField(event.promptId);
      if (promptId !== undefined) state.promptTurnNumbers.delete(promptId);
      return;
    }
    case 'interaction.request':
      applyInteractionRequest(state, event, time);
      return;
    case 'interaction.resolved':
      applyInteractionResolved(state, event);
      return;
    case 'subagent.spawned':
      applySubagentSpawned(state, event);
      return;
    case 'agent.opened':
      applyAgentOpened(state, event);
      return;
    case 'task.started':
      applyTaskStarted(state, event);
      return;
    case 'compaction.started':
      state.compaction = {
        trigger: event.trigger === 'manual' ? 'manual' : 'auto',
        instruction: event.instruction,
      };
      return;
    case 'compaction.completed': {
      if (event.result !== undefined) {
        applyCompactionSummary(state, event.result as unknown as Record<string, unknown>, time);
      }
      completeCompaction(state, time);
      return;
    }
    case 'compaction.cancelled':
      cancelCompaction(state, { error: event.error }, time);
      return;
    case 'context.settled': {
      if (event.reason === 'clear') clearConversation(state);
      return;
    }
    case 'config.update':
    case 'context.rejected':
    case 'hook.failed':
    case 'llm.delta.finish':
    case 'llm.delta.message_id':
    case 'llm.delta.request_id':
    case 'llm.delta.response_header':
    case 'llm.delta.timing':
    case 'llm.delta.tool_call_end':
    case 'llm.delta.usage':
    case 'llm.notice':
    case 'llm.started':
    case 'llm.tools_snapshot':
    case 'profile.bind':
    case 'prompt.canceled':
    case 'prompt.notified':
    case 'prompt.reminded':
    case 'prompt.submitted':
    case 'system_prompt.settled':
    case 'tool.async_ended':
    case 'tools.settled':
      return;
  }
}

function applyModelContextFrame(state: ConversationState, event: FoldCanonicalEvent): boolean {
  if (event.type === 'system_prompt.settled' || event.type === 'profile.bind' || event.type === 'config.update') {
    const systemPrompt = event.systemPrompt;
    if (typeof systemPrompt === 'string' && systemPrompt !== state.modelContextSnapshot.system_prompt) {
      state.modelContextSnapshot = { ...state.modelContextSnapshot, system_prompt: systemPrompt };
    }
    return true;
  }
  if (event.type === 'tools.settled' || event.type === 'llm.tools_snapshot') {
    const tools = modelContextToolsOf(event.tools);
    if (tools !== undefined) state.modelContextSnapshot = { ...state.modelContextSnapshot, tools };
    return true;
  }
  return false;
}

function safeToolArgs(raw: string | null): unknown {
  return raw === null ? undefined : parseArguments(raw);
}

export interface RunningWork {
  readonly turnNumber?: number;
}

export function settleOrphanTurns(state: ConversationState, running: RunningWork = {}): ConversationState {
  const orphaned = (turn: ConversationTurn): boolean =>
    turn.status === 'running' && (turn.turn_number === undefined || turn.turn_number !== running.turnNumber);
  const staleContinuation =
    state.awaitingContinuationTurnNumber !== undefined &&
    (running.turnNumber === undefined || state.awaitingContinuationTurnNumber !== running.turnNumber);
  if (!state.turns.some(orphaned)) {
    return staleContinuation ? { ...state, awaitingContinuationTurnNumber: undefined } : state;
  }
  const next: ConversationState = {
    ...state,
    turns: [...state.turns],
    tools: { ...state.tools },
    provisionalEnds: { ...state.provisionalEnds },
    awaitingContinuationTurnNumber: staleContinuation ? undefined : state.awaitingContinuationTurnNumber,
  };
  next.turns.forEach((turn, index) => {
    if (!orphaned(turn)) return;
    const settled = structuredClone(turn);
    for (const item of settled.items) {
      const track = item.type === 'tool_call' ? next.tools[item.item_id] : undefined;
      if (track !== undefined) next.tools[item.item_id] = structuredClone(track);
    }
    next.turns[index] = settled;
    endTurn(next, settled, state.recordsTurnEnds ? { outcome: 'interrupted', reason: 'aborted' } : COMPLETED, state.clock);
  });
  return next;
}

export function undoConversationTurns(state: ConversationState, count: number): ConversationState {
  const anchor = state.anchors.at(-count);
  if (anchor === undefined) return state;
  state.anchors.splice(state.anchors.length - count);
  const anchorIndex = state.turns.findIndex((turn) => turn.turn_id === anchor.turnId);
  if (anchorIndex === -1) return state;
  if (anchor.itemCount > 0) {
    const turn = state.turns[anchorIndex]!;
    const steps = state.steps[turn.turn_id] ?? [];
    turn.items.splice(anchor.itemCount);
    state.modelContext[turn.turn_id]?.splice(anchor.contextCount);
    steps.splice(anchor.stepCount);
    turn.steps = turn.steps.filter((summary) => steps.some((step) => step.ended && step.index === summary.index));
    turn.usage = totalUsage(turn.steps);
    const modelSteps = state.feedbackAttribution.get(turn.turn_id)?.modelSteps;
    if (modelSteps === undefined) {
      state.feedbackAttribution.delete(turn.turn_id);
    } else {
      const retained = new Set(steps.map(step => step.index));
      state.feedbackAttribution.set(turn.turn_id, { modelSteps: modelSteps.filter(entry => retained.has(entry.step)) });
    }
  }
  const cutIndex = anchor.itemCount > 0 ? anchorIndex + 1 : anchorIndex;
  const removed = new Set(state.turns.splice(cutIndex).map((turn) => turn.turn_id));
  state.nextOrdinal = (state.turns.at(-1)?.ordinal ?? -1) + 1;
  for (const turnId of removed) {
    delete state.steps[turnId];
    delete state.modelContext[turnId];
    state.feedbackAttribution.delete(turnId);
  }
  state.stepIds = {};
  state.stepSettlements = {};
  state.stepObserved = {};
  for (const turn of state.turns) {
    for (const step of state.steps[turn.turn_id] ?? []) {
      if (turn.turn_number !== undefined) state.stepIds[stepKey(turn.turn_number, step.index)] = step.id;
    }
  }
  for (const toolCallId of Object.keys(state.tools)) {
    if (findToolCall(state, toolCallId) === undefined) delete state.tools[toolCallId];
  }
  for (const [interactionId, toolCallId] of Object.entries(state.interactions)) {
    if (state.tools[toolCallId] === undefined) delete state.interactions[interactionId];
  }
  if (state.openTurnId !== undefined && removed.has(state.openTurnId)) state.openTurnId = undefined;
  state.pendingPrompt = undefined;
  state.latestPromptId = undefined;
  state.pendingSteers = 0;
  state.trailingRejectedPrompt = false;
  state.awaitingContinuationTurnNumber = undefined;
  state.promptTurnNumbers.clear();
  state.pendingModelContext = [];
  return state;
}

function applyMessage(state: ConversationState, message: FoldMessage | undefined, time: number): void {
  if (message === undefined) return;
  if (message.role === 'assistant') {
    applyLegacyAssistant(state, message, time);
    return;
  }
  if (message.role === 'tool') {
    applyLegacyToolResult(state, message, time);
    return;
  }
  if (message.role !== 'user') {
    const tools = modelContextToolsOf(message.tools);
    if (tools !== undefined) recordModelContext(state, time, { source: 'tool_schema', text: textOf(message.content, '\n'), tools });
    return;
  }
  const origin = message.origin;
  const kind: string | undefined = origin?.kind;
  if (origin?.kind === 'injection') {
    recordModelContext(state, time, { source: 'reminder', name: origin.variant, text: textOf(message.content, '\n') });
    const turnNumber = openTurn(state)?.turn_number ?? state.pendingPrompt?.turnNumber;
    if (message.id !== undefined && turnNumber !== undefined) state.promptTurnNumbers.set(message.id, turnNumber);
    return;
  }
  const pending = state.pendingPrompt;
  if (
    pending !== undefined &&
    ((pending.promptId !== undefined && message.id !== undefined && pending.promptId !== message.id) ||
      (pending.originKind !== undefined && pending.originKind !== (kind ?? 'user')))
  ) {
    state.pendingPrompt = undefined;
  }
  if (kind === 'compaction_summary') {
    appendCompaction(state, { trigger: 'auto', summary: textOf(message.content) }, time);
    return;
  }
  const steered = state.pendingSteers > 0;
  if (steered) state.pendingSteers -= 1;
  if ((origin?.kind === 'skill_activation' || origin?.kind === 'plugin_command') && origin.trigger !== 'user-slash') {
    recordModelContext(state, time, { source: 'skill', name: origin.skillName, path: origin.skillPath, text: textOf(message.content, '\n') });
    return;
  }
  const notification = kind !== undefined && TASK_ORIGIN_KINDS.has(kind);
  const open = openTurn(state);
  if (notification && state.pendingPrompt === undefined) {
    const turn = open ?? addTurn(state, time);
    turn.items.push(...notificationItems(turn, message, time));
    if (open === undefined) endTurn(state, turn, COMPLETED, time);
    return;
  }
  const inTurn = origin !== undefined && 'inTurn' in origin && origin.inTurn === true;
  if (inTurn || (steered && state.pendingPrompt === undefined && open !== undefined)) {
    const turn = open ?? addTurn(state, time);
    if (isUndoAnchorOrigin(message.origin)) {
      state.anchors.push({
        turnId: turn.turn_id,
        itemCount: turn.items.length,
        stepCount: state.steps[turn.turn_id]?.length ?? 0,
        contextCount: state.modelContext[turn.turn_id]?.length ?? 0,
      });
    }
    turn.items.push(userMessage(message.id ?? nextItemId(turn), 'steer', message.id, message, time));
    recordUserMessageContext(state, turn, message, time);
    if (open === undefined) endTurn(state, turn, COMPLETED, time);
    return;
  }
  if ((kind === 'system_trigger' || kind === 'retry') && state.pendingPrompt === undefined) {
    const name = (origin as { name?: unknown } | undefined)?.name;
    if (typeof name !== 'string' || !TURN_OPENING_SYSTEM_TRIGGERS.has(name)) {
      recordModelContext(state, time, { source: 'trigger', name: typeof name === 'string' ? name : kind, text: textOf(message.content, '\n') });
      return;
    }
  }
  const owned = state.pendingPrompt !== undefined;
  const promptId = message.id ?? state.pendingPrompt?.promptId;
  const turn = owned ? startTurn(state, time) : addTurn(state, time);
  if (isUndoAnchorOrigin(message.origin)) state.anchors.push({ turnId: turn.turn_id, itemCount: 0, stepCount: 0, contextCount: 0 });
  if (notification) {
    turn.items.push(...notificationItems(turn, message, time));
  } else {
    turn.items.push(userMessage(promptId ?? nextItemId(turn), 'opener', promptId, message, time));
    recordUserMessageContext(state, turn, message, time);
  }
  if (!owned) endTurn(state, turn, COMPLETED, time);
}

function recordUserMessageContext(state: ConversationState, turn: ConversationTurn, message: FoldMessage, time: number): void {
  const origin = message.origin;
  if (origin?.kind === 'retry' || (origin?.kind === 'system_trigger' && origin.name !== 'subagent')) {
    const name = origin.kind === 'retry' ? 'retry' : origin.name;
    recordModelContext(state, time, { source: 'trigger', name, text: textOf(message.content, '\n') }, turn);
    return;
  }
  const bundled = origin?.kind === 'user' ? origin.skillActivations ?? [] : [];
  for (const part of annotateBundledSkillParts(message.content, bundled)) {
    if (part.type !== 'text') continue;
    if (isSkillActivationPart(part)) {
      const activation = bundled.find((entry) => entry.activationId === part.meta?.['activationId']);
      recordModelContext(state, time, { source: 'skill', name: activation?.skillName, path: activation?.skillPath, text: part.text }, turn);
    } else if (isUserPromptSubmitHookPart(part)) {
      recordModelContext(state, time, { source: 'hook', name: 'UserPromptSubmit', text: part.text }, turn);
    }
  }
}

function recordModelContext(
  state: ConversationState,
  time: number,
  fields: Pick<ModelContextItem, 'source' | 'name' | 'path' | 'text' | 'tools'>,
  turn: ConversationTurn | undefined = openTurn(state),
): void {
  if (fields.text.trim().length === 0 && fields.tools === undefined) return;
  const item: ModelContextItem = {
    type: 'model_context',
    item_id: `ctx_${state.modelContextSeq++}`,
    status: 'ended',
    created_at: isoTime(time),
    ...fields,
  };
  if (turn === undefined) {
    state.pendingModelContext.push(item);
    return;
  }
  const entries = state.modelContext[turn.turn_id] ?? [];
  entries.push({ at: turn.items.length, item });
  state.modelContext[turn.turn_id] = entries;
}

function userMessage(
  id: string,
  placement: UserMessageItem['placement'],
  promptId: string | undefined,
  message: FoldMessage,
  time: number,
): UserMessageItem {
  const origin = message.origin;
  const hidden = origin?.kind === 'retry' || (origin?.kind === 'system_trigger' && origin.name !== 'subagent');
  const content = hidden ? [] : stripBundledSkillBlocks(message).filter((part) => !isUserPromptSubmitHookPart(part));
  return userMessageItem(id, placement, promptId, origin, content, time);
}

function notificationItems(turn: ConversationTurn, message: FoldMessage, time: number): NotificationItem[] {
  const baseId = message.id ?? nextItemId(turn);
  const text = textOf(message.content, '\n');
  const parsed = parseTaskNotifications(text);
  const origin = message.origin as { readonly kind?: string; readonly taskId?: unknown } | undefined;
  const notifications = parsed.length > 0 || text.trim() === ''
    ? parsed
    : [plainTaskNotification(origin?.kind ?? 'task', stringField(origin?.taskId) ?? '', text.trim())];
  return notifications.map((notification, index) =>
    notificationItem(index === 0 ? baseId : `${baseId}:${index}`, notification, time),
  );
}

function applyLegacyAssistant(
  state: ConversationState,
  message: FoldMessage & { readonly role: 'assistant'; readonly toolCalls?: readonly import('@moonshot-ai/core/llm/message').ToolCall[] },
  time: number,
): void {
  const open = openTurn(state);
  const ownerless = open === undefined && state.pendingPrompt === undefined;
  const turn = open ?? (ownerless ? addTurn(state, time) : startTurn(state, time));
  for (const part of message.content) {
    const item = contentItem(part, nextItemId(turn), undefined, time);
    if (item !== undefined) turn.items.push(item);
  }
  for (const call of message.toolCalls ?? []) {
    upsertToolCall(
      state,
      turn,
      toolCallItem(call.id, call.name, undefined, time, parseArguments(call.arguments), message.toolCallDisplays?.[call.id]),
    );
  }
  if (ownerless) endTurn(state, turn, COMPLETED, time);
}

function applyLegacyToolResult(
  state: ConversationState,
  message: FoldMessage & { readonly role: 'tool'; readonly toolCallId?: string },
  time: number,
): void {
  if (message.toolCallId === undefined) return;
  const found = findToolCall(state, message.toolCallId);
  if (found !== undefined) finishToolCall(state, found, message.content, message.isError === true, message.note, time);
}

function applyStepBegin(state: ConversationState, turnId: number | undefined, stepIndex: number | undefined, stepId: string, time: number): void {
  const turn = turnForNumber(state, turnId, time);
  turn.retry = undefined;
  const steps = (state.steps[turn.turn_id] ??= []);
  const index = stepIndex ?? steps.length + 1;
  if (turn.turn_number !== undefined) state.stepIds[stepKey(turn.turn_number, index)] = stepId;
  const previous = steps.at(-1);
  if (previous?.failed === true && previous.index === index) {
    turn.items = turn.items.filter((item) => !item.item_id.startsWith(`${previous.id}:`));
  }
  steps.push({ id: stepId, index, startedAt: time, ended: false });
  if (
    state.stepNextBlock[stepId] === undefined &&
    !turn.items.some((item) => item.item_id.startsWith(`${stepId}:`))
  ) {
    state.stepNextBlock[stepId] = 0;
  }
}

function applyStepEnd(
  state: ConversationState,
  turnId: number,
  stepIndex: number,
  outcome: Extract<LoopEmitted, { type: 'step.ended' }>['outcome'],
  time: number,
): void {
  const key = stepKey(turnId, stepIndex);
  const stepId = state.stepIds[key];
  if (stepId === undefined) return;
  delete state.stepParts[stepId];
  delete state.stepNextBlock[stepId];
  const found = findStep(state, stepId);
  if (found === undefined) return;
  const { turn, step } = found;
  const finishReason = stepFinishReason(outcome);
  const end = stepEndFromCanonical(outcome, state.stepSettlements[key], state.stepObserved[key]);
  turn.retry = undefined;
  step.ended = true;
  step.failed = finishReason === 'error';
  if (outcome.type === 'aborted' && typeof outcome.reason === 'string' && !isCrashedReason(outcome.reason)) {
    step.interruptReason = outcome.reason === 'interrupted' || isUserCancelReason(outcome.reason) ? 'user_cancelled' : outcome.reason;
  }
  const summary = stepSummary(step.index, step.startedAt, time, step.interruptReason, end);
  turn.steps = [...turn.steps.filter((existing) => existing.index !== step.index), summary].toSorted(
    (a, b) => a.index - b.index,
  );
  turn.usage = totalUsage(turn.steps);
  if (state.debug) {
    const last = turn.items.findLast((item) => item.step_index === step.index);
    if (last !== undefined) last.debug = requestDebug(end);
  }
}

function applyContentPart(
  state: ConversationState,
  event: {
    readonly turnId: number;
    readonly step: number;
    readonly stepId: string;
    readonly block: number;
    readonly part: ContentPart;
    readonly startedAt?: number;
    readonly durationMs?: number;
  },
  time: number,
): void {
  const turn = turnForNumber(state, event.turnId, time);
  const position = state.stepParts[event.stepId] ?? 0;
  state.stepParts[event.stepId] = position + 1;
  const startedAt = event.startedAt ?? findStep(state, event.stepId)?.step.startedAt ?? time;
  const block = event.block;
  const item = contentItem(event.part, `${event.stepId}:${block}`, event.step, startedAt, event.durationMs);
  if (item === undefined) return;
  const nextBlock = state.stepNextBlock[event.stepId];
  if (nextBlock !== undefined && block >= nextBlock) {
    turn.items.push(item);
    state.stepNextBlock[event.stepId] = block + 1;
  } else {
    upsertItem(turn, item);
  }
}

function applyToolCall(
  state: ConversationState,
  turnId: number,
  step: number,
  toolCallId: string,
  name: string,
  args: unknown,
  display: unknown,
  time: number,
): void {
  const turn = turnForNumber(state, turnId, time);
  upsertToolCall(state, turn, toolCallItem(toolCallId, name, step, time, args, display));
}

function applySteer(state: ConversationState, record: Record<string, unknown>): void {
  const messageId = stringField(record['messageId']);
  const promptIds = record['promptIds'];
  if (messageId !== undefined && Array.isArray(promptIds)) {
    for (let index = state.turns.length - 1; index >= 0; index--) {
      const item = state.turns[index]!.items.find((candidate) => candidate.item_id === messageId);
      if (item?.type !== 'user_message') continue;
      item.prompt_ids = promptIdsOf(item.origin, promptIds.filter((id): id is string => typeof id === 'string'));
      return;
    }
  }
  state.pendingSteers += 1;
}

function applyStepRetrying(state: ConversationState, record: Record<string, unknown>): void {
  const turn = findTurnByNumber(state, numberField(record['turnId'])) ?? unnumberedOpenTurn(state);
  const attempt = numberField(record['failedAttempt']);
  const nextAttempt = numberField(record['nextAttempt']);
  const maxAttempts = numberField(record['maxAttempts']);
  const delayMs = numberField(record['delayMs']);
  if (turn?.status !== 'running' || attempt === undefined || nextAttempt === undefined) return;
  if (maxAttempts === undefined || delayMs === undefined) return;
  turn.retry = retryStateOf({
    attempt,
    nextAttempt,
    maxAttempts,
    delayMs,
    errorName: typeof record['errorName'] === 'string' ? record['errorName'] : '',
    errorMessage: typeof record['errorMessage'] === 'string' ? record['errorMessage'] : '',
    statusCode: numberField(record['statusCode']),
  });
}

function applyTurnEnded(state: ConversationState, record: Record<string, unknown>, time: number): void {
  state.recordsTurnEnds = true;
  if (record['reason'] !== 'failed' && record['reason'] !== 'blocked') {
    state.awaitingContinuationTurnNumber = undefined;
  }
  const turnNumber = numberField(record['turnId']);
  if (turnNumber !== undefined && state.pendingPrompt?.turnNumber === turnNumber) state.pendingPrompt = undefined;
  if (Array.isArray(record['promptIds']) && turnNumber !== undefined && findTurnByNumber(state, turnNumber) === undefined) {
    applyUnrecordedTurnEnded(state, record, turnNumber, time);
    return;
  }
  const turn = findTurnByNumber(state, turnNumber) ?? unnumberedOpenTurn(state);
  if (turn === undefined) return;
  if (turn.turn_number === undefined && turnNumber !== undefined) turn.turn_number = turnNumber;
  const requestId = stringField(record['requestId']);
  const replyModel = feedbackReplyModel(record['replyModel']);
  const modelSteps = parseModelSteps(record['modelSteps']);
  if (requestId !== undefined || replyModel !== undefined || modelSteps !== undefined) {
    state.feedbackAttribution.set(turn.turn_id, { requestId, replyModel, modelSteps });
  }
  const error = errorInfoOf(record['error'], requestId);
  endTurn(state, turn, turnEndOf(record['reason'], error, state.provisionalEnds[turn.turn_id]), time);
  turn.continuation = conversationContinuationSchema.safeParse(record['continuation']).data;
  delete state.implicitlyEnded[turn.turn_id];
  const durationMs = numberField(record['durationMs']);
  if (durationMs !== undefined) turn.duration_ms = durationMs;
}

function applyUnrecordedTurnEnded(state: ConversationState, record: Record<string, unknown>, turnNumber: number, time: number): void {
  const promptIds = Array.isArray(record['promptIds'])
    ? record['promptIds'].filter((id): id is string => typeof id === 'string' && id.length > 0)
    : [];
  if (promptIds.length === 0) return;
  state.trailingRejectedPrompt = true;
  if (record['reason'] !== 'blocked' && record['reason'] !== 'failed') return;
  const turn = addTurn(state, time, 'agent', turnNumber);
  turn.prompt_ids = promptIds;
  endTurn(state, turn, turnEndOf(record['reason'], errorInfoOf(record['error'], undefined), undefined), time);
  turn.continuation = conversationContinuationSchema.safeParse(record['continuation']).data;
}

function feedbackReplyModel(value: unknown): TurnReplyModel | undefined {
  if (typeof value !== 'object' || value === null || !('model' in value) || !('provider' in value)) return undefined;
  const model = stringField(value.model);
  const provider = stringField(value.provider);
  return model === undefined || provider === undefined ? undefined : { model, provider };
}

function turnEndOf(reason: unknown, error: ErrorInfo | undefined, provisional: TurnEnd | undefined): TurnEnd {
  switch (reason) {
    case 'cancelled':
      return provisional?.outcome === 'interrupted' ? provisional : { outcome: 'interrupted', reason: 'user_cancelled' };
    case 'failed':
      return { outcome: 'failed', reason: failureReasonOf(error), error };
    case 'blocked':
      return { outcome: 'failed', reason: 'blocked', error };
    default:
      return COMPLETED;
  }
}

function failureReasonOf(error: ErrorInfo | undefined): TurnEndReason {
  if (error?.code === 'loop.max_steps_exceeded') return 'max_steps';
  if (error?.code === 'provider.filtered') return 'filtered';
  return 'error';
}

function applyPromptRejected(
  state: ConversationState,
  promptId: string | undefined,
  blocked: boolean,
  time: number,
): void {
  if (promptId === undefined) return;
  for (let index = state.turns.length - 1; index >= 0; index--) {
    const turn = state.turns[index]!;
    const hasPrompt = turn.items.some(
      (item) =>
        (item.type === 'user_message' &&
          (item.item_id === promptId || item.prompt_ids.includes(promptId))) ||
        (item.type === 'notification' &&
          (item.item_id === promptId || item.item_id.startsWith(`${promptId}:`))),
    );
    if (!hasPrompt) continue;
    if (blocked && turn.items[0]?.type === 'user_message' && turn.items[0].item_id === promptId) {
      endTurn(state, turn, { outcome: 'failed', reason: 'blocked' }, time);
    }
    return;
  }
  const promptTurnNumber = state.promptTurnNumbers.get(promptId);
  if (promptTurnNumber !== undefined && findTurnByNumber(state, promptTurnNumber) !== undefined) return;
  if (!blocked && state.awaitingContinuationTurnNumber !== undefined) {
    state.awaitingContinuationTurnNumber = undefined;
    return;
  }
  state.trailingRejectedPrompt = true;
}

function applyInteractionRequest(state: ConversationState, record: Record<string, unknown>, time: number): void {
  const toolCallId = stringField(record['toolCallId']);
  const id = stringField(record['id']);
  const kind = record['kind'];
  if (toolCallId === undefined || id === undefined) return;
  if (kind !== 'approval' && kind !== 'question' && kind !== 'user_tool') return;
  state.interactions[id] = toolCallId;
  const request = record['request'];
  const track = callTrack(state, toolCallId);
  if (kind === 'approval' && findToolCall(state, toolCallId) === undefined) {
    openToolCallAwaitingApproval(state, toolCallId, request, time);
  }
  track.interaction = { id, kind, request, pending: true };
  refreshRecordedTool(state, toolCallId);
}

function openToolCallAwaitingApproval(state: ConversationState, toolCallId: string, request: unknown, time: number): void {
  const { toolName, turnId, display } = (request ?? {}) as { toolName?: unknown; turnId?: unknown; display?: unknown };
  const turn = findTurnByNumber(state, numberField(turnId)) ?? openTurn(state);
  if (turn?.status !== 'running' || typeof toolName !== 'string') return;
  const stepIndex = state.steps[turn.turn_id]?.at(-1)?.index;
  upsertToolCall(state, turn, toolCallItem(toolCallId, toolName, stepIndex, time, undefined, display));
}

function applyInteractionResolved(state: ConversationState, record: Record<string, unknown>): void {
  const id = stringField(record['id']);
  if (id === undefined) return;
  const toolCallId = state.interactions[id];
  if (toolCallId === undefined) return;
  delete state.interactions[id];
  const track = state.tools[toolCallId];
  if (track?.interaction === undefined) return;
  track.interaction = { ...track.interaction, pending: false, response: record['response'] };
  refreshRecordedTool(state, toolCallId);
}

function agentIdFromToolFields(fields: unknown): string | undefined {
  if (fields === null || typeof fields !== 'object') return undefined;
  const task = (fields as { readonly task?: unknown }).task;
  if (task === null || typeof task !== 'object') return undefined;
  const candidate = task as { readonly kind?: unknown; readonly agentId?: unknown };
  return candidate.kind === 'agent' ? stringField(candidate.agentId) : undefined;
}

function attachAgentRef(state: ConversationState, toolCallId: string, ref: AgentRef): void {
  const found = findToolCall(state, toolCallId);
  if (found === undefined) {
    const pending = (state.pendingAgentRefs.get(toolCallId) ?? []).filter((existing) => existing.agent_id !== ref.agent_id);
    pending.push(ref);
    state.pendingAgentRefs.set(toolCallId, pending);
    return;
  }
  const refs = found.item.agent_refs ?? [];
  const existing = refs.find((candidate) => candidate.agent_id === ref.agent_id);
  if (existing !== undefined) {
    if (
      (existing.swarm_index === undefined && ref.swarm_index !== undefined) ||
      (existing.task_id === undefined && ref.task_id !== undefined)
    ) {
      found.item.agent_refs = refs.map((candidate) => candidate.agent_id === ref.agent_id
        ? {
            ...candidate,
            role: ref.role === 'member' ? 'member' : candidate.role,
            swarm_index: candidate.swarm_index ?? ref.swarm_index,
            task_id: candidate.task_id ?? ref.task_id,
          }
        : candidate);
    }
    return;
  }
  found.item.agent_refs = [...refs, ref];
}

function textOfOutput(content: string | readonly ContentPart[]): string {
  if (typeof content === 'string') return content;
  return content.map((part) => (part.type === 'text' ? part.text : '')).join('\n');
}

function attachOutputAgentRefs(
  state: ConversationState,
  item: ToolCallItem,
  content: string | readonly ContentPart[],
): void {
  const text = textOfOutput(content);
  const linked = new Set((item.agent_refs ?? []).map((ref) => ref.agent_id));
  const fromLine = /^agent_id:[ \t]*(\S+)$/m.exec(text)?.[1];
  if (fromLine !== undefined && !linked.has(fromLine)) {
    attachAgentRef(state, item.item_id, agentRefOf(fromLine, undefined, item.task_id));
    linked.add(fromLine);
  }
  for (const match of text.matchAll(/<subagent\b[^>]*?\bagent_id="([^"]+)"/g)) {
    const agentId = match[1];
    if (agentId === undefined || linked.has(agentId)) continue;
    attachAgentRef(state, item.item_id, agentRefOf(agentId, undefined, undefined));
    linked.add(agentId);
  }
}

function mergeAgentRefs(current: readonly AgentRef[] | undefined, incoming: readonly AgentRef[]): AgentRef[] {
  const merged = [...(current ?? [])];
  for (const ref of incoming) {
    const index = merged.findIndex((candidate) => candidate.agent_id === ref.agent_id);
    if (index === -1) merged.push(ref);
    else {
      const existing = merged[index]!;
      merged[index] = {
        ...existing,
        role: ref.role === 'member' ? 'member' : existing.role,
        swarm_index: existing.swarm_index ?? ref.swarm_index,
        task_id: existing.task_id ?? ref.task_id,
      };
    }
  }
  return merged;
}

function applySubagentSpawned(state: ConversationState, record: Record<string, unknown>): void {
  const toolCallId = stringField(record['parentToolCallId']);
  const agentId = stringField(record['subagentId']);
  if (toolCallId === undefined || agentId === undefined) return;
  attachAgentRef(state, toolCallId, agentRefOf(agentId, numberField(record['swarmIndex']), stringField(record['taskId'])));
}

function applyAgentOpened(state: ConversationState, record: Record<string, unknown>): void {
  const toolCallId = stringField(record['parentToolCallId']);
  const agentId = stringField(record['agentId']);
  if (toolCallId === undefined || agentId === undefined) return;
  attachAgentRef(state, toolCallId, agentRefOf(agentId, numberField(record['swarmIndex']), undefined));
}

function applyTaskStarted(state: ConversationState, record: Record<string, unknown>): void {
  const info = record['info'] as
    | {
        readonly kind?: unknown;
        readonly taskId?: unknown;
        readonly agentId?: unknown;
        readonly swarmIndex?: unknown;
        readonly parentToolCallId?: unknown;
        readonly toolCallId?: unknown;
      }
    | undefined;
  const taskId = stringField(info?.taskId);
  const toolCallId = stringField(info?.parentToolCallId) ?? stringField(info?.toolCallId);
  if (taskId === undefined || toolCallId === undefined) return;
  const found = findToolCall(state, toolCallId);
  if (found !== undefined) found.item.task_id = taskId;
  if (info?.kind === 'agent') {
    const agentId = stringField(info.agentId);
    if (agentId !== undefined) {
      attachAgentRef(state, toolCallId, agentRefOf(agentId, numberField(info.swarmIndex), taskId));
    }
  }
}

function applyCompactionSummary(state: ConversationState, record: Record<string, unknown>, time: number): void {
  const details = {
    summary: compactionSummaryText(record['summary']) ?? stringField(record['contextSummary']),
    tokens_before: numberField(record['tokensBefore']),
    tokens_after: numberField(record['tokensAfter']),
    compacted_count: numberField(record['compactedCount']) ?? numberField(record['count']),
  };
  if (state.compaction !== undefined) {
    state.compaction = { ...state.compaction, ...details };
    return;
  }
  const last = state.turns.at(-1);
  const completed = last?.items.at(-1);
  if (last !== undefined && completed?.type === 'system' && completed.kind === 'compaction' &&
    completed.summary === undefined && completed.error === undefined) {
    upsertItem(last, { ...completed, ...details });
    return;
  }
  appendCompaction(state, { trigger: 'auto', ...details }, time);
}

function completeCompaction(state: ConversationState, time: number): void {
  const compaction = state.compaction;
  if (compaction === undefined) return;
  state.compaction = undefined;
  appendCompaction(state, compaction, time);
}

function cancelCompaction(state: ConversationState, record: Record<string, unknown>, time: number): void {
  const compaction = state.compaction;
  state.compaction = undefined;
  const error = errorInfoOf(record['error'], undefined);
  if (compaction === undefined || error === undefined) return;
  appendCompaction(state, { trigger: compaction.trigger, instruction: compaction.instruction }, time, withCauseDiagnostics(error, record['error']));
}

function withCauseDiagnostics(error: ErrorInfo, payload: unknown): ErrorInfo {
  let statusCode = error.status_code;
  let requestId = error.request_id;
  let cause = causeOf(payload);
  while (cause !== undefined && (statusCode === undefined || requestId === undefined)) {
    const info = errorInfoOf(cause, undefined);
    statusCode ??= info?.status_code;
    requestId ??= info?.request_id;
    cause = causeOf(cause);
  }
  return { ...error, status_code: statusCode, request_id: requestId };
}

function causeOf(payload: unknown): unknown {
  if (typeof payload !== 'object' || payload === null) return undefined;
  return (payload as { cause?: unknown }).cause;
}

function appendCompaction(
  state: ConversationState,
  compaction: CompactionDetails,
  time: number,
  error?: ErrorInfo,
): void {
  const open = openTurn(state);
  const turn = open ?? addTurn(state, time, 'system');
  turn.items.push({
    type: 'system',
    kind: 'compaction',
    item_id: nextItemId(turn),
    status: 'ended',
    outcome: error === undefined ? 'completed' : 'failed',
    created_at: isoTime(time),
    ...compaction,
    ...(error === undefined ? {} : { error }),
  });
  if (open === undefined) endTurn(state, turn, COMPLETED, time);
}

function addForkBoundary(state: ConversationState, fork: ConversationFork, time: number): void {
  const turn = addTurn(state, time, 'system');
  turn.items.push({
    type: 'system',
    kind: 'fork_boundary',
    item_id: nextItemId(turn),
    status: 'ended',
    outcome: 'completed',
    created_at: isoTime(time),
    source: fork.source,
    forked_from: { agent_id: fork.forkedFrom },
  });
  endTurn(state, turn, COMPLETED, time);
}

function clearConversation(state: ConversationState): void {
  state.turns = [];
  state.feedbackAttribution.clear();
  state.nextOrdinal = 0;
  state.steps = {};
  state.tools = {};
  state.interactions = {};
  state.openTurnId = undefined;
  state.pendingPrompt = undefined;
  state.pendingSteers = 0;
  state.anchors = [];
  state.implicitlyEnded = {};
  state.provisionalEnds = {};
  state.trailingRejectedPrompt = false;
  state.awaitingContinuationTurnNumber = undefined;
  state.promptTurnNumbers.clear();
  state.stepParts = {};
  state.stepNextBlock = {};
  state.stepIds = {};
  state.stepSettlements = {};
  state.stepObserved = {};
  state.compaction = undefined;
  state.modelContext = {};
  state.pendingModelContext = [];
}

function startTurn(state: ConversationState, time: number): ConversationTurn {
  state.trailingRejectedPrompt = false;
  const previous = openTurn(state);
  if (previous !== undefined) {
    endTurn(state, previous, state.provisionalEnds[previous.turn_id] ?? COMPLETED, time);
    state.implicitlyEnded[previous.turn_id] = true;
  }
  const turn = addTurn(state, time, 'agent', state.pendingPrompt?.turnNumber);
  state.pendingPrompt = undefined;
  state.openTurnId = turn.turn_id;
  return turn;
}

function addTurn(
  state: ConversationState,
  time: number,
  kind: ConversationTurn['kind'] = 'agent',
  turnNumber?: number,
): ConversationTurn {
  const ordinal = state.nextOrdinal++;
  const turn: ConversationTurn = {
    turn_id: turnIdOf(state.agentId, ordinal, time),
    ordinal,
    kind,
    status: 'running',
    turn_number: turnNumber,
    started_at: isoTime(time),
    steps: [],
    items: [],
  };
  state.turns.push(turn);
  if (state.pendingModelContext.length > 0) {
    state.modelContext[turn.turn_id] = state.pendingModelContext.map((item) => ({ at: 0, item }));
    state.pendingModelContext = [];
  }
  return turn;
}

function turnIdOf(agentId: string, ordinal: number, startedAt: number): string {
  const digest = createHash('sha1').update(`${agentId}\n${ordinal}\n${startedAt}`).digest('hex');
  return `t_${digest.slice(0, 12)}`;
}

function endTurn(state: ConversationState, turn: ConversationTurn, end: TurnEnd, time: number): void {
  turn.status = 'ended';
  turn.outcome = end.outcome;
  turn.end_reason = end.reason;
  turn.error = end.error;
  turn.retry = undefined;
  turn.ended_at = isoTime(time);
  turn.duration_ms = Math.max(0, time - Date.parse(turn.started_at));
  for (const item of turn.items) endItem(state, item, time);
  delete state.provisionalEnds[turn.turn_id];
  if (state.openTurnId === turn.turn_id) {
    state.openTurnId = state.turns.findLast((candidate) => candidate.status === 'running')?.turn_id;
  }
}

function endItem(state: ConversationState, item: ConversationItem, time: number): void {
  if (item.type === 'tool_call') {
    const interaction = state.tools[item.item_id]?.interaction;
    if (interaction?.pending === true) interaction.pending = false;
    if (item.status !== 'ended') {
      item.status = 'ended';
      item.outcome = 'interrupted';
      item.ended_at = isoTime(time);
    }
    refreshTool(state, item);
    return;
  }
  if ((item.type === 'assistant_message' || item.type === 'reasoning') && item.status === 'running') {
    item.status = 'ended';
    item.outcome = 'completed';
  }
}

function turnForNumber(state: ConversationState, turnNumber: number | undefined, time: number): ConversationTurn {
  const open = openTurn(state);
  if (open !== undefined && (turnNumber === undefined || open.turn_number === turnNumber)) return open;
  const known = findTurnByNumber(state, turnNumber);
  if (known !== undefined && (known.status === 'running' || state.implicitlyEnded[known.turn_id] === true)) {
    if (known.status === 'ended') {
      delete state.implicitlyEnded[known.turn_id];
      known.status = 'running';
      known.outcome = undefined;
      known.end_reason = undefined;
      known.continuation = undefined;
      known.error = undefined;
      known.ended_at = undefined;
      known.duration_ms = undefined;
      state.openTurnId = known.turn_id;
    }
    return known;
  }
  if (open !== undefined && open.turn_number === undefined) {
    open.turn_number = turnNumber;
    return open;
  }
  const turn = startTurn(state, time);
  turn.turn_number = turnNumber;
  return turn;
}

function openTurn(state: ConversationState): ConversationTurn | undefined {
  return state.openTurnId === undefined ? undefined : findTurn(state, state.openTurnId);
}

function unnumberedOpenTurn(state: ConversationState): ConversationTurn | undefined {
  const open = openTurn(state);
  return open?.turn_number === undefined ? open : undefined;
}

function findTurn(state: ConversationState, turnId: string): ConversationTurn | undefined {
  return state.turns.findLast((turn) => turn.turn_id === turnId);
}

function findTurnByNumber(state: ConversationState, turnNumber: number | undefined): ConversationTurn | undefined {
  if (turnNumber === undefined) return undefined;
  return state.turns.findLast((turn) => turn.turn_number === turnNumber);
}

function findStep(state: ConversationState, stepId: string | undefined): { turn: ConversationTurn; step: StepTrack } | undefined {
  if (stepId === undefined) return undefined;
  for (let index = state.turns.length - 1; index >= 0; index--) {
    const turn = state.turns[index]!;
    const step = state.steps[turn.turn_id]?.findLast((candidate) => candidate.id === stepId);
    if (step !== undefined) return { turn, step };
  }
  return undefined;
}

function findToolCall(state: ConversationState, toolCallId: string): { turn: ConversationTurn; item: ToolCallItem } | undefined {
  const turnId = state.tools[toolCallId]?.turnId;
  const turn = turnId === undefined ? undefined : findTurn(state, turnId);
  const item = turn?.items.find((candidate) => candidate.item_id === toolCallId);
  if (turn === undefined || item?.type !== 'tool_call') return undefined;
  return { turn, item };
}

function callTrack(state: ConversationState, toolCallId: string): ToolTrack {
  if (findToolCall(state, toolCallId)?.item.status === 'ended') state.tools[toolCallId] = {};
  return (state.tools[toolCallId] ??= {});
}

function upsertToolCall(state: ConversationState, turn: ConversationTurn, fresh: ToolCallItem): void {
  const track = callTrack(state, fresh.item_id);
  const existing = turn.items.find((candidate) => candidate.item_id === fresh.item_id);
  const previous = existing?.type === 'tool_call' ? existing : undefined;
  if (isPlanTool(fresh.name)) track.planDisplay = fresh.display ?? track.planDisplay;
  const item: ToolCallItem = {
    ...fresh,
    created_at: previous?.created_at ?? fresh.created_at,
    started_at: previous?.started_at ?? fresh.started_at,
    display: fresh.display ?? previous?.display,
    agent_refs: previous?.agent_refs,
  };
  const pendingRefs = state.pendingAgentRefs.get(fresh.item_id);
  if (pendingRefs !== undefined) {
    state.pendingAgentRefs.delete(fresh.item_id);
    item.agent_refs = mergeAgentRefs(item.agent_refs, pendingRefs);
  }
  track.turnId = turn.turn_id;
  refreshToolCall(item, track.interaction, track.planDisplay);
  upsertItem(turn, item);
}

function finishToolCall(
  state: ConversationState,
  found: { turn: ConversationTurn; item: ToolCallItem },
  output: string | readonly ContentPart[],
  isError: boolean,
  note: string | undefined,
  time: number,
  useProvisionalCancel = true,
): void {
  if (found.item.status === 'ended') return;
  const cancelled = useProvisionalCancel && state.provisionalEnds[found.turn.turn_id]?.outcome === 'interrupted';
  endToolCall(found.item, output, !isError ? 'completed' : cancelled ? 'interrupted' : 'failed', note, time);
  refreshTool(state, found.item);
}

function refreshRecordedTool(state: ConversationState, toolCallId: string): void {
  const found = findToolCall(state, toolCallId);
  if (found !== undefined) refreshTool(state, found.item);
}

function refreshTool(state: ConversationState, item: ToolCallItem): void {
  const track = state.tools[item.item_id];
  refreshToolCall(item, track?.interaction, track?.planDisplay);
}

function upsertItem(turn: ConversationTurn, item: ConversationItem): void {
  const index = turn.items.findIndex((candidate) => candidate.item_id === item.item_id);
  if (index === -1) turn.items.push(item);
  else turn.items[index] = item;
}

function nextItemId(turn: ConversationTurn): string {
  return `${turn.turn_id}#${turn.items.length}`;
}

function textOf(content: readonly ContentPart[], separator = ''): string {
  return content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join(separator);
}

function compactionSummaryText(summary: unknown): string | undefined {
  if (typeof summary === 'string') return summary;
  if (typeof summary !== 'object' || summary === null) return undefined;
  const content = (summary as { content?: unknown }).content;
  return Array.isArray(content) ? textOf(content as ContentPart[]) : undefined;
}

function parseArguments(raw: string | null): unknown {
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

function numberField(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function stringField(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}
