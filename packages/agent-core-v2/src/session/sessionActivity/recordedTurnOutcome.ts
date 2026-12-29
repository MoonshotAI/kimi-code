import type { LoopEmitted, TurnOutcome } from '@moonshot-ai/core/loop/index';

import { isTurnStartingBlocked } from '#/agent/loop/outcome';
import type { CanonicalReplayFrame } from '#/wire/v1x/index';

export interface RecordedTurnEnd {
  readonly turnId: number;
  readonly outcome: TurnOutcome;
}

type TurnBoundaryEvent = Extract<LoopEmitted, { type: 'turn.started' | 'turn.resumed' | 'turn.ended' }>;

export function lastRecordedTurnEnd(frames: readonly CanonicalReplayFrame[]): RecordedTurnEnd | undefined {
  const unrecordedBlockedTurnIds = new Set<number>();
  let normalTurnId: number | undefined;
  for (const frame of frames) {
    if (frame.event.type !== 'turn.started' && frame.event.type !== 'turn.resumed' && frame.event.type !== 'turn.ended') continue;
    const event = frame.event as TurnBoundaryEvent;
    if (event.type === 'turn.started') {
      normalTurnId = event.trigger === 'normal' ? event.turnId : undefined;
      continue;
    }
    if (event.type === 'turn.resumed') {
      normalTurnId = undefined;
      continue;
    }
    if (isTurnStartingBlocked(event.outcome) && normalTurnId === event.turnId) {
      unrecordedBlockedTurnIds.add(event.turnId);
    }
    normalTurnId = undefined;
  }
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    if (frames[index]!.event.type !== 'turn.ended') continue;
    const event = frames[index]!.event as Extract<LoopEmitted, { type: 'turn.ended' }>;
    if (unrecordedBlockedTurnIds.has(event.turnId) || isCrashedAbort(event.outcome)) continue;
    return { turnId: event.turnId, outcome: event.outcome };
  }
  return undefined;
}

function isCrashedAbort(outcome: TurnOutcome): boolean {
  if (outcome.type !== 'aborted') return false;
  const reason = outcome.reason;
  return typeof reason === 'object' && reason !== null && (reason as { readonly reason?: unknown }).reason === 'crashed';
}
