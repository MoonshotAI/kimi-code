import { createHash } from 'node:crypto';

import { createDecorator } from '#/_base/di/instantiation';
import type { Fiber, ServiceFunctionRecipe } from '#/_base/di/fiber';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import type { AgentProfile, AgentProfileContext } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { delegatableSubagentAllowlist } from '#/app/agentProfileCatalog/profile-shared';
import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import type { Message } from '@moonshot-ai/core/llm/message';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import type { ReminderFold } from '#/features/reminder/types';
import { ISessionAgentProfileCatalog } from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalog';

export const SUBAGENT_ROLES_REMINDER_VARIANT = 'subagent_roles';

export interface SubagentRoleListingEntry {
  readonly description?: string;
  readonly whenToUse?: string;
  readonly hash?: string;
}

export interface SubagentRolesDisclosure {
  readonly entries: Readonly<Record<string, SubagentRoleListingEntry>>;
  readonly full?: boolean;
}

export interface SubagentRolesFoldState {
  readonly entries: Readonly<Record<string, SubagentRoleListingEntry>>;
  readonly needsFull: boolean;
}

export interface ISubagentRolesReminder {
  readonly _serviceBrand: undefined;
}

export const ISubagentRolesReminder = createDecorator<ISubagentRolesReminder>('agentSubagentRolesReminder');

export const subagentRolesFold: ReminderFold<SubagentRolesFoldState> = {
  initial: () => ({ entries: {}, needsFull: true }),
  reduce: (state, message) => {
    const origin = originOf(message);
    if (origin?.kind === 'compaction_summary') {
      return state.needsFull ? state : { ...state, needsFull: true };
    }
    if (origin?.kind !== 'injection' || origin.variant !== SUBAGENT_ROLES_REMINDER_VARIANT) return state;
    const disclosure = origin.disclosure as SubagentRolesDisclosure | undefined;
    if (disclosure?.entries === undefined) return { ...state, needsFull: true };
    return {
      entries: disclosure.entries,
      needsFull: disclosure.full === true ? false : state.needsFull,
    };
  },
};

export const subagentRolesReminderService = Object.assign(
  (fiber: Fiber) => {
    const reminder = fiber.get(IAgentReminderService);
    const loop = fiber.get(IAgentLoopService);
    const toolPolicy = fiber.get(IAgentToolPolicyService);
    const catalog = fiber.get(ISessionAgentProfileCatalog);

    const registration = reminder.registerState<SubagentRolesFoldState>(
      SUBAGENT_ROLES_REMINDER_VARIANT,
      subagentRolesFold,
      async (state, { signal }) => {
        const own = loop.data();
        if (own.profileName === undefined) return undefined;
        if (!toolPolicy.isToolActive('Agent') && !toolPolicy.isToolActive('AgentSwarm')) return undefined;

        await catalog.ready;
        signal?.throwIfAborted();

        const next = listingEntries(visibleProfiles(catalog, own));
        if (state.needsFull) {
          return {
            content: `Available agent types (pass via subagent_type):\n${renderRoleLines(next)}`,
            disclosure: { entries: next, full: true } satisfies SubagentRolesDisclosure,
          };
        }

        const diff = diffEntries(state.entries, next);
        if (diff.added.length === 0 && diff.updated.length === 0 && diff.removed.length === 0) return undefined;

        const content = renderDiffContent(diff, next, Object.keys(next).length === 0);
        return {
          content,
          disclosure: { entries: next } satisfies SubagentRolesDisclosure,
        };
      },
    );

    return () => { registration.dispose(); };
  },
  {
    inject: [
      IAgentReminderService,
      IAgentLoopService,
      IAgentToolPolicyService,
      ISessionAgentProfileCatalog,
    ],
  },
) as ServiceFunctionRecipe;

function originOf(message: Message): PromptOrigin | undefined {
  const contextOrigin = (message as ContextMessage).origin;
  if (contextOrigin !== undefined) return contextOrigin;
  return message.attributes?.origin as PromptOrigin | undefined;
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

function listingEntries(profiles: readonly AgentProfile[]): Record<string, SubagentRoleListingEntry> {
  const entries: Record<string, SubagentRoleListingEntry> = {};
  for (const profile of profiles) {
    entries[profile.name] = {
      ...(profile.description !== undefined && profile.description.length > 0
        ? { description: profile.description }
        : {}),
      ...(profile.whenToUse !== undefined && profile.whenToUse.length > 0
        ? { whenToUse: profile.whenToUse }
        : {}),
      hash: profileContentHash(profile),
    };
  }
  return entries;
}

function sameEntry(left: SubagentRoleListingEntry, right: SubagentRoleListingEntry): boolean {
  return (
    left.description === right.description &&
    left.whenToUse === right.whenToUse &&
    (left.hash === undefined || right.hash === undefined || left.hash === right.hash)
  );
}

const PROFILE_FINGERPRINT_CONTEXT: AgentProfileContext = new Proxy(
  {},
  {
    get: (_target, key) => `$<${String(key)}>$`,
  },
);

function profilePromptFingerprint(profile: AgentProfile): string {
  if (typeof profile.systemPrompt !== 'function') return '';
  try {
    return profile.systemPrompt(PROFILE_FINGERPRINT_CONTEXT);
  } catch (error) {
    return `error:${error instanceof Error ? error.message : String(error)}`;
  }
}

function profileContentHash(profile: AgentProfile): string {
  const canonical = JSON.stringify({
    description: profile.description ?? null,
    whenToUse: profile.whenToUse ?? null,
    tools: profile.tools ?? null,
    disallowedTools: profile.disallowedTools ?? null,
    subagents: profile.subagents ?? null,
    prompt: profilePromptFingerprint(profile),
  });
  return createHash('sha256').update(canonical).digest('hex');
}

function formatEntryLine(name: string, entry: SubagentRoleListingEntry): string {
  const details = [entry.description, entry.whenToUse].filter(
    (part): part is string => part !== undefined && part.length > 0,
  );
  return details.length === 0 ? `- ${name}` : `- ${name}: ${details.join(' ')}`;
}

function renderRoleLines(entries: Readonly<Record<string, SubagentRoleListingEntry>>): string {
  const names = Object.keys(entries);
  if (names.length === 0) return '- none (no subagent types are currently available for this agent)';
  return names.map((name) => formatEntryLine(name, entries[name]!)).join('\n');
}

interface RoleDiff {
  readonly added: readonly string[];
  readonly updated: readonly string[];
  readonly removed: readonly string[];
}

function diffEntries(
  before: Readonly<Record<string, SubagentRoleListingEntry>>,
  after: Readonly<Record<string, SubagentRoleListingEntry>>,
): RoleDiff {
  const added = Object.keys(after).filter((name) => !Object.hasOwn(before, name));
  const updated = Object.keys(after).filter(
    (name) => Object.hasOwn(before, name) && !sameEntry(before[name]!, after[name]!),
  );
  const removed = Object.keys(before).filter((name) => !Object.hasOwn(after, name));
  return { added, updated, removed };
}

function renderDiffContent(
  diff: RoleDiff,
  next: Readonly<Record<string, SubagentRoleListingEntry>>,
  isEmptyNow: boolean,
): string {
  const sections: string[] = ['Subagent types changed (apply these changes to your available agent types):'];
  if (diff.added.length > 0) {
    sections.push('Added:', ...diff.added.map((name) => formatEntryLine(name, next[name]!)));
  }
  if (diff.updated.length > 0) {
    sections.push('Updated:', ...diff.updated.map((name) => formatEntryLine(name, next[name]!)));
  }
  if (diff.removed.length > 0) {
    sections.push('Removed:', ...diff.removed.map((name) => `- ${name}`));
  }
  if (diff.updated.length > 0) {
    sections.push(
      'Newly spawned subagents use the latest tools, permissions, and instructions from these updated definitions; already-running subagents keep the definition they started with.',
    );
  }
  if (isEmptyNow) {
    sections.push('No agent types are currently available for this agent.');
  }
  return sections.join('\n');
}
