import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import {
  isCompactionSummaryOrigin,
  variantInjectionOrigin,
} from '#/features/reminder/hashStateFold';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import type { ReminderFold } from '#/features/reminder/types';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';

import {
  ENVIRONMENT_SNAPSHOT_REMINDER_VARIANT,
  type EnvironmentSnapshotDisclosure,
} from './environmentSnapshotReminder';

export const WORKSPACE_DIRS_REMINDER_VARIANT = 'workspace_dirs';

export interface WorkspaceDirsDisclosure {
  readonly additionalDirs: readonly string[];
}

interface WorkspaceDirsState {
  readonly additionalDirs?: readonly string[];
}

export interface IAgentWorkspaceDirsReminderService {
  readonly _serviceBrand: undefined;
}

export const IAgentWorkspaceDirsReminderService: ServiceIdentifier<IAgentWorkspaceDirsReminderService> =
  createDecorator<IAgentWorkspaceDirsReminderService>('agentWorkspaceDirsReminder');

function isDirsDisclosure(value: unknown): value is WorkspaceDirsDisclosure {
  if (typeof value !== 'object' || value === null) return false;
  const dirs = (value as Record<string, unknown>)['additionalDirs'];
  return Array.isArray(dirs) && dirs.every((dir) => typeof dir === 'string');
}

const workspaceDirsFold: ReminderFold<WorkspaceDirsState> = {
  initial: () => ({}),
  reduce: (state, message) => {
    if (isCompactionSummaryOrigin(message)) return {};
    const origin =
      variantInjectionOrigin(message, WORKSPACE_DIRS_REMINDER_VARIANT) ??
      variantInjectionOrigin(message, ENVIRONMENT_SNAPSHOT_REMINDER_VARIANT);
    const disclosure: unknown = origin?.disclosure;
    if (!isDirsDisclosure(disclosure)) return state;
    return { additionalDirs: (disclosure as EnvironmentSnapshotDisclosure).additionalDirs };
  },
};

function renderDirsChange(
  added: readonly string[],
  removed: readonly string[],
  workDir: string,
  effective: readonly string[],
): string {
  const lines = ['Project directory configuration changed.'];
  if (added.length > 0) lines.push(`Added directories: ${added.join(', ')}.`);
  if (removed.length > 0) lines.push(`Removed directories: ${removed.join(', ')}.`);
  lines.push(`Effective directories: ${[workDir, ...effective].join(', ')}.`);
  lines.push(
    'The updated directory set is already effective for subsequent tool calls and supersedes earlier directory information.',
  );
  return lines.join('\n');
}

export class AgentWorkspaceDirsReminderService
  extends Disposable
  implements IAgentWorkspaceDirsReminderService
{
  declare readonly _serviceBrand: undefined;

  constructor(
    @IAgentReminderService reminder: IAgentReminderService,
    @IAgentScopeContext scopeContext: IAgentScopeContext,
    @IAgentLoopService loop: IAgentLoopService,
    @ISessionWorkspaceContext private readonly workspace: ISessionWorkspaceContext,
  ) {
    super();
    if (scopeContext.agentId !== MAIN_AGENT_ID) return;
    this._register(
      reminder.registerState<WorkspaceDirsState>(
        WORKSPACE_DIRS_REMINDER_VARIANT,
        workspaceDirsFold,
        (state) => {
          if (loop.data().profileName === undefined) return undefined;
          const previous = state.additionalDirs;
          if (previous === undefined) return undefined;
          const current = [...this.workspace.additionalDirs];
          const previousSet = new Set(previous);
          const currentSet = new Set(current);
          const added = current.filter((dir) => !previousSet.has(dir));
          const removed = previous.filter((dir) => !currentSet.has(dir));
          if (added.length === 0 && removed.length === 0) return undefined;
          return {
            content: renderDirsChange(added, removed, this.workspace.workDir, current),
            disclosure: { additionalDirs: current } satisfies WorkspaceDirsDisclosure,
          };
        },
      ),
    );
  }
}
