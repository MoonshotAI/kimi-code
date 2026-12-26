import type { ModelCatalogItem } from '#/features/providerCatalog/catalog/model/catalog';
import type { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

import { acceptsStoredThinking, canTurnThinkingOff, matchCatalogModel } from './projectModels';
import type { ProjectRoleModel } from './projectTypes';

export type RoleModelCatalog = Pick<
  IProviderCatalogService,
  'listModels' | 'findByName' | 'getDefaultModelId' | 'listProviders' | 'getProviderConfig'
>;

/** An entry of a role's list that can be used now. */
export interface UsableRoleModel {
  readonly entry: ProjectRoleModel;
  readonly item: ModelCatalogItem;
}

export interface ChosenThinking {
  readonly thinking?: string;
  /** The level that was asked for and lies outside the range of the role. */
  readonly moved?: string;
}

/** Leaves out models that were removed and models of an account that is signed out. */
export async function usableRoleModels(
  catalog: RoleModelCatalog,
  entries: readonly ProjectRoleModel[],
): Promise<readonly UsableRoleModel[]> {
  if (entries.length === 0) return [];
  const [items, signedOut] = await Promise.all([catalog.listModels(), signedOutProviders(catalog)]);
  return entries.flatMap((entry) => {
    const item = matchCatalogModel(items, entry.model, catalog);
    return item === undefined || signedOut.has(item.provider) ? [] : [{ entry, item }];
  });
}

/** An entry with both ends at one level. */
export function fixedLevelOf({ from, to }: ProjectRoleModel): string | undefined {
  return from === to ? from : undefined;
}

/** Without a requested level the default of the model; either is moved to the nearest end of the entry's range. */
export function thinkingWithin(
  { entry, item }: UsableRoleModel,
  requested: string | undefined,
): ChosenThinking {
  const efforts = item.support_efforts ?? [];
  if (efforts.length === 0) return thinkingWithoutLevels(entry, item, requested);
  const levels = canTurnThinkingOff(item) ? ['off', ...efforts] : efforts;
  const placeOf = (level: string | undefined): number | undefined => {
    const place = level === undefined ? -1 : levels.indexOf(level);
    return place < 0 ? undefined : place;
  };
  const ends = [placeOf(entry.from), placeOf(entry.to)].filter((place) => place !== undefined).toSorted((a, b) => a - b);
  const low = placeOf(entry.from) === undefined ? 0 : ends[0]!;
  const high = placeOf(entry.to) === undefined ? levels.length - 1 : ends.at(-1)!;
  const start = placeOf(requested) ?? placeOf(item.default_effort) ?? (ends.length === 0 ? undefined : high);
  if (start === undefined) return {};
  const place = Math.min(Math.max(start, low), high);
  const moved = placeOf(requested) !== undefined && place !== start;
  return { thinking: levels[place]!, ...(moved ? { moved: requested! } : {}) };
}

/** Such a model may still take the fixed level of an earlier version, for example "on". */
function thinkingWithoutLevels(
  { from, to }: ProjectRoleModel,
  item: ModelCatalogItem,
  requested: string | undefined,
): ChosenThinking {
  const fixed = from !== undefined && from === to && acceptsStoredThinking(item, from) ? from : undefined;
  if (fixed !== undefined && requested !== undefined && requested !== fixed) return { thinking: fixed, moved: requested };
  const thinking = fixed ?? requested ?? item.default_effort;
  return thinking === undefined ? {} : { thinking };
}

/** A provider without a key may still work, such as a model server on this computer; one that needs a sign-in does not. */
async function signedOutProviders(catalog: RoleModelCatalog): Promise<ReadonlySet<string>> {
  const providers = await catalog.listProviders().catch(() => []);
  return new Set(
    providers
      .filter(({ id, status }) => status !== 'connected' && catalog.getProviderConfig(id)?.oauth !== undefined)
      .map(({ id }) => id),
  );
}
