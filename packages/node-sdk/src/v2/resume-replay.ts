import type { Message as CoreMessage } from '@moonshot-ai/core/llm/message';
import { CRASHED, type LoopEmitted, type TurnOutcome } from '@moonshot-ai/core/loop/index';
import {
  toKimiErrorPayload,
  type GoalActor,
  type GoalBudgetLimits,
  type GoalBudgetReport,
  type GoalChange,
  type GoalSnapshot,
  type GoalStatus,
  type PermissionApprovalResultRecord,
  type PermissionMode,
} from '@moonshot-ai/agent-core-v2';
import { turnStartingBlockedError } from '@moonshot-ai/agent-core-v2/agent/loop/outcome';
import { fromCoreMessage } from '@moonshot-ai/agent-core-v2/human/message';
import type { WireRecord } from '@moonshot-ai/agent-core-v2/wire/record';
import {
  decode1xFile,
  decode1xRecords,
  type CanonicalReplayFrame,
  type CompactionLifecycleFrame,
  type Decoded1x,
} from '@moonshot-ai/agent-core-v2/wire/v1x';

import { SurveyTurnCounter } from '@moonshot-ai/kimi-code-product/session-rating/node';

import type { ContextMessage, PromptOrigin } from '#/context';
import type { CompactionResult, ToolInputDisplay, TurnEndReason, TurnErrorPayload } from '../v1-dto';
import {
  limitAgentReplayByTurns,
  type AgentReplayRecord,
  type AgentReplayRecordPayload,
} from '#/replay';

export interface FoldedAgentReplay {
  readonly replay: readonly AgentReplayRecord[];
  readonly toolStore: Readonly<Record<string, unknown>>;
  readonly userTurnCount?: number;
  readonly warning?: string;
  readonly error?: string;
}

const EMPTY_FOLD: FoldedAgentReplay = { replay: [], toolStore: {} };

const GOAL_FORK_CLEARED_REMINDER =
  'This fork does not have a current goal. Ignore earlier active-goal reminders from the source session. Handle requests normally unless the user starts a new goal.';

interface ParsedWireEntry {
  readonly lineNumber: number;
  readonly record: WireRecord;
}

export async function foldAgentWireReplay(
  wirePath: string,
  turnLimit?: number,
): Promise<FoldedAgentReplay> {
  const userTurns = new SurveyTurnCounter();
  const entries: ParsedWireEntry[] = [];
  const corruptLines: number[] = [];
  let decoded: Decoded1x;
  try {
    decoded = await decode1xFile(wirePath, {
      onRecord: (record, line, _byteOffset, preparedRecord) => {
        userTurns.observe(record, line - 1);
        entries.push({ lineNumber: line, record: preparedRecord });
      },
      onCorruptLine: (_line, truncatedTail) => {
        userTurns.invalidate();
        if (!truncatedTail) corruptLines.push(_line);
      },
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return EMPTY_FOLD;
    if (entries.length === 0) return { ...EMPTY_FOLD, error: formatReplayError(error) };
    const salvaged = salvageDecodedReplay(entries, corruptLines, error);
    return {
      ...salvaged,
      replay: limitAgentReplayByTurns(salvaged.replay, turnLimit),
    };
  }

  if (entries.length === 0) {
    if (corruptLines.length > 0) {
      return { ...EMPTY_FOLD, error: formatSkippedRecordsWarning(corruptLines) };
    }
    return { ...EMPTY_FOLD, userTurnCount: userTurns.count };
  }

  try {
    const replay = framesToReplayRecords(decoded.frames);
    return {
      replay: limitAgentReplayByTurns(replay, turnLimit),
      toolStore: decoded.toolStore,
      userTurnCount: userTurns.count,
      warning: formatSkippedRecordsWarning(corruptLines),
    };
  } catch (error) {
    const salvaged = salvageDecodedReplay(entries, corruptLines, error);
    return {
      ...salvaged,
      replay: limitAgentReplayByTurns(salvaged.replay, turnLimit),
    };
  }
}

function salvageDecodedReplay(
  entries: readonly ParsedWireEntry[],
  initialSkippedLines: readonly number[],
  initialError: unknown,
): FoldedAgentReplay {
  const header = entries[0]?.record.type === 'metadata' ? entries[0] : undefined;
  if (header !== undefined) {
    try {
      decode1xRecords([header.record]);
    } catch (error) {
      return { ...EMPTY_FOLD, error: formatReplayError(error) };
    }
  }
  const kept: WireRecord[] = header === undefined ? [] : [header.record];
  const skippedLines = [...initialSkippedLines];
  for (const entry of header === undefined ? entries : entries.slice(1)) {
    const probe = header === undefined ? [entry.record] : [header.record, entry.record];
    try {
      framesToReplayRecords(decode1xRecords(probe).frames);
      kept.push(entry.record);
    } catch {
      skippedLines.push(entry.lineNumber);
    }
  }
  const hasContent = kept.length > (header === undefined ? 0 : 1);
  if (!hasContent) {
    return { ...EMPTY_FOLD, error: formatReplayError(initialError) };
  }
  try {
    const decoded = decode1xRecords(kept);
    const sortedLines = skippedLines.toSorted((a, b) => a - b);
    return {
      replay: framesToReplayRecords(decoded.frames),
      toolStore: decoded.toolStore,
      warning: formatSkippedRecordsWarning(sortedLines),
    };
  } catch (error) {
    return { ...EMPTY_FOLD, error: formatReplayError(error) };
  }
}

function formatReplayError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatSkippedRecordsWarning(skippedLines: readonly number[]): string | undefined {
  if (skippedLines.length === 0) return undefined;
  const noun = skippedLines.length === 1 ? 'record' : 'records';
  const label = skippedLines.length === 1 ? 'line' : 'lines';
  return `Skipped ${skippedLines.length} corrupt ${noun} while replaying session history (${label} ${skippedLines.join(', ')}).`;
}

function turnReasonOf(outcome: TurnOutcome): TurnEndReason {
  switch (outcome.type) {
    case 'done': return 'completed';
    case 'aborted': return 'cancelled';
    case 'failed': return 'failed';
    case 'blocked': return 'blocked';
  }
}

function isSerializedErrorPayload(value: unknown): value is TurnErrorPayload {
  return typeof value === 'object'
    && value !== null
    && typeof (value as Record<string, unknown>)['code'] === 'string'
    && typeof (value as Record<string, unknown>)['message'] === 'string'
    && typeof (value as Record<string, unknown>)['retryable'] === 'boolean';
}

function turnErrorOf(outcome: TurnOutcome): TurnErrorPayload | undefined {
  if (outcome.type === 'failed') {
    const error = outcome.error;
    if (isSerializedErrorPayload(error)) return error;
    return toKimiErrorPayload(error ?? new Error('Turn failed')) as TurnErrorPayload;
  }
  if (outcome.type === 'blocked') {
    return toKimiErrorPayload(turnStartingBlockedError(outcome.cause)) as TurnErrorPayload;
  }
  return undefined;
}

function coreMessageToSdk(
  message: CoreMessage,
  displays?: Readonly<Record<string, ToolInputDisplay>>,
  endedToolIsError?: boolean,
): ContextMessage {
  const converted = fromCoreMessage(message);
  const attributes = message.attributes as {
    readonly origin?: PromptOrigin;
    readonly promptId?: string;
    readonly isError?: boolean;
    readonly partial?: boolean;
    readonly note?: string;
  } | undefined;
  const toolCallDisplays = message.role === 'assistant' && displays !== undefined
    ? Object.fromEntries(
        message.toolCalls
          .filter((call) => displays[call.id] !== undefined)
          .map((call) => [call.id, displays[call.id]!]),
      )
    : undefined;
  return Object.fromEntries(
    Object.entries({
      ...converted,
      toolCalls: converted.role === 'assistant' ? converted.toolCalls : [],
      ...(message.role === 'system' && message.tools !== undefined ? { tools: [...message.tools] } : {}),
      ...(attributes?.origin !== undefined ? { origin: attributes.origin } : {}),
      ...(attributes?.promptId !== undefined ? { id: attributes.promptId } : {}),
      ...(attributes?.isError === true || (endedToolIsError !== undefined && message.role === 'tool')
        ? { isError: endedToolIsError ?? true }
        : {}),
      ...(attributes?.partial === true ? { partial: true } : {}),
      ...(attributes?.note !== undefined ? { note: attributes.note } : {}),
      ...(toolCallDisplays !== undefined && Object.keys(toolCallDisplays).length > 0 ? { toolCallDisplays } : {}),
    }).filter(([, value]) => value !== undefined),
  ) as unknown as ContextMessage;
}

export function framesToReplayRecords(frames: readonly CanonicalReplayFrame[]): AgentReplayRecord[] {
  const records: AgentReplayRecord[] = [];
  const displaysByCall = new Map<string, ToolInputDisplay>();
  const assistantIndexByCall = new Map<string, number>();
  const seenCallIds = new Set<string>();
  const pendingApprovals = new Map<string, AgentReplayRecord[]>();
  const openToolCallIds = new Set<string>();
  const deferred: AgentReplayRecord[] = [];
  const stepStartTimes = new Map<string, number>();
  const endedToolIsErrorById = new Map<string, boolean | undefined>();
  let goal: FoldGoalState | undefined;
  let inStep = false;

  const push = (payload: AgentReplayRecordPayload, time: number): void => {
    records.push({ ...payload, time });
  };
  const pushOrDefer = (payload: AgentReplayRecordPayload, time: number): void => {
    if (openToolCallIds.size > 0) deferred.push({ ...payload, time });
    else push(payload, time);
  };
  const flushDeferred = (): void => {
    if (openToolCallIds.size > 0 || deferred.length === 0) return;
    records.push(...deferred.splice(0));
  };
  const flushApprovalsFor = (toolCallId: string): void => {
    const queued = pendingApprovals.get(toolCallId);
    if (queued === undefined) return;
    pendingApprovals.delete(toolCallId);
    records.push(...queued);
  };
  const resetOpenState = (): void => {
    inStep = false;
    openToolCallIds.clear();
    deferred.length = 0;
    stepStartTimes.clear();
    endedToolIsErrorById.clear();
    assistantIndexByCall.clear();
    displaysByCall.clear();
    seenCallIds.clear();
    pendingApprovals.clear();
  };
  const patchLastCompaction = (result: CompactionResult | 'cancelled'): void => {
    const last = records.findLast((record) => record.type !== 'turn_ended');
    if (last?.type === 'compaction') {
      const index = records.lastIndexOf(last);
      records[index] = { ...last, result };
    }
  };

  for (const frame of frames) {
    const event = frame.event;
    const time = frame.time;
    switch (event.type) {
      case 'step.started': {
        if (!('step' in event)) break;
        const step = event as Extract<LoopEmitted, { type: 'step.started' }>;
        inStep = true;
        stepStartTimes.set(`${step.turnId}:${step.step}`, time);
        break;
      }
      case 'step.ended': {
        inStep = false;
        openToolCallIds.clear();
        flushDeferred();
        break;
      }
      case 'tool.started': {
        if (!('toolCall' in event)) break;
        const started = event as Extract<LoopEmitted, { type: 'tool.started' }>;
        const callId = started.toolCall.id;
        seenCallIds.add(callId);
        openToolCallIds.add(callId);
        const display = started.display as ToolInputDisplay | undefined;
        if (display !== undefined) {
          displaysByCall.set(callId, display);
          const ownerIndex = assistantIndexByCall.get(callId);
          const owner = ownerIndex === undefined ? undefined : records[ownerIndex];
          if (owner?.type === 'message' && owner.message.role === 'assistant') {
            records[ownerIndex!] = {
              ...owner,
              message: {
                ...owner.message,
                toolCallDisplays: { ...owner.message.toolCallDisplays, [callId]: display },
              },
            };
          }
        }
        flushApprovalsFor(callId);
        break;
      }
      case 'tool.ended': {
        if (!('toolCallId' in event)) break;
        const ended = event as Extract<LoopEmitted, { type: 'tool.ended' }>;
        openToolCallIds.delete(ended.toolCallId);
        endedToolIsErrorById.set(
          ended.toolCallId,
          'isError' in ended.outcome && typeof ended.outcome.isError === 'boolean' ? ended.outcome.isError : undefined,
        );
        flushApprovalsFor(ended.toolCallId);
        break;
      }
      case 'message.appended': {
        if (!('message' in event)) break;
        const appended = event as Extract<LoopEmitted, { type: 'message.appended' }>;
        const message = appended.message;
        if (message === undefined || message === null) break;
        const hasEndedEntry = message.role === 'tool' && endedToolIsErrorById.has(message.toolCallId);
        const endedToolIsError = hasEndedEntry && message.role === 'tool'
          ? endedToolIsErrorById.get(message.toolCallId)
          : undefined;
        if (hasEndedEntry && message.role === 'tool') endedToolIsErrorById.delete(message.toolCallId);
        const mapped = coreMessageToSdk(
          message,
          displaysByCall.size > 0 ? Object.fromEntries(displaysByCall) : undefined,
          endedToolIsError,
        );
        if (mapped.role === 'tool') {
          push({ type: 'message', message: mapped }, time);
          if (mapped.toolCallId !== undefined) {
            openToolCallIds.delete(mapped.toolCallId);
            flushApprovalsFor(mapped.toolCallId);
          }
          flushDeferred();
          break;
        }
        const withTurn =
          mapped.role === 'user' && (appended.source === 'normal' || appended.source === 'notify')
            ? { type: 'message' as const, message: mapped, turnId: appended.turnId }
            : { type: 'message' as const, message: mapped };
        const recordTime = mapped.role === 'assistant' && typeof appended.step === 'number'
          ? (stepStartTimes.get(`${appended.turnId}:${appended.step}`) ?? time)
          : time;
        if (openToolCallIds.size > 0) {
          deferred.push({ ...withTurn, time: recordTime });
          break;
        }
        push(withTurn, recordTime);
        if (mapped.role === 'assistant') {
          const ownerIndex = records.length - 1;
          for (const call of mapped.toolCalls) {
            assistantIndexByCall.set(call.id, ownerIndex);
            if (!seenCallIds.has(call.id)) {
              seenCallIds.add(call.id);
              if (inStep && appended.source === 'llm') openToolCallIds.add(call.id);
            }
            flushApprovalsFor(call.id);
          }
        }
        break;
      }
      case 'context.settled': {
        resetOpenState();
        break;
      }
      case 'compaction.started': {
        const instruction = (event as CompactionLifecycleFrame).instruction;
        push({
          type: 'compaction',
          ...(typeof instruction === 'string' ? { instruction } : {}),
        }, time);
        break;
      }
      case 'compaction.completed': {
        const result = (event as CompactionLifecycleFrame).result;
        if (result !== undefined) patchLastCompaction(result as CompactionResult);
        break;
      }
      case 'compaction.cancelled': {
        patchLastCompaction('cancelled');
        break;
      }
      case 'goal.create': {
        goal = createGoalState(event);
        push({ type: 'goal_updated', snapshot: goalSnapshotOf(goal), change: { kind: 'created' } }, time);
        break;
      }
      case 'goal.update': {
        const updated = applyGoalUpdate(goal, event);
        if (updated === undefined) break;
        goal = updated.state;
        if (updated.change !== undefined) {
          push({ type: 'goal_updated', snapshot: goalSnapshotOf(goal), change: updated.change }, time);
        }
        break;
      }
      case 'goal.clear': {
        goal = undefined;
        break;
      }
      case 'forked': {
        if (goal === undefined) break;
        goal = undefined;
        pushOrDefer({
          type: 'message',
          message: {
            role: 'user',
            content: [{ type: 'text', text: `<system-reminder>\n${GOAL_FORK_CLEARED_REMINDER}\n</system-reminder>` }],
            toolCalls: [],
            origin: { kind: 'system_trigger', name: 'goal_fork_cleared' },
          },
        }, time);
        break;
      }
      case 'plan_mode.enter': {
        push({ type: 'plan_updated', enabled: true }, time);
        break;
      }
      case 'plan_mode.cancel':
      case 'plan_mode.exit': {
        push({ type: 'plan_updated', enabled: false }, time);
        break;
      }
      case 'config.update': {
        const modelAlias = readString(event, 'modelAlias');
        const profileName = readString(event, 'profileName');
        const thinkingEffort = readString(event, 'thinkingEffort') ?? readString(event, 'thinkingLevel');
        const systemPrompt = readString(event, 'systemPrompt');
        push({
          type: 'config_updated',
          config: {
            ...(modelAlias === undefined ? {} : { modelAlias }),
            ...(profileName === undefined ? {} : { profileName }),
            ...(thinkingEffort === undefined ? {} : { thinkingEffort }),
            ...(systemPrompt === undefined ? {} : { systemPrompt }),
          },
        }, time);
        break;
      }
      case 'permission.set_mode': {
        const mode = event['mode'] as PermissionMode | undefined;
        if (mode !== undefined) push({ type: 'permission_updated', mode }, time);
        break;
      }
      case 'permission.record_approval_result': {
        const record: PermissionApprovalResultRecord = {
          turnId: event['turnId'] as number,
          toolCallId: event['toolCallId'] as string,
          toolName: event['toolName'] as string,
          action: event['action'] as string,
          ...(typeof event['sessionApprovalRule'] === 'string' ? { sessionApprovalRule: event['sessionApprovalRule'] } : {}),
          result: event['result'] as PermissionApprovalResultRecord['result'],
        };
        if (typeof record.toolCallId !== 'string') break;
        const entry: AgentReplayRecord = { type: 'approval_result', record, time };
        if (seenCallIds.has(record.toolCallId)) records.push(entry);
        else pendingApprovals.set(record.toolCallId, [...(pendingApprovals.get(record.toolCallId) ?? []), entry]);
        break;
      }
      case 'turn.ended': {
        if (!('outcome' in event)) break;
        const ended = event as Extract<LoopEmitted, { type: 'turn.ended' }> & { readonly promptIds?: unknown };
        inStep = false;
        openToolCallIds.clear();
        flushDeferred();
        if (ended.outcome.type === 'aborted' && ended.outcome.reason === CRASHED) break;
        if (ended.outcome.type === 'done' && ended.outcome.cause?.by === 'loop' && ended.outcome.cause.reason === 'implicit') break;
        if (Array.isArray(ended.promptIds) && ended.promptIds.length === 0) break;
        const error = turnErrorOf(ended.outcome);
        push({
          type: 'turn_ended',
          turnId: ended.turnId,
          reason: turnReasonOf(ended.outcome),
          ...(error === undefined ? {} : { error }),
        }, time);
        break;
      }
      default:
        break;
    }
  }

  records.push(...deferred);
  for (const queued of pendingApprovals.values()) records.push(...queued);
  return records;
}

function readString(record: object, key: string): string | undefined {
  const value = (record as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : undefined;
}

function readNumber(record: object, key: string): number | undefined {
  const value = (record as Record<string, unknown>)[key];
  return typeof value === 'number' ? value : undefined;
}

interface FoldGoalState {
  readonly goalId: string;
  readonly objective: string;
  readonly completionCriterion?: string;
  readonly status: GoalStatus;
  readonly turnsUsed: number;
  readonly tokensUsed: number;
  readonly wallClockMs: number;
  readonly budgetLimits: GoalBudgetLimits;
  readonly terminalReason?: string;
}

function createGoalState(event: Record<string, unknown>): FoldGoalState {
  return {
    goalId: event['goalId'] as string,
    objective: event['objective'] as string,
    ...(typeof event['completionCriterion'] === 'string' ? { completionCriterion: event['completionCriterion'] } : {}),
    status: 'active',
    turnsUsed: 0,
    tokensUsed: 0,
    wallClockMs: 0,
    budgetLimits: (event['budgetLimits'] as GoalBudgetLimits | undefined) ?? {},
  };
}

function applyGoalUpdate(
  current: FoldGoalState | undefined,
  event: Record<string, unknown>,
): { readonly state: FoldGoalState; readonly change?: GoalChange } | undefined {
  if (current === undefined) return undefined;
  const status = event['status'] as GoalStatus | undefined;
  const reason = readString(event, 'reason');
  const objective = readString(event, 'objective');
  const turnsUsed = readNumber(event, 'turnsUsed');
  const tokensUsed = readNumber(event, 'tokensUsed');
  const wallClockMs = readNumber(event, 'wallClockMs');
  const budgetLimits = event['budgetLimits'] as GoalBudgetLimits | undefined;
  const state: FoldGoalState = {
    ...current,
    ...(objective === undefined ? {} : { objective }),
    ...(status === undefined ? {} : { status, terminalReason: status === 'active' ? undefined : reason }),
    ...(turnsUsed === undefined ? {} : { turnsUsed }),
    ...(tokensUsed === undefined ? {} : { tokensUsed }),
    ...(wallClockMs === undefined ? {} : { wallClockMs }),
    ...(budgetLimits === undefined ? {} : { budgetLimits }),
  };
  if (status === undefined) return { state };
  const actor = event['actor'] as GoalActor | undefined;
  const change: GoalChange = status === 'complete'
    ? {
        kind: 'completion',
        status,
        ...(reason === undefined ? {} : { reason }),
        stats: {
          turnsUsed: state.turnsUsed,
          tokensUsed: state.tokensUsed,
          wallClockMs: state.wallClockMs,
        },
        ...(actor === undefined ? {} : { actor }),
      }
    : {
        kind: 'lifecycle',
        status,
        ...(reason === undefined ? {} : { reason }),
        ...(actor === undefined ? {} : { actor }),
      };
  return { state, change };
}

function goalSnapshotOf(state: FoldGoalState): GoalSnapshot {
  return {
    goalId: state.goalId,
    objective: state.objective,
    ...(state.completionCriterion === undefined ? {} : { completionCriterion: state.completionCriterion }),
    status: state.status,
    turnsUsed: state.turnsUsed,
    tokensUsed: state.tokensUsed,
    wallClockMs: state.wallClockMs,
    budget: goalBudgetReportOf(state),
    ...(state.terminalReason === undefined ? {} : { terminalReason: state.terminalReason }),
  };
}

function budgetMetric(
  used: number,
  limit: number | undefined,
): { readonly budget: number | null; readonly remaining: number | null; readonly reached: boolean } {
  const budget = limit ?? null;
  return {
    budget,
    remaining: budget === null ? null : Math.max(0, budget - used),
    reached: budget !== null && used >= budget,
  };
}

function goalBudgetReportOf(state: FoldGoalState): GoalBudgetReport {
  const tokens = budgetMetric(state.tokensUsed, state.budgetLimits.tokenBudget);
  const turns = budgetMetric(state.turnsUsed, state.budgetLimits.turnBudget);
  const wallClock = budgetMetric(state.wallClockMs, state.budgetLimits.wallClockBudgetMs);
  return {
    tokenBudget: tokens.budget,
    turnBudget: turns.budget,
    wallClockBudgetMs: wallClock.budget,
    remainingTokens: tokens.remaining,
    remainingTurns: turns.remaining,
    remainingWallClockMs: wallClock.remaining,
    tokenBudgetReached: tokens.reached,
    turnBudgetReached: turns.reached,
    wallClockBudgetReached: wallClock.reached,
    overBudget: tokens.reached || turns.reached || wallClock.reached,
  };
}
