import { ILogService } from '#/_base/log/log';
import {
  AGENT_PROFILE_SOURCE_PRIORITY,
  type AgentProfileContribution,
} from '#/app/agentProfileCatalog/agentProfileContribution';
import type { IAgentProfileRegistry } from '#/app/agentProfileCatalog/agentProfileRegistry';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import {
  EXTRA_AGENT_DIRS_SECTION,
  type ExtraAgentDirsConfig,
} from '#/project/projectAgentProfileLoader/configSection';
import { discoverAgentFiles } from '#/project/projectAgentProfileLoader/internal/agentFileDiscovery';
import { AgentProfileLoaderBase } from '#/project/projectAgentProfileLoader/internal/agentProfileLoader';
import { configuredAgentRoots } from '#/project/projectAgentProfileLoader/internal/agentRoots';
import { IUserAgentProfileLoader } from '#/project/projectAgentProfileLoader/userAgentProfileLoader';
import { IProjectContext } from '#/project/projectContext/projectContext';
import { IProjectDirs } from '#/project/projectDirs/projectDirs';

import type { IExtraAgentProfileLoader } from './extraAgentProfileLoader';
import { profilesFromDiscovery } from './internal/agentProfileFromFile';

const EXTRA_AGENT_DIRS_LISTING_HINT_THRESHOLD = 40;

export class ExtraAgentProfileLoaderService
  extends AgentProfileLoaderBase
  implements IExtraAgentProfileLoader
{
  declare readonly _serviceBrand: undefined;

  protected readonly sourceId = 'extra';
  protected readonly priority = AGENT_PROFILE_SOURCE_PRIORITY.extra;

  constructor(
    @IConfigService private readonly configService: IConfigService,
    @IProjectContext private readonly workspace: IProjectContext,
    @IProjectDirs private readonly dirs: IProjectDirs,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IHostFileSystem private readonly fs: IHostFileSystem,
    @ILogService log: ILogService,
    @IUserAgentProfileLoader private readonly user: IUserAgentProfileLoader,
    registry?: IAgentProfileRegistry,
  ) {
    super(log, registry);
    this._register(
      this.configService.onDidSectionChange((event) => {
        if (event.domain === EXTRA_AGENT_DIRS_SECTION) {
          void this.reload().catch((error) => {
            this.log.warn(`agent profile loader "extra" reload failed: ${String(error)}`);
          });
        }
      }),
    );
    this._register(
      this.dirs.onDidChange(() => {
        void this.reload().catch((error) => {
          this.log.warn(`agent profile loader "extra" primary reload failed: ${String(error)}`);
        });
      }),
    );
    this.start();
  }

  protected override get workspaceKey(): string {
    return this.workspace.workspaceId;
  }

  protected async load(): Promise<AgentProfileContribution> {
    await this.configService.ready;
    const dirs = this.configService.get<ExtraAgentDirsConfig>(EXTRA_AGENT_DIRS_SECTION) ?? [];
    const contribution = profilesFromDiscovery(
      await discoverAgentFiles(
        this.fs,
        await configuredAgentRoots(
          this.fs,
          dirs,
          this.dirs.primary,
          this.bootstrap.osHomeDir,
          'extra',
          (message, error) => {
            this.log.warn(message, error);
          },
        ),
        (message) => this.log.warn(message),
      ),
      (context) => this.user.getDefaultProfile().renderSystemPrompt(context),
    );
    if (contribution.profiles.length > EXTRA_AGENT_DIRS_LISTING_HINT_THRESHOLD) {
      this.log.warn(
        `extra agent dirs contributed ${String(contribution.profiles.length)} agent profiles; the Agent tool description lists only a bounded number of discovered types, so name the type explicitly or route through a skill`,
      );
    }
    return contribution;
  }
}
