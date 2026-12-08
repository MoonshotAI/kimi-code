import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { ILogService } from '#/_base/log/log';
import { IConfigService } from '#/app/config/config';
import { IPluginService } from '#/app/plugin/plugin';
import { LifecycleScope } from '#/app/scopes';
import { IAppStateService } from '#/app/state/appState';
import { PluginSkillSource } from '#/features/skill/project/pluginSkillSource';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { defineState } from '#/state/state';

import { IBuiltinSkillSource } from './builtinSkillSource';
import { InMemorySkillCatalog } from './registry';
import { SkillCatalogStore, type ISkillCatalogStore } from './skillCatalogStore';
import { ISkillDiscovery } from './skillDiscovery';
import { realpathOrSelf } from './skillRoots';
import type { SkillContribution } from './skillSource';
import { IUserFileSkillSource } from './userFileSkillSource';

export const userSkillCatalogContributionsKey = defineState<
  Map<string, { readonly c: SkillContribution; readonly priority: number }>
>('userSkillCatalog.contributions', () => new Map());
export const userSkillCatalogMergedKey = defineState<InMemorySkillCatalog>(
  'userSkillCatalog.merged',
  () => new InMemorySkillCatalog(),
);

export interface IUserSkillCatalog extends ISkillCatalogStore {
  readonly _serviceBrand: undefined;
}

export const IUserSkillCatalog: ServiceIdentifier<IUserSkillCatalog> =
  createDecorator<IUserSkillCatalog>('userSkillCatalog');

export class UserSkillCatalogService extends SkillCatalogStore implements IUserSkillCatalog {
  declare readonly _serviceBrand: undefined;

  readonly ready: Promise<void>;

  constructor(
    @IBuiltinSkillSource builtin: IBuiltinSkillSource,
    @IUserFileSkillSource user: IUserFileSkillSource,
    @IPluginService plugins: IPluginService,
    @ISkillDiscovery discovery: ISkillDiscovery,
    @IConfigService config: IConfigService,
    @IHostFileSystem hostFs: IHostFileSystem,
    @IAppStateService private readonly states: IAppStateService,
    @ILogService log: ILogService,
  ) {
    const sources = [
      builtin,
      user,
      new PluginSkillSource(discovery, plugins),
      new PluginSkillSource(discovery, plugins, true),
    ].toSorted((a, b) => a.priority - b.priority);
    super(sources, config, (path) => realpathOrSelf(hostFs, path), log);
    this.states.contributeState(userSkillCatalogContributionsKey);
    this.states.contributeState(userSkillCatalogMergedKey);
    this.ready = this.start();
  }

  protected override get contributions(): Map<
    string,
    { readonly c: SkillContribution; readonly priority: number }
  > {
    return this.states.get(userSkillCatalogContributionsKey);
  }

  protected override get merged(): InMemorySkillCatalog {
    return this.states.get(userSkillCatalogMergedKey);
  }

  protected override set merged(value: InMemorySkillCatalog) {
    this.states.set(userSkillCatalogMergedKey, value);
  }
}

registerScopedService(
  LifecycleScope.App,
  IUserSkillCatalog,
  UserSkillCatalogService,
  ScopeActivation.OnScopeCreated,
  'userSkillCatalog',
);
