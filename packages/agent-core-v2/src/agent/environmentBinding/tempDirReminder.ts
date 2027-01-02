import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';

export const TEMP_DIR_REMINDER_VARIANT = 'temp_dir';

export interface IAgentTempDirReminderService {
  readonly _serviceBrand: undefined;
}

export const IAgentTempDirReminderService: ServiceIdentifier<IAgentTempDirReminderService> =
  createDecorator<IAgentTempDirReminderService>('agentTempDirReminder');

export class AgentTempDirReminderService extends Disposable implements IAgentTempDirReminderService {
  declare readonly _serviceBrand: undefined;

  private emitted = false;

  constructor(
    @IAgentReminderService reminder: IAgentReminderService,
    @IAgentLoopService loop: IAgentLoopService,
    @ISessionWorkspaceContext workspace: ISessionWorkspaceContext,
  ) {
    super();
    this._register(
      reminder.register(TEMP_DIR_REMINDER_VARIANT, () => {
        if (this.emitted || loop.data().profileName === undefined) return undefined;
        this.emitted = true;
        return '.tmp/ under the working directory is available for storing any temporary files.';
      }),
    );
  }
}
