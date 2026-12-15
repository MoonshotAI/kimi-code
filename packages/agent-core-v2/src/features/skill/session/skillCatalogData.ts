import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { ScopeSeed } from '#/_base/di/scope';
import type { Event } from '#/_base/event';

import type { SkillDisablePolicy } from '#/features/skill/catalog/skillDisablePolicy';
import type { SkillCatalog } from '#/features/skill/catalog/types';

export interface ISessionSkillCatalogData {
  readonly _serviceBrand: undefined;

  readonly ready: Promise<void>;
  readonly catalog: SkillCatalog;
  readonly disablePolicy?: SkillDisablePolicy;
  readonly onDidChange: Event<string>;
}

export const ISessionSkillCatalogData: ServiceIdentifier<ISessionSkillCatalogData> =
  createDecorator<ISessionSkillCatalogData>('sessionSkillCatalogData');

export function sessionSkillCatalogDataSeed(data: ISessionSkillCatalogData): ScopeSeed {
  return [[ISessionSkillCatalogData as ServiceIdentifier<unknown>, data]];
}
