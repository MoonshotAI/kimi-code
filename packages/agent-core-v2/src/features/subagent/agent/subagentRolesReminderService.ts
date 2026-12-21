import { createHash } from 'node:crypto';

import { Disposable } from '#/_base/di/lifecycle';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import type { AgentProfile } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { delegatableSubagentAllowlist } from '#/app/agentProfileCatalog/profile-shared';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import type {
  ContextInjectionContext,
  ContextInjectionResult,
} from '#/features/reminder/types';
import { ISessionAgentProfileCatalog } from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalog';

import {
  IAgentSubagentRolesReminderService,
  type SubagentRolesDisclosure,
} from './subagentRolesReminder';

export const SUBAGENT_ROLES_REMINDER_VARIANT = 'subagent_roles';

export class AgentSubagentRolesReminderService
  extends Disposable
  implements IAgentSubagentRolesReminderService
{
  declare readonly _serviceBrand: undefined;

  constructor(
    @IAgentReminderService reminder: IAgentReminderService,
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @IAgentToolPolicyService private readonly toolPolicy: IAgentToolPolicyService,
    @ISessionAgentProfileCatalog private readonly catalog: ISessionAgentProfileCatalog,
  ) {
    super();
    this._register(
      reminder.register<SubagentRolesDisclosure>(
        SUBAGENT_ROLES_REMINDER_VARIANT,
        (context) => this.inject(context),
      ),
    );
  }

  private async inject({
    lastDisclosure,
    signal,
  }: ContextInjectionContext<SubagentRolesDisclosure>): Promise<
    ContextInjectionResult<SubagentRolesDisclosure> | undefined
  > {
    const own = this.loop.data();
    if (own.profileName === undefined) return undefined;
    if (!this.hasActiveSubagentTool()) return undefined;
    await this.catalog.ready;
    signal?.throwIfAborted();
    const listing = renderRoleListing(visibleProfiles(this.catalog, own));
    const hash = createHash('sha256').update(listing).digest('hex');
    if (lastDisclosure?.hash === hash) return undefined;
    return {
      content: `Available agent types (pass via subagent_type; this listing replaces any earlier one):\n${listing}`,
      disclosure: { hash },
    };
  }

  private hasActiveSubagentTool(): boolean {
    return this.toolPolicy.isToolActive('Agent') || this.toolPolicy.isToolActive('AgentSwarm');
  }
}

function visibleProfiles(
  catalog: ISessionAgentProfileCatalog,
  own: { readonly profileName?: string; readonly subagents?: readonly string[] },
): readonly AgentProfile[] {
  const profiles = catalog.list();
  const allowlist = delegatableSubagentAllowlist(catalog, own);
  if (allowlist === undefined) return profiles;
  return profiles.filter((profile) => allowlist.includes(profile.name));
}

function renderRoleListing(profiles: readonly AgentProfile[]): string {
  if (profiles.length === 0) {
    return '- none (no subagent types are currently available for this agent)';
  }
  return profiles
    .map((profile) => {
      const details = [profile.description, profile.whenToUse].filter(
        (part): part is string => part !== undefined && part.length > 0,
      );
      return details.length === 0 ? `- ${profile.name}` : `- ${profile.name}: ${details.join(' ')}`;
    })
    .join('\n');
}
