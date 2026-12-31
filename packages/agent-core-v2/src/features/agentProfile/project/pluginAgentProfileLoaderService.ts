import { ILogService } from '#/_base/log/log';
import { IPluginService } from '#/features/plugin/app/plugin';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { IProjectContext } from '#/project/projectContext/projectContext';

import { discoverAgentFiles } from './internal/agentFileDiscovery';
import { AgentProfileLoaderBase } from './internal/agentProfileLoader';
import {
  AGENT_PROFILE_SOURCE_PRIORITY,
  type AgentProfileContribution,
} from '#/features/agentProfile/catalog/agentProfileContribution';
import type { IAgentProfileRegistry } from '#/features/agentProfile/catalog/agentProfileRegistry';
import { profilesFromDiscovery } from './internal/agentProfileFromFile';
import { IUserAgentProfileLoader } from './userAgentProfileLoader';
import { IPluginAgentProfileLoader } from './pluginAgentProfileLoader';

export class PluginAgentProfileLoaderService
  extends AgentProfileLoaderBase
  implements IPluginAgentProfileLoader
{
  declare readonly _serviceBrand: undefined;

  protected readonly sourceId: string;
  protected readonly priority: number;

  constructor(
    @IPluginService private readonly plugins: IPluginService,
    @IHostFileSystem private readonly fs: IHostFileSystem,
    @ILogService log: ILogService,
    @IUserAgentProfileLoader private readonly user: IUserAgentProfileLoader,
    @IProjectContext private readonly project: IProjectContext,
    registry?: IAgentProfileRegistry,
    private readonly managed = false,
  ) {
    super(log, registry);
    this.sourceId = managed ? 'managed-plugin' : 'plugin';
    this.priority = managed
      ? AGENT_PROFILE_SOURCE_PRIORITY.managedPlugin
      : AGENT_PROFILE_SOURCE_PRIORITY.plugin;
    this._register(
      this.plugins.onDidReload((event) => {
        event.waitUntil(this.reload().catch((error: unknown) => {
          this.log.warn(`agent profile loader "${this.sourceId}" reload failed: ${String(error)}`);
        }));
      }),
    );
    this.start();
  }

  protected override get workspaceKey(): string {
    return this.project.workspaceId;
  }

  protected async load(): Promise<AgentProfileContribution> {
    const roots = this.managed
      ? await this.plugins.managedPluginAgentRoots()
      : await this.plugins.pluginAgentRoots();
    return profilesFromDiscovery(
      await discoverAgentFiles(this.fs, roots, (message) => {
        this.log.warn(message);
      }),
      (context) => this.user.getDefaultProfile().renderSystemPrompt(context),
    );
  }
}

