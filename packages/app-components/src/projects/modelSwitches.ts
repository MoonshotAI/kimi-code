import { computed, type ComputedRef } from 'vue';
import type { AppThreadModelSwitch } from '@moonshot-ai/app-core/api';
import type { ChatTurn } from '@moonshot-ai/app-core/client/types';
import { useCoordinatedProject } from './useSessionProject';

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

export function useCoordinatorSwitches(options: {
  sessionId: () => string | null | undefined;
  turns: () => readonly ChatTurn[];
  hasEarlierTurns: () => boolean;
}): ComputedRef<Map<string, AppThreadModelSwitch[]>> {
  const project = useCoordinatedProject(options.sessionId);
  return computed(() => {
    const switches = project.value?.modelSwitches ?? [];
    return switches.length === 0 ? new Map<string, AppThreadModelSwitch[]>() : switchesByTurn(options.turns(), switches, options.hasEarlierTurns());
  });
}
