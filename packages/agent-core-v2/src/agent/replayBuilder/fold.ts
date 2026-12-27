import type { KimiErrorPayload } from '#/_base/errors/serialize';
import { placeToolCall, recordedToolCall, type LoopRecordedEvent } from '#/agent/contextMemory/loopEventFold';
import type { ContextMessage } from '#/agent/contextMemory/types';
import type { CompactionResult } from '#/features/compaction/types';
import type { PermissionApprovalResultRecord } from '#/agent/permissionRules/permissionRules';
import type { PermissionMode } from '#/agent/permissionPolicy/types';
import type { AgentConfigUpdateData } from '#/agent/profile/profile';
import { isValidUndoCount } from '#/agent/undo/undoAnchor';
import type { TurnEndReason } from '#/agent/loop/turnEvents';
import type { ErrorCode } from '#/errors';
import type {
  GoalActor,
  GoalBudgetLimits,
  GoalBudgetReport,
  GoalSnapshot,
  GoalStatus,
} from '#/features/goal/types';
import { createToolMessage } from '@moonshot-ai/core/llm/message';
import {
  estimateMessagesTokens as estimateTokensForMessages,
  estimateTextTokens as estimateTokens,
} from '@moonshot-ai/core/llm/context-usage';
import {
  isNewerWireVersion,
  migrateV1_4ToV1_5,
  migrateWireRecord,
  resolveWireMigrations,
  type WireMigration,
} from '#/wire/migration/migration';
import {
  assertWireRecordsReaderVersion,
  isWireMetadataRecord,
  type WireRecord,
} from '#/wire/record';
import { normalizeLegacyTurnSteerRecords } from '#/wire/human';
import { WireTurnClock } from '#/wire/turnClock';
import { matchWireTurnInputRecords, wireRecordObject } from '#/wire/turnInput';

import type { AgentReplayRecord, AgentReplayRecordPayload } from './types';

export { matchWireTurnInputRecords, type WireTurnInputMatch } from '#/wire/turnInput';

export interface WireReplayFold {
  readonly replay: readonly AgentReplayRecord[];
  readonly toolStore: Readonly<Record<string, unknown>>;
}

export const FOLD_RELEVANT_WIRE_TYPES: ReadonlySet<string> = new Set([
  'context.append_message',
  'context.append_loop_event',
  'context.undo',
  'context.clear',
  'context.apply_compaction',
  'full_compaction.begin',
  'full_compaction.cancel',
  'goal.create',
  'goal.update',
  'goal.clear',
  'goal.account_usage',
  'goal.continuation',
  'forked',
  'plan_mode.enter',
  'plan_mode.cancel',
  'plan_mode.exit',
  'config.update',
  'permission.set_mode',
  'permission.record_approval_result',
  'tools.update_store',
  'turn.prompt',
  'turn.steer',
  'turn.cancel',
  'turn.ended',
]);

export const FOLD_CARRYOVER_WIRE_TYPES: ReadonlySet<string> = new Set([
  'tools.update_store',
  'goal.create',
  'goal.update',
  'goal.clear',
  'goal.account_usage',
  'goal.continuation',
  'forked',
  'context.undo',
  'context.clear',
  'context.apply_compaction',
  'turn.prompt',
  'turn.steer',
  'turn.cancel',
]);

const TOOL_INTERRUPTED_ON_RESUME_OUTPUT =
  'Tool execution was interrupted before its result was recorded. Do not assume the tool completed successfully.';

const COMPACT_USER_MESSAGE_MAX_TOKENS = 20_000;

const GOAL_FORK_CLEARED_REMINDER =
  'This fork does not have a current goal. Ignore earlier active-goal reminders from the source session. Handle requests normally unless the user starts a new goal.';

const REPLAY_TURN_ID = '__replayTurnId';

export function foldWireRecords(
  records: readonly WireRecord[],
  decodePersistent?: (record: WireRecord) => WireRecord,
  matchingRecords?: readonly WireRecord[],
): WireReplayFold {
  records = normalizeLegacyTurnSteerRecords(records);
  const matching = normalizeLegacyTurnSteerRecords(matchingRecords ?? records);
  const turnIdByAppend = new Map<WireRecord, number>();
  for (const match of matchWireTurnInputRecords(matching, true)) {
    if (match.turnId !== undefined) {
      turnIdByAppend.set(matching[match.appendIndex]!, match.turnId);
    }
  }
  const fold = new WireReplayFoldState();
  const annotated = records.map((record) =>
    record.type === 'context.append_message'
      ? { ...record, [REPLAY_TURN_ID]: turnIdByAppend.get(record) }
      : record,
  );
  for (const record of migrateJournalRecords(annotated)) {
    fold.apply(decodePersistent === undefined ? record : decodePersistent(record));
  }
  fold.finish();
  return { replay: fold.replay, toolStore: fold.toolStore };
}

function migrateJournalRecords(records: readonly WireRecord[]): WireRecord[] {
  if (records.length === 0) return [];
  const first = records[0]!;
  let migrations: readonly WireMigration[];
  if (first.type === 'metadata') {
    if (!isWireMetadataRecord(first)) {
      throw new Error('Agent wire metadata is malformed');
    }
    assertWireRecordsReaderVersion(records);
    migrations = isNewerWireVersion(first.protocol_version)
      ? []
      : resolveWireMigrations(first.protocol_version);
  } else {
    migrations = [migrateV1_4ToV1_5];
  }
  return records.map((record) => migrateWireRecord(record, migrations));
}

type TurnEndedReplayPayload = Extract<AgentReplayRecordPayload, { type: 'turn_ended' }>;

type DeferredReplayEntry =
  | { readonly kind: 'message'; readonly message: ContextMessage; readonly turnId?: number }
  | { readonly kind: 'turn_ended'; readonly payload: TurnEndedReplayPayload; readonly time: number };

interface FoldGoalState {
  goalId: string;
  objective: string;
  completionCriterion?: string;
  status: GoalStatus;
  turnsUsed: number;
  tokensUsed: number;
  wallClockMs: number;
  budgetLimits: GoalBudgetLimits;
  terminalReason?: string;
}

class WireReplayFoldState {
  readonly replay: AgentReplayRecord[] = [];
  readonly toolStore: Record<string, unknown> = {};
  private history: ContextMessage[] = [];
  private readonly openSteps = new Map<string, ContextMessage>();
  private readonly openCallIndexes = new Map<string, number[] | undefined>();
  private readonly pendingToolResultIds = new Set<string>();
  private deferred: DeferredReplayEntry[] = [];
  private requestingStep: { readonly uuid: string; readonly message: ContextMessage } | undefined;
  private goal: FoldGoalState | undefined;
  private readonly turnClock = new WireTurnClock();

  apply(record: WireRecord): void {
    const time = record.time ?? Date.now();
    switch (record.type) {
      case 'context.append_message':
        this.appendMessage(
          record['message'] as ContextMessage,
          time,
          readNumber(record, REPLAY_TURN_ID),
        );
        return;
      case 'context.append_loop_event':
        this.appendLoopEvent(record['event'] as LoopRecordedEvent, time);
        return;
      case 'context.undo': {
        const count = readNumber(record, 'count');
        if (count !== undefined) this.undo(count, time);
        return;
      }
      case 'context.clear':
        this.clearContext();
        return;
      case 'context.apply_compaction':
        this.applyCompaction(record, time);
        return;
      case 'turn.prompt':
        this.updateTurnId(record);
        return;
      case 'turn.steer':
        return;
      case 'turn.ended':
        this.appendTurnEnded(record, time);
        return;
      case 'turn.cancel': {
        const turnId = record['turnId'];
        if (record['target'] !== undefined && typeof turnId === 'number') {
          this.turnClock.cancelQueued(turnId);
        }
        return;
      }
      case 'full_compaction.begin':
        this.push(
          { type: 'compaction', instruction: readString(record, 'instruction') },
          time,
        );
        return;
      case 'full_compaction.cancel':
        this.patchLastCompaction({ result: 'cancelled' });
        return;
      case 'goal.create':
        this.createGoal(record, time);
        return;
      case 'goal.update':
        this.updateGoal(record, time);
        return;
      case 'goal.clear':
        this.goal = undefined;
        return;
      case 'forked':
        this.applyForked(time);
        return;
      case 'plan_mode.enter':
        this.push({ type: 'plan_updated', enabled: true }, time);
        return;
      case 'plan_mode.cancel':
      case 'plan_mode.exit':
        this.push({ type: 'plan_updated', enabled: false }, time);
        return;
      case 'config.update':
        this.updateConfig(record, time);
        return;
      case 'permission.set_mode':
        this.push({ type: 'permission_updated', mode: record['mode'] as PermissionMode }, time);
        return;
      case 'permission.record_approval_result':
        this.recordApprovalResult(record, time);
        return;
      case 'tools.update_store':
        this.toolStore[record['key'] as string] = record['value'];
        return;
      default:
        return;
    }
  }

  finish(): void {
    this.closePendingToolResults(Date.now());
  }

  private push(payload: AgentReplayRecordPayload, time: number): void {
    this.replay.push({ ...payload, time });
  }

  private updateTurnId(record: WireRecord): void {
    const explicitTurnId = record['turnId'];
    this.turnClock.assignPrompt(typeof explicitTurnId === 'number' ? explicitTurnId : undefined);
  }

  private pushHistory(messages: readonly ContextMessage[], time: number): void {
    for (const message of messages) this.pushHistoryEntry(message, time);
  }

  private pushHistoryEntry(message: ContextMessage, time: number, turnId?: number): void {
    this.history.push(message);
    if (message.role === 'user' && turnId !== undefined) {
      this.push({ type: 'message', message, turnId }, time);
    } else {
      this.push({ type: 'message', message }, time);
    }
  }

  private appendMessage(message: ContextMessage, time: number, turnId?: number): void {
    if (this.pendingToolResultIds.size > 0) {
      this.deferred.push({ kind: 'message', message, turnId });
      return;
    }
    this.pushHistoryEntry(message, time, turnId);
  }

  private appendTurnEnded(record: WireRecord, time: number): void {
    const turnId = readNumber(record, 'turnId');
    const reason = readTurnEndReason(record['reason']);
    if (turnId === undefined || reason === undefined) return;
    const promptIds = record['promptIds'];
    if (Array.isArray(promptIds) && promptIds.length === 0) return;
    const error = readErrorPayload(record['error']);
    const payload: TurnEndedReplayPayload =
      error === undefined
        ? { type: 'turn_ended', turnId, reason }
        : { type: 'turn_ended', turnId, reason, error };
    if (this.pendingToolResultIds.size > 0) {
      this.deferred.push({ kind: 'turn_ended', payload, time });
      return;
    }
    this.push(payload, time);
  }

  private flushDeferred(time: number): void {
    if (this.pendingToolResultIds.size > 0 || this.deferred.length === 0) {
      return;
    }
    for (const entry of this.deferred) {
      if (entry.kind === 'message') this.pushHistoryEntry(entry.message, time, entry.turnId);
      else this.push(entry.payload, entry.time);
    }
    this.deferred = [];
  }

  private closePendingToolResults(time: number, step?: ContextMessage): void {
    if (this.pendingToolResultIds.size === 0) return;
    const orderedToolCallIds: string[] = [];
    const steps = step === undefined ? this.openSteps.values() : [step];
    for (const candidate of steps) {
      if (candidate.role !== 'assistant') continue;
      for (const call of candidate.toolCalls) {
        if (this.pendingToolResultIds.delete(call.id)) {
          orderedToolCallIds.push(call.id);
        }
      }
    }
    for (const toolCallId of this.pendingToolResultIds) {
      orderedToolCallIds.push(toolCallId);
    }
    this.pendingToolResultIds.clear();
    const messages: ContextMessage[] = [];
    for (const toolCallId of orderedToolCallIds) {
      const hasRecordedResult = this.deferred.some(
        (entry) =>
          entry.kind === 'message' &&
          entry.message.role === 'tool' &&
          entry.message.toolCallId === toolCallId,
      );
      if (!hasRecordedResult) {
        messages.push({
          ...createToolMessage(toolCallId, TOOL_INTERRUPTED_ON_RESUME_OUTPUT),
          isError: true,
        });
      }
    }
    this.pushHistory(messages, time);
    this.flushDeferred(time);
  }

  private openAssistantStep(uuid: string, time: number): void {
    const message: ContextMessage = { role: 'assistant', content: [], toolCalls: [] };
    this.pushHistory([message], time);
    this.openSteps.set(uuid, message);
    this.openCallIndexes.set(uuid, []);
    this.requestingStep = { uuid, message };
  }

  private appendLoopEvent(event: LoopRecordedEvent, time: number): void {
    if (event.type !== 'step.begin') {
      this.requestingStep = undefined;
    }
    switch (event.type) {
      case 'step.begin': {
        this.closePendingToolResults(time);
        this.openAssistantStep(event.uuid, time);
        return;
      }
      case 'step.end': {
        const openStep = this.openSteps.get(event.uuid);
        this.openSteps.delete(event.uuid);
        this.openCallIndexes.delete(event.uuid);
        if (openStep !== undefined || this.openSteps.size === 0) {
          this.closePendingToolResults(time, openStep);
        }
        this.flushDeferred(time);
        return;
      }
      case 'content.part': {
        const openStep = this.openSteps.get(event.stepUuid);
        if (openStep === undefined) {
          throw new Error(
            `Received content_part for unknown step_uuid '${event.stepUuid}' (no open step_begin)`,
          );
        }
        openStep.content.push(event.part);
        return;
      }
      case 'tool.call': {
        const openStep = this.openSteps.get(event.stepUuid);
        if (openStep === undefined || openStep.role !== 'assistant') {
          throw new Error(
            `Received tool_call for unknown step_uuid '${event.stepUuid}' (no open step_begin)`,
          );
        }
        const call = recordedToolCall(event);
        const placed = this.openCallIndexes.get(event.stepUuid);
        if (placed === undefined || event.callIndex === undefined) {
          this.openCallIndexes.set(event.stepUuid, undefined);
          openStep.toolCalls.push(call);
        } else {
          openStep.toolCalls.splice(placeToolCall(placed, event.callIndex), 0, call);
        }
        if (event.display !== undefined) {
          openStep.toolCallDisplays ??= {};
          openStep.toolCallDisplays[event.toolCallId] = event.display;
        }
        this.pendingToolResultIds.add(event.toolCallId);
        return;
      }
      case 'tool.result': {
        if (!this.pendingToolResultIds.has(event.toolCallId)) return;
        const output = event.result.output;
        this.pushHistory(
          [
            {
              ...createToolMessage(
                event.toolCallId,
                typeof output === 'string' ? output : [...output],
              ),
              isError: event.result.isError,
              note: event.result.note,
            },
          ],
          time,
        );
        this.pendingToolResultIds.delete(event.toolCallId);
        this.flushDeferred(time);
        return;
      }
    }
  }

  private undo(count: number, time: number): void {
    if (!isValidUndoCount(count)) return;
    this.closePendingToolResults(time);
    if (this.history.length === 0) return;
    const removedIndices: number[] = [];
    const removed = new Set<ContextMessage>();
    let removedUserCount = 0;
    for (let i = this.history.length - 1; i >= 0; i--) {
      const message = this.history[i]!;
      if (message.origin?.kind === 'injection') continue;
      if (message.origin?.kind === 'compaction_summary') break;
      removedIndices.push(i);
      removed.add(message);
      if (isRealUserInput(message)) {
        removedUserCount++;
        if (removedUserCount >= count) break;
      }
    }
    if (removedUserCount < count) return;
    for (const index of removedIndices) {
      this.history.splice(index, 1);
    }
    const removedFrom = this.replay.findIndex(
      (record) => record.type === 'message' && removed.has(record.message),
    );
    for (let i = this.replay.length - 1; i >= 0; i--) {
      const record = this.replay[i]!;
      const undone =
        record.type === 'message'
          ? removed.has(record.message)
          : record.type === 'turn_ended' && removedFrom >= 0 && i > removedFrom;
      if (undone) this.replay.splice(i, 1);
    }
    this.openSteps.clear();
    this.openCallIndexes.clear();
    this.pendingToolResultIds.clear();
    this.deferred = [];
    this.requestingStep = undefined;
  }

  private clearContext(): void {
    this.history = [];
    this.openSteps.clear();
    this.openCallIndexes.clear();
    this.pendingToolResultIds.clear();
    this.deferred = [];
    this.requestingStep = undefined;
  }

  private applyCompaction(record: WireRecord, time: number): void {
    const requestingStep = this.requestingStep;
    if (requestingStep !== undefined) {
      const historyIndex = this.history.lastIndexOf(requestingStep.message);
      if (historyIndex >= 0) this.history.splice(historyIndex, 1);
      const replayIndex = this.replay.findLastIndex(
        (entry) => entry.type === 'message' && entry.message === requestingStep.message,
      );
      if (replayIndex >= 0) this.replay.splice(replayIndex, 1);
    }
    const summary = readCompactionSummary(record);
    const contextSummary = readString(record, 'contextSummary') ?? summary;
    const compactedCount = readNumber(record, 'compactedCount') ?? readNumber(record, 'count') ?? 0;
    const keptTail = this.selectLegacyKeptTail(record);
    const result: CompactionResult = {
      summary,
      contextSummary,
      compactedCount,
      tokensBefore: readNumber(record, 'tokensBefore') ?? 0,
      tokensAfter:
        readNumber(record, 'tokensAfter') ??
        estimateTokens(contextSummary) + estimateTokensForMessages(keptTail),
      keptUserMessageCount: readNumber(record, 'keptUserMessageCount') ?? keptTail.length,
      keptHeadUserMessageCount: readNumber(record, 'keptHeadUserMessageCount'),
      droppedCount: readNumber(record, 'droppedCount'),
    };
    this.patchLastCompaction({ result });
    const summaryMessage: ContextMessage = {
      role: 'user',
      content: [{ type: 'text', text: contextSummary }],
      origin: { kind: 'compaction_summary' },
    };
    this.history =
      readNumber(record, 'keptUserMessageCount') === undefined &&
      compactedCount < this.history.length
        ? [summaryMessage, ...this.history.slice(compactedCount)]
        : [summaryMessage];
    this.openSteps.clear();
    this.openCallIndexes.clear();
    this.pendingToolResultIds.clear();
    this.deferred = [];
    this.requestingStep = undefined;
    if (requestingStep !== undefined) {
      this.openAssistantStep(requestingStep.uuid, time);
    }
  }

  private patchLastCompaction(patch: { readonly result: CompactionResult | 'cancelled' }): void {
    const last = this.replay.findLast((record) => record.type !== 'turn_ended');
    if (last?.type === 'compaction') {
      Object.assign(last, patch);
    }
  }

  private selectLegacyKeptTail(record: WireRecord): ContextMessage[] {
    if (
      readNumber(record, 'tokensAfter') !== undefined &&
      readNumber(record, 'keptUserMessageCount') !== undefined
    ) {
      return [];
    }
    const compactable = this.history.filter((message) => isRealUserInput(message));
    const selected: ContextMessage[] = [];
    let remaining = COMPACT_USER_MESSAGE_MAX_TOKENS;
    for (let i = compactable.length - 1; i >= 0 && remaining > 0; i--) {
      const message = compactable[i]!;
      const tokens = estimateTokensForMessages([message]);
      selected.unshift(message);
      if (tokens > remaining) break;
      remaining -= tokens;
    }
    return selected;
  }

  private createGoal(record: WireRecord, time: number): void {
    const state: FoldGoalState = {
      goalId: record['goalId'] as string,
      objective: record['objective'] as string,
      completionCriterion: readString(record, 'completionCriterion'),
      status: 'active',
      turnsUsed: 0,
      tokensUsed: 0,
      wallClockMs: 0,
      budgetLimits: {},
    };
    this.goal = state;
    this.push(
      { type: 'goal_updated', snapshot: goalSnapshot(state), change: { kind: 'created' } },
      time,
    );
  }

  private updateGoal(record: WireRecord, time: number): void {
    const state = this.goal;
    if (state === undefined) return;
    const status = record['status'] as GoalStatus | undefined;
    const reason = readString(record, 'reason');
    const objective = readString(record, 'objective');
    if (objective !== undefined) state.objective = objective;
    if (status !== undefined) {
      state.status = status;
      state.terminalReason = status === 'active' ? undefined : reason;
    }
    const turnsUsed = readNumber(record, 'turnsUsed');
    if (turnsUsed !== undefined) state.turnsUsed = turnsUsed;
    const tokensUsed = readNumber(record, 'tokensUsed');
    if (tokensUsed !== undefined) state.tokensUsed = tokensUsed;
    const wallClockMs = readNumber(record, 'wallClockMs');
    if (wallClockMs !== undefined) state.wallClockMs = wallClockMs;
    const budgetLimits = record['budgetLimits'] as GoalBudgetLimits | undefined;
    if (budgetLimits !== undefined) state.budgetLimits = budgetLimits;
    if (status === undefined) return;
    const actor = record['actor'] as GoalActor | undefined;
    this.push(
      {
        type: 'goal_updated',
        snapshot: goalSnapshot(state),
        change:
          status === 'complete'
            ? {
                kind: 'completion',
                status,
                reason,
                stats: {
                  turnsUsed: state.turnsUsed,
                  tokensUsed: state.tokensUsed,
                  wallClockMs: state.wallClockMs,
                },
                actor,
              }
            : { kind: 'lifecycle', status, reason, actor },
      },
      time,
    );
  }

  private applyForked(time: number): void {
    if (this.goal === undefined) return;
    this.goal = undefined;
    this.appendMessage(
      {
        role: 'user',
        content: [
          { type: 'text', text: `<system-reminder>\n${GOAL_FORK_CLEARED_REMINDER}\n</system-reminder>` },
        ],
          origin: { kind: 'system_trigger', name: 'goal_fork_cleared' },
      },
      time,
    );
  }

  private updateConfig(record: WireRecord, time: number): void {
    const config: AgentConfigUpdateData = {
      modelAlias: readString(record, 'modelAlias'),
      profileName: readString(record, 'profileName'),
      thinkingLevel: readString(record, 'thinkingEffort') ?? readString(record, 'thinkingLevel'),
      systemPrompt: readString(record, 'systemPrompt'),
    };
    this.push({ type: 'config_updated', config }, time);
  }

  private recordApprovalResult(record: WireRecord, time: number): void {
    const approval: PermissionApprovalResultRecord = {
      turnId: record['turnId'] as number,
      toolCallId: record['toolCallId'] as string,
      toolName: record['toolName'] as string,
      action: record['action'] as string,
      sessionApprovalRule: readString(record, 'sessionApprovalRule'),
      result: record['result'] as PermissionApprovalResultRecord['result'],
    };
    this.push({ type: 'approval_result', record: approval }, time);
  }
}

function goalSnapshot(state: FoldGoalState): GoalSnapshot {
  return {
    goalId: state.goalId,
    objective: state.objective,
    completionCriterion: state.completionCriterion,
    status: state.status,
    turnsUsed: state.turnsUsed,
    tokensUsed: state.tokensUsed,
    wallClockMs: state.wallClockMs,
    budget: goalBudgetReport(state),
    terminalReason: state.terminalReason,
  };
}

function goalBudgetReport(state: FoldGoalState): GoalBudgetReport {
  const tokenBudget = state.budgetLimits.tokenBudget ?? null;
  const turnBudget = state.budgetLimits.turnBudget ?? null;
  const wallClockBudgetMs = state.budgetLimits.wallClockBudgetMs ?? null;
  const tokenBudgetReached = tokenBudget !== null && state.tokensUsed >= tokenBudget;
  const turnBudgetReached = turnBudget !== null && state.turnsUsed >= turnBudget;
  const wallClockBudgetReached =
    wallClockBudgetMs !== null && state.wallClockMs >= wallClockBudgetMs;
  return {
    tokenBudget,
    turnBudget,
    wallClockBudgetMs,
    remainingTokens: tokenBudget === null ? null : Math.max(0, tokenBudget - state.tokensUsed),
    remainingTurns: turnBudget === null ? null : Math.max(0, turnBudget - state.turnsUsed),
    remainingWallClockMs:
      wallClockBudgetMs === null ? null : Math.max(0, wallClockBudgetMs - state.wallClockMs),
    tokenBudgetReached,
    turnBudgetReached,
    wallClockBudgetReached,
    overBudget: tokenBudgetReached || turnBudgetReached || wallClockBudgetReached,
  };
}

function isRealUserInput(message: ContextMessage): boolean {
  if (message.role !== 'user') return false;
  const origin = message.origin;
  if (origin === undefined) return true;
  switch (origin.kind) {
    case 'user':
      return true;
    case 'skill_activation':
    case 'plugin_command':
      return origin.trigger === 'user-slash';
    default:
      return false;
  }
}

function readString(record: WireRecord, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
}

function readNumber(record: WireRecord, key: string): number | undefined {
  const value = record[key];
  return typeof value === 'number' ? value : undefined;
}

function readTurnEndReason(value: unknown): TurnEndReason | undefined {
  switch (value) {
    case 'completed':
    case 'cancelled':
    case 'failed':
    case 'blocked':
      return value;
    default:
      return undefined;
  }
}

function readErrorPayload(value: unknown): KimiErrorPayload | undefined {
  const error = wireRecordObject(value);
  const code = error?.['code'];
  const message = error?.['message'];
  if (typeof code !== 'string' || typeof message !== 'string') return undefined;
  const name = error?.['name'];
  const details = wireRecordObject(error?.['details']);
  return {
    code: code as ErrorCode,
    message,
    ...(typeof name === 'string' ? { name } : {}),
    ...(details === undefined ? {} : { details }),
    retryable: error?.['retryable'] === true,
  };
}

function readCompactionSummary(record: WireRecord): string {
  const summary = record['summary'];
  if (typeof summary === 'string') return summary;
  const contextSummary = record['contextSummary'];
  if (typeof contextSummary === 'string') return contextSummary;
  if (summary !== null && typeof summary === 'object' && !Array.isArray(summary)) {
    const content = (summary as { readonly content?: unknown }).content;
    if (Array.isArray(content)) {
      let text = '';
      for (const part of content) {
        if (part !== null && typeof part === 'object') {
          const typed = part as { readonly type?: unknown; readonly text?: unknown };
          if (typed.type === 'text' && typeof typed.text === 'string') text += typed.text;
        }
      }
      return text;
    }
  }
  return '';
}
