import { TOWER_NAME } from './paths';
import type { TowerMissionKind, TowerReviewInfo, TowerHandoverState } from './types';

export const HANDOVER_MAX_REVIEW_ROUNDS = 5;

export function allowsHandoverMinorNotesMerge(
  missionKind: TowerMissionKind,
  handover: TowerHandoverState | undefined,
  review: { readonly status: string; readonly merge: string },
): boolean {
  return (
    handover !== undefined &&
    missionKind === 'build' &&
    review.status.startsWith('p2-') &&
    review.merge === 'merge'
  );
}

export function handoverReviewRoundsSinceStart(
  reviews: readonly TowerReviewInfo[],
  handover: TowerHandoverState,
): number {
  const startedMs = Date.parse(handover.startedAt);
  return reviews.filter((review) => review.mtimeMs >= startedMs).length;
}

export function isHandoverReviewBudgetExhausted(
  reviews: readonly TowerReviewInfo[],
  handover: TowerHandoverState,
): boolean {
  return handoverReviewRoundsSinceStart(reviews, handover) >= HANDOVER_MAX_REVIEW_ROUNDS;
}

export function isTowerReviewVerdictAllowed(
  missionKind: TowerMissionKind,
  handover: TowerHandoverState | undefined,
  reviewer: string,
): boolean {
  if (handover === undefined) return true;
  return !(missionKind === 'build' && reviewer === TOWER_NAME);
}
