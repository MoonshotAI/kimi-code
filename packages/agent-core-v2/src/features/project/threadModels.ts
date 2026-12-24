import type { ModelLimit, ProjectRoleModel, ProjectThreadRecord } from './projectTypes';
import type { UsableRoleModel } from './roleModelChoice';
import { USAGE_LIMIT_FIRST_RETRY_MS, usageLimitBackoffMs } from './threadUsageLimit';

type ModelLimits = ProjectThreadRecord['modelLimits'];

export function isOutOfQuota(limits: ModelLimits, model: string | undefined, now = Date.now()): boolean {
  return model !== undefined && (limits?.[model]?.until ?? 0) > now;
}

export function newModelLimit(retryAfterMs: number | undefined, hits: number, now: number): ModelLimit {
  return retryAfterMs === undefined
    ? { until: now + usageLimitBackoffMs(hits), at: now }
    : { until: now + retryAfterMs, at: now, named: true };
}

/** New threads start from the top; a limit that was hit a while ago is not taken for granted. */
export function modelForNewThread(
  usable: readonly UsableRoleModel[],
  threads: Iterable<ProjectThreadRecord>,
  now = Date.now(),
): UsableRoleModel | undefined {
  const until = new Map<string, number>();
  for (const { modelLimits } of threads) {
    for (const [model, limit] of Object.entries(modelLimits ?? {})) {
      if (limit.until <= now || now - limit.at > USAGE_LIMIT_FIRST_RETRY_MS) continue;
      until.set(model, Math.max(until.get(model) ?? 0, limit.until));
    }
  }
  const resetOf = ({ item }: UsableRoleModel): number => until.get(item.model) ?? 0;
  return usable.find((candidate) => resetOf(candidate) === 0) ?? usable.toSorted((a, b) => resetOf(a) - resetOf(b))[0];
}

/** The list is walked on from the present entry and then from its top, because an earlier model may be back. */
export function nextRoleModel(
  entries: readonly ProjectRoleModel[],
  usable: readonly UsableRoleModel[],
  thread: ProjectThreadRecord,
  tried: ReadonlySet<string>,
  now = Date.now(),
): UsableRoleModel | undefined {
  const present = entries.findIndex(({ model }) => model === (thread.roleModel ?? thread.model));
  const inOrder = [...entries.slice(present + 1), ...entries.slice(0, present + 1)];
  return inOrder
    .flatMap((entry) => usable.find((candidate) => candidate.entry === entry) ?? [])
    .find(
      ({ item }) =>
        item.model !== thread.model && !tried.has(item.model) && !isOutOfQuota(thread.modelLimits, item.model, now),
    );
}

/** When the first of the other models that a thread has tried may be used again. */
export function firstOtherReset(thread: ProjectThreadRecord, now: number, onlyNamed: boolean): number | undefined {
  if (thread.roleModel === null) return undefined;
  const times = Object.entries(thread.modelLimits ?? {}).flatMap(([model, { until, named }]) =>
    model !== thread.model && until > now && (named === true || !onlyNamed) ? [until] : [],
  );
  return times.length === 0 ? undefined : Math.min(...times);
}

/** A model that somebody chose for this one thread has no successor. Files of earlier versions do not say who chose. */
export function followsRoleList(thread: ProjectThreadRecord, entries: readonly ProjectRoleModel[]): boolean {
  if (thread.roleModel !== undefined) return thread.roleModel !== null;
  return entries.some(({ model }) => model === thread.model);
}
