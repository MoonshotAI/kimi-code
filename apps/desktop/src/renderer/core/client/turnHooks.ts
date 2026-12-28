import type { ConversationTurnHook } from '../conversation/types';
import type { TurnHookRun } from './types';

export type TurnHookRow = Pick<TurnHookRun, 'event' | 'count'>;

export function turnHookRunsOf(hooks: readonly ConversationTurnHook[]): TurnHookRun[] {
  return hooks.map((hook) => ({
    event: hook.event,
    source: hook.source,
    command: hook.command,
    pluginId: hook.plugin_id,
    matcher: hook.matcher,
    count: hook.count,
  }));
}

export function mergeTurnHookRuns(lists: readonly (readonly TurnHookRun[] | undefined)[]): TurnHookRun[] {
  const merged: TurnHookRun[] = [];
  for (const list of lists) {
    for (const hook of list ?? []) {
      const index = merged.findIndex(
        (known) =>
          known.event === hook.event &&
          known.source === hook.source &&
          known.command === hook.command &&
          known.pluginId === hook.pluginId &&
          known.matcher === hook.matcher,
      );
      if (index < 0) merged.push(hook);
      else merged[index] = { ...merged[index]!, count: merged[index]!.count + hook.count };
    }
  }
  return merged;
}

export function turnHookRows(hooks: readonly TurnHookRun[]): TurnHookRow[] {
  const counts = new Map<string, number>();
  for (const hook of hooks) counts.set(hook.event, (counts.get(hook.event) ?? 0) + hook.count);
  return [...counts].map(([event, count]) => ({ event, count }));
}

export function totalTurnHookRuns(hooks: readonly Pick<TurnHookRun, 'count'>[]): number {
  return hooks.reduce((total, hook) => total + hook.count, 0);
}
