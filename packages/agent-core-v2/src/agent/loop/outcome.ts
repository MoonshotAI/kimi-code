import type { Cause, LoopEmitted, LoopTurn, StepOutcome, TurnOutcome } from '@moonshot-ai/core/loop/index';

import { CoreErrors } from '#/_base/errors/codes';
import { Error2, isError2 } from '#/_base/errors/errors';
import { fromErrorPayload, isCodedError, toKimiErrorPayload, type KimiErrorPayload } from '#/_base/errors/serialize';
import { isUserCancellation } from '#/_base/utils/abort';
import { PromptErrors } from '#/agent/prompt/errors';
import { ErrorCodes } from '#/errors';
import type { WireRecord } from '#/wire/record';
import { isUndoAnchorTurnPrompt, type TurnPromptAnchorInput } from '#/wire/v1x/undo1x';

import { isMaxStepsExceededError, type TurnResult } from './loop';

export type TurnEndReason = 'completed' | 'cancelled' | 'failed' | 'blocked';
export type TurnInterruptReason = 'user_cancelled' | 'aborted' | 'max_steps' | 'error' | 'filtered' | 'blocked';

export interface TurnEndedFacts {
  readonly turnId: number;
  readonly reason: TurnEndReason;
  readonly error?: KimiErrorPayload;
  readonly durationMs?: number;
  readonly interruptReason?: TurnInterruptReason;
  readonly requestId?: string;
}

export function isTurnStartingBlocked(outcome: TurnOutcome): outcome is Extract<TurnOutcome, { type: 'blocked' }> {
  return outcome.type === 'blocked' && outcome.at === 'turn.starting';
}

export function isRecordedTurnEndedEnvelope(
  event: Extract<LoopEmitted, { type: 'turn.ended' }>,
  turn: LoopTurn | undefined,
): boolean {
  if (turn?.id !== event.turnId) return false;
  return isTurnStartingBlocked(event.outcome) || turn.gatePassed;
}

export function stepStopReason(outcome: StepOutcome): string | undefined {
  if (outcome.type !== 'done' || outcome.cause === undefined) return undefined;
  if (outcome.cause.reason === 'stop_turn') return outcome.cause.message;
  if (outcome.cause.by === 'toolDedupe') return outcome.cause.message ?? outcome.cause.reason;
  return undefined;
}

export function turnStartingBlockedError(cause: Cause): Error2 {
  const message = cause.message ?? cause.reason;
  return new Error2(cause.reason === 'blocked' ? PromptErrors.codes.PROMPT_BLOCKED : CoreErrors.codes.INTERNAL, message);
}

export function turnOutcomeReason(outcome: TurnOutcome): TurnEndReason {
  switch (outcome.type) {
    case 'done':
      return 'completed';
    case 'aborted':
      return 'cancelled';
    case 'failed':
      return 'failed';
    case 'blocked':
      return 'blocked';
  }
}

export function turnInterruptReason(
  result: Extract<TurnResult, { readonly type: 'cancelled' | 'failed' | 'blocked' }>,
): TurnInterruptReason {
  if (result.type === 'cancelled') return isUserCancellation(result.reason) ? 'user_cancelled' : 'aborted';
  if (result.type === 'blocked') return 'blocked';
  return failureInterruptReason(result.error);
}

export function turnEndedFactsOf(
  event: Extract<LoopEmitted, { type: 'turn.ended' }>,
  requestId?: string,
): TurnEndedFacts {
  const { outcome } = event;
  const timing = event.durationMs === undefined ? {} : { durationMs: event.durationMs };
  if (outcome.type === 'done') {
    return {
      turnId: event.turnId,
      reason: 'completed',
      ...timing,
      ...(requestId === undefined ? {} : { requestId }),
    };
  }
  if (outcome.type === 'aborted') {
    return {
      turnId: event.turnId,
      reason: 'cancelled',
      interruptReason: isUserCancellation(outcome.reason) ? 'user_cancelled' : 'aborted',
      ...timing,
    };
  }
  if (outcome.type === 'blocked') {
    if (outcome.at === 'turn.starting') {
      const blocked = outcome.cause.reason === 'blocked';
      return {
        turnId: event.turnId,
        reason: blocked ? 'blocked' : 'failed',
        error: toKimiErrorPayload(turnStartingBlockedError(outcome.cause)),
        interruptReason: blocked ? 'blocked' : 'error',
        ...timing,
      };
    }
    const failure = new Error2(CoreErrors.codes.INTERNAL, outcome.cause.message ?? outcome.cause.reason);
    return {
      turnId: event.turnId,
      reason: 'failed',
      error: toKimiErrorPayload(failure),
      interruptReason: 'error',
      ...timing,
      ...(requestId === undefined ? {} : { requestId }),
    };
  }
  const failure = outcome.error;
  const normalized: unknown = (isError2(failure) ? failure : undefined)
    ?? (isCodedError(failure) ? fromErrorPayload(toKimiErrorPayload(failure)) : undefined)
    ?? failure
    ?? new Error('Turn failed');
  return {
    turnId: event.turnId,
    reason: 'failed',
    error: toKimiErrorPayload(normalized),
    interruptReason: failureInterruptReason(normalized),
    ...timing,
    ...(requestId === undefined ? {} : { requestId }),
  };
}

function failureInterruptReason(error: unknown): TurnInterruptReason {
  if (isMaxStepsExceededError(error)) return 'max_steps';
  if (isError2(error) && error.code === ErrorCodes.PROVIDER_FILTERED) return 'filtered';
  return 'error';
}

export interface RecordedTurnEnd {
  readonly turnId: number;
  readonly reason: TurnEndReason;
}

export function lastRecordedTurnEnd(records: readonly WireRecord[]): RecordedTurnEnd | undefined {
  let nextTurnId = 0;
  let lastEnded: RecordedTurnEnd | undefined;
  let anchorTurnIds: readonly number[] = [];
  for (const record of records) {
    switch (record.type) {
      case 'context.append_loop_event': {
        const event = record['event'] as { readonly type?: unknown; readonly turnId?: unknown } | undefined;
        if (event === undefined || event.type === 'tool.result' || typeof event.turnId !== 'string') break;
        const turnId = Number.parseInt(event.turnId, 10);
        if (!Number.isInteger(turnId)) break;
        if (turnId >= nextTurnId) nextTurnId = turnId + 1;
        if (lastEnded !== undefined && turnId > lastEnded.turnId) lastEnded = undefined;
        break;
      }
      case 'turn.prompt': {
        const rawTurnId = record['turnId'];
        const assigned = typeof rawTurnId === 'number' ? rawTurnId : nextTurnId;
        nextTurnId = Math.max(nextTurnId, assigned + 1);
        if (isUndoAnchorTurnPrompt(record as unknown as TurnPromptAnchorInput)) anchorTurnIds = [...anchorTurnIds, assigned];
        break;
      }
      case 'context.undo': {
        const rawCount = record['count'];
        if (typeof rawCount !== 'number' || !Number.isInteger(rawCount) || rawCount <= 0) break;
        const firstRemoved = anchorTurnIds[anchorTurnIds.length - rawCount];
        anchorTurnIds = anchorTurnIds.slice(0, Math.max(0, anchorTurnIds.length - rawCount));
        if (lastEnded !== undefined && (firstRemoved === undefined || lastEnded.turnId >= firstRemoved)) lastEnded = undefined;
        break;
      }
      case 'context.apply_compaction':
      case 'context.clear':
        anchorTurnIds = [];
        break;
      case 'turn.ended': {
        if (record['promptIds'] !== undefined) break;
        const turnId = record['turnId'];
        const reason = record['reason'];
        if (typeof turnId !== 'number' || !isTurnEndReason(reason)) break;
        lastEnded = { turnId, reason };
        break;
      }
    }
  }
  return lastEnded;
}

function isTurnEndReason(value: unknown): value is TurnEndReason {
  return value === 'completed' || value === 'cancelled' || value === 'failed' || value === 'blocked';
}
