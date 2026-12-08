import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

import type { ISkillCatalogStore } from '#/features/skill/catalog/skillCatalogStore';
import type { ISessionSkillCatalogData } from '#/features/skill/session/skillCatalogData';

export interface IProjectSkillCatalog extends ISkillCatalogStore {
  readonly _serviceBrand: undefined;

  sessionData(): ISessionSkillCatalogData;
}

export const IProjectSkillCatalog: ServiceIdentifier<IProjectSkillCatalog> =
  createDecorator<IProjectSkillCatalog>('workspaceSkillCatalog');
