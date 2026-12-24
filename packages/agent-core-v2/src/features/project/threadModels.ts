import type { KimiProjectMeta, ModelLimit, ModelPause, ModelUse, ProjectRoleModel, ThreadModelSwitch } from './projectTypes';
import type { UsableRoleModel } from './roleModelChoice';
import { USAGE_LIMIT_FIRST_RETRY_MS, usageLimitBackoffMs, usageLimitFloorMs } from './threadUsageLimit';

export const MAX_KEPT_MODEL_SWITCHES = 20;

type ModelLimits = ModelUse['modelLimits'];
type Pauses = NonNullable<ModelUse['modelPauses']>;

/** For threads whose role lists no models. */
export function threadModelsOf(project: KimiProjectMeta | undefined): readonly ProjectRoleModel[] {
  if (project === undefined) return [];
  return project.defaultThreadModels.length > 0 ? project.defaultThreadModels : project.coordinatorModels;
}

export function isOutOfQuota(limits: ModelLimits, model: string | undefined, now = Date.now()): boolean {
  return model !== undefined && (limits?.[model]?.until ?? 0) > now;
}

export function newModelLimit(retryAfterMs: number | undefined, hits: number, now: number): ModelLimit {
  return retryAfterMs === undefined
    ? { until: now + usageLimitBackoffMs(hits), at: now }
    : { until: now + retryAfterMs, at: now, named: true };
}

/** How long to stay away from a model that failed: longer each time until it finishes a turn again. */
export function newModelPause(previous: ModelPause | undefined, limit: ModelLimit | undefined, now: number): ModelPause {
  const failures = (previous?.failures ?? 0) + 1;
  const until =
    limit?.named === true
      ? Math.max(limit.until, now + usageLimitFloorMs(failures))
      : now + usageLimitBackoffMs(failures);
  return { until, failures };
}

/** Without the entry of one model; undefined when nothing is left. */
export function withoutModel<T>(
  byModel: Readonly<Record<string, T>> | undefined,
  model: string | undefined,
): Readonly<Record<string, T>> | undefined {
  if (byModel === undefined || model === undefined) return byModel;
  const { [model]: _gone, ...others } = byModel;
  return Object.keys(others).length === 0 ? undefined : others;
}

/**
 * New agents start from the top; a limit that was hit a while ago is not taken for granted. The models that are
 * passed over get a pause, so that the agent returns to them later.
 */
export function modelForNewThread(
  usable: readonly UsableRoleModel[],
  others: Iterable<ModelUse>,
  now = Date.now(),
): { readonly chosen?: UsableRoleModel; readonly modelPauses?: Pauses } {
  const until = new Map<string, number>();
  for (const { modelLimits } of others) {
    for (const [model, limit] of Object.entries(modelLimits ?? {})) {
      if (limit.until <= now || now - limit.at > USAGE_LIMIT_FIRST_RETRY_MS) continue;
      until.set(model, Math.max(until.get(model) ?? 0, limit.until));
    }
  }
  const resetOf = ({ item }: UsableRoleModel): number => until.get(item.model) ?? 0;
  const chosen =
    usable.find((candidate) => resetOf(candidate) === 0) ?? usable.toSorted((a, b) => resetOf(a) - resetOf(b))[0];
  if (chosen === undefined) return {};
  const passed = usable.slice(0, usable.indexOf(chosen));
  if (passed.length === 0) return { chosen };
  return {
    chosen,
    modelPauses: Object.fromEntries(passed.map((entry) => [entry.item.model, { until: resetOf(entry), failures: 1 }])),
  };
}

/** The list is walked on from the present entry and then from its top, because an earlier model may be back. */
export function nextRoleModel(
  entries: readonly ProjectRoleModel[],
  usable: readonly UsableRoleModel[],
  use: ModelUse,
  tried: ReadonlySet<string>,
  now = Date.now(),
): UsableRoleModel | undefined {
  const present = presentEntry(entries, use);
  const inOrder = [...entries.slice(present + 1), ...entries.slice(0, present + 1)];
  return inOrder
    .flatMap((entry) => usable.find((candidate) => candidate.entry === entry) ?? [])
    .find(
      ({ item }) => item.model !== use.model && !tried.has(item.model) && !isOutOfQuota(use.modelLimits, item.model, now),
    );
}

/** The first model above the present one that was left and may be tried again. */
export function restoredModel(
  entries: readonly ProjectRoleModel[],
  usable: readonly UsableRoleModel[],
  use: ModelUse,
  now = Date.now(),
): UsableRoleModel | undefined {
  if (!followsRoleList(use, entries)) return undefined;
  const above = entries.slice(0, Math.max(0, presentEntry(entries, use)));
  return usable.find(({ entry, item }) => {
    const until = pausedUntil(use, item.model);
    return above.includes(entry) && until !== undefined && until <= now && !isOutOfQuota(use.modelLimits, item.model, now);
  });
}

/** Undefined for a model that was never left. Files of earlier versions know only the switches. */
function pausedUntil({ modelPauses, modelSwitches }: ModelUse, model: string): number | undefined {
  const pause = modelPauses?.[model];
  if (pause !== undefined) return pause.until;
  const left = modelSwitches?.findLast(({ from, reason }) => from === model && reason !== 'restored');
  return left && (left.resetsAt ?? left.at + USAGE_LIMIT_FIRST_RETRY_MS);
}

function presentEntry(entries: readonly ProjectRoleModel[], { roleModel, model }: ModelUse): number {
  return entries.findIndex((entry) => entry.model === (roleModel ?? model));
}

/** When the first of the other models that were tried may be used again. */
export function firstOtherReset(use: ModelUse, now: number, onlyNamed: boolean): number | undefined {
  if (use.roleModel === null) return undefined;
  const times = Object.entries(use.modelLimits ?? {}).flatMap(([model, { until, named }]) =>
    model !== use.model && until > now && (named === true || !onlyNamed) ? [until] : [],
  );
  return times.length === 0 ? undefined : Math.min(...times);
}

/** A model that somebody chose for this one agent has no successor. Files of earlier versions do not say who chose. */
export function followsRoleList(use: ModelUse, entries: readonly ProjectRoleModel[]): boolean {
  if (use.roleModel !== undefined) return use.roleModel !== null;
  return entries.some(({ model }) => model === use.model);
}

export function withModelSwitch(
  { model, modelLimits, modelSwitches }: ModelUse,
  to: string,
  reason: ThreadModelSwitch['reason'],
): ModelUse['modelSwitches'] {
  if (model === undefined) return modelSwitches;
  const limit = reason === 'quota' ? modelLimits?.[model] : undefined;
  const entry = { from: model, to, reason, at: Date.now(), ...(limit?.named === true ? { resetsAt: limit.until } : {}) };
  return [...(modelSwitches ?? []), entry].slice(-MAX_KEPT_MODEL_SWITCHES);
}
