import type { AppThreadModelSwitch } from '@moonshot-ai/app-core/api';
import type { ChatTurn } from '@moonshot-ai/app-core/client/types';

export function switchesByTurn(
  turns: readonly ChatTurn[],
  switches: readonly AppThreadModelSwitch[],
  hasEarlierTurns: boolean,
): Map<string, AppThreadModelSwitch[]> {
  const byTurn = new Map<string, AppThreadModelSwitch[]>();
  if (turns.length === 0) return byTurn;
  for (const item of switches) {
    const at = Date.parse(item.at);
    const turn = turns.findLast(({ createdAt }) => createdAt !== undefined && Date.parse(createdAt) <= at)
      ?? (hasEarlierTurns ? undefined : turns[0]);
    if (turn !== undefined) byTurn.set(turn.id, [...(byTurn.get(turn.id) ?? []), item]);
  }
  return byTurn;
}
