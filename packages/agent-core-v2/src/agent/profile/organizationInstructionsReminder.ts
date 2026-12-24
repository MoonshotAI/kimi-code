import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import { IAgentLoopService } from '#/agent/loop/loop';
import { renderOrganizationInstructions } from '#/app/agentProfileCatalog/organizationInstructions';
import {
  hashReminderText,
  registerHashReminder,
} from '#/features/reminder/hashStateFold';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { ISessionSnapshotService } from '#/session/sessionSnapshot/sessionSnapshot';

export const ORGANIZATION_INSTRUCTIONS_REMINDER_VARIANT = 'organization_instructions';

export interface IAgentOrganizationInstructionsReminderService {
  readonly _serviceBrand: undefined;
}

export const IAgentOrganizationInstructionsReminderService: ServiceIdentifier<IAgentOrganizationInstructionsReminderService> =
  createDecorator<IAgentOrganizationInstructionsReminderService>('agentOrganizationInstructionsReminder');

export class AgentOrganizationInstructionsReminderService
  extends Disposable
  implements IAgentOrganizationInstructionsReminderService
{
  declare readonly _serviceBrand: undefined;

  constructor(
    @IAgentReminderService reminder: IAgentReminderService,
    @IAgentLoopService loop: IAgentLoopService,
    @ISessionSnapshotService private readonly sessionSnapshots: ISessionSnapshotService,
    @ILogService log: ILogService,
  ) {
    super();
    this._register(
      registerHashReminder(
        reminder,
        ORGANIZATION_INSTRUCTIONS_REMINDER_VARIANT,
        loop,
        log,
        'organization instructions',
        (signal) => this.resolveSnapshot(signal),
      ),
    );
  }

  private async resolveSnapshot(signal?: AbortSignal): Promise<{ content: string; hash: string; empty: boolean } | undefined> {
    signal?.throwIfAborted();
    const raw = (await this.sessionSnapshots.get('organizationInstructions')) ?? undefined;
    signal?.throwIfAborted();
    const rendered = renderOrganizationInstructions(raw);
    const hash = hashReminderText(rendered);
    if (rendered.length === 0) {
      return { content: 'Organization instructions are no longer set; disregard any earlier organization instructions.', hash, empty: true };
    }
    return {
      content: `${rendered}\n\nThese organization instructions are current and supersede any earlier organization instructions.`,
      hash,
      empty: false,
    };
  }
}
