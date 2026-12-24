import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { listDirectory, loadAdditionalDirsInfo } from '#/agent/profile/context';
import {
  ADDITIONAL_DIRS_SECTION_PROSE,
  WINDOWS_NOTES,
} from '#/app/agentProfileCatalog/profile-shared';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { EnvironmentWorkspaceView } from '#/environment/environmentWorkspaceView';
import {
  hashReminderText,
  registerHashReminder,
} from '#/features/reminder/hashStateFold';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';

export const ENVIRONMENT_SNAPSHOT_REMINDER_VARIANT = 'environment_snapshot';

export interface IAgentEnvironmentSnapshotReminderService {
  readonly _serviceBrand: undefined;
}

export const IAgentEnvironmentSnapshotReminderService: ServiceIdentifier<IAgentEnvironmentSnapshotReminderService> =
  createDecorator<IAgentEnvironmentSnapshotReminderService>('agentEnvironmentSnapshotReminder');

export class AgentEnvironmentSnapshotReminderService
  extends Disposable
  implements IAgentEnvironmentSnapshotReminderService
{
  declare readonly _serviceBrand: undefined;

  constructor(
    @IAgentReminderService reminder: IAgentReminderService,
    @IAgentScopeContext scopeContext: IAgentScopeContext,
    @IAgentLoopService loop: IAgentLoopService,
    @IAgentEnvironmentService private readonly environment: IAgentEnvironmentService,
    @ISessionWorkspaceContext private readonly workspace: ISessionWorkspaceContext,
    @ILogService log: ILogService,
  ) {
    super();
    if (scopeContext.agentId !== MAIN_AGENT_ID) return;
    this._register(
      registerHashReminder(
        reminder,
        ENVIRONMENT_SNAPSHOT_REMINDER_VARIANT,
        loop,
        log,
        'environment snapshot',
        (signal) => this.resolveSnapshot(signal),
      ),
    );
  }

  private async resolveSnapshot(signal?: AbortSignal): Promise<{ content: string; hash: string } | undefined> {
    signal?.throwIfAborted();
    const fsAvailable = this.environment.isAvailable(['fs']);
    const lease = this.environment.acquire(fsAvailable ? ['fs'] : []);
    let content: string;
    try {
      const view = new EnvironmentWorkspaceView(lease.environment, {
        workDir: this.workspace.workDir,
        additionalDirs: this.workspace.additionalDirs,
      });
      const host = view.host;
      const shell = host.shellName.length > 0 ? `${host.shellName} (\`${host.shellPath}\`)` : '';
      const sections: string[] = [
        '# Environment',
        '',
        `You are running on **${host.osKind}**; the Bash tool executes commands using **${shell}**.`,
      ];
      if (host.osKind === 'Windows') sections.push('', WINDOWS_NOTES);
      sections.push('', `The current working directory is \`${view.workDir}\`.`);

      if (fsAvailable && lease.environment.fs !== undefined) {
        const deps = { fs: lease.environment.fs, homeDir: host.homeDir };
        const [cwdListing, additionalDirsInfo] = await Promise.all([
          listDirectory(deps, view.workDir, { collapseHiddenDirs: true }),
          loadAdditionalDirsInfo(deps, view.additionalDirs),
        ]);
        signal?.throwIfAborted();
        sections.push(
          '',
          'The directory listing of current working directory is:',
          '',
          '```',
          cwdListing,
          '```',
        );
        if (additionalDirsInfo.length > 0) {
          sections.push(
            '',
            '## Additional Directories',
            '',
            ADDITIONAL_DIRS_SECTION_PROSE,
            '',
            additionalDirsInfo,
          );
        }
      }
      content = sections.join('\n');
    } finally {
      lease.dispose();
    }

    const hash = hashReminderText(content);
    return {
      content: `${content}\n\nThis environment snapshot supersedes any earlier environment, working directory, or directory listing information.`,
      hash,
    };
  }
}
