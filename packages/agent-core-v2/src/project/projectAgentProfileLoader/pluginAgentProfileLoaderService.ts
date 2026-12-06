import { ILogService } from "#/_base/log/log";
import type { IAgentProfileRegistry } from "#/app/agentProfileCatalog/agentProfileRegistry";
import { IPluginService } from "#/app/plugin/plugin";
import { IHostFileSystem } from "#/os/interface/hostFileSystem";
import { IProjectContext } from "#/project/projectContext/projectContext";
import { discoverAgentFiles } from "./internal/agentFileDiscovery";
import { profilesFromDiscovery } from "./internal/agentProfileFromFile";
import { AgentProfileLoaderBase } from "./internal/agentProfileLoader";
import type { IPluginAgentProfileLoader } from "./pluginAgentProfileLoader";
import { IUserAgentProfileLoader } from "./userAgentProfileLoader";
import { AGENT_PROFILE_SOURCE_PRIORITY, type AgentProfileContribution } from "#/app/agentProfileCatalog/agentProfileContribution";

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
    @IProjectContext private readonly workspace: IProjectContext,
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
        event.waitUntil(
          this.reload().catch((error) => {
            this.log.warn(`agent profile loader "${this.sourceId}" reload failed: ${String(error)}`);
          }),
        );
      }),
    );
    this.start();
  }

  protected override get workspaceKey(): string {
    return this.workspace.workspaceId;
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
