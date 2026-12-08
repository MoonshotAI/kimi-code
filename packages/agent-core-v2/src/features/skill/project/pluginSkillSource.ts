import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { Event } from '#/_base/event';
import { ISkillDiscovery } from '#/features/skill/catalog/skillDiscovery';
import {
  MANAGED_PLUGIN_SKILL_SOURCE_ID,
  PLUGIN_SKILL_SOURCE_ID,
  SKILL_SOURCE_PRIORITY,
  type ISkillSource,
  type SkillContribution,
} from '#/features/skill/catalog/skillSource';
import { IPluginService } from '#/app/plugin/plugin';

export interface IPluginSkillSource extends ISkillSource {
  readonly _serviceBrand: undefined;
}

export const IPluginSkillSource: ServiceIdentifier<IPluginSkillSource> =
  createDecorator<IPluginSkillSource>('pluginSkillSource');

export { PLUGIN_SKILL_SOURCE_ID };

export class PluginSkillSource implements IPluginSkillSource {
  declare readonly _serviceBrand: undefined;

  readonly id: string;
  readonly priority: number;
  readonly onDidChange: Event<void> = (listener, thisArg, disposables) =>
    this.plugins.onDidReload(
      () => listener.call(thisArg, undefined as void),
      undefined,
      disposables,
    );

  constructor(
    @ISkillDiscovery private readonly discovery: ISkillDiscovery,
    @IPluginService private readonly plugins: IPluginService,
    private readonly managed = false,
  ) {
    this.id = managed ? MANAGED_PLUGIN_SKILL_SOURCE_ID : PLUGIN_SKILL_SOURCE_ID;
    this.priority = managed ? SKILL_SOURCE_PRIORITY.managedPlugin : SKILL_SOURCE_PRIORITY.plugin;
  }

  async load(): Promise<SkillContribution> {
    const roots = this.managed
      ? await this.plugins.managedPluginSkillRoots()
      : await this.plugins.pluginSkillRoots();
    if (roots.length === 0) return { skills: [] };
    return this.discovery.discover(roots);
  }
}

