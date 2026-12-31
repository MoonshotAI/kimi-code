import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { combinedDisposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { SKILLS_SECTION_PROSE } from '#/app/agentProfileCatalog/profile-shared';
import { hashReminderText } from '#/features/reminder/hashStateFold';
import {
  hashEntryBlocks,
  registerEntryDiffReminder,
  renderEntryDiff,
  type EntryDiffLabels,
} from '#/features/reminder/entryDiffReminder';
import { IAgentReminderService } from '#/features/reminder/reminderService';

import { formatModelSkill } from './catalog/registry';
import type { SkillCatalog, SkillSource } from './catalog/types';
import { ISessionSkillCatalog } from './session/skillCatalog';

export const SKILLS_CATALOG_REMINDER_VARIANT = 'skills_catalog';

const MODEL_SKILL_SOURCES: readonly SkillSource[] = ['project', 'user', 'extra', 'builtin'];
const WORKSPACE_LINE_PREFIX = '  Workspace: ';
const SKILL_ENTRY_HEADER = /^- (\S.*?):(?:\s|$)/;

const SKILLS_DIFF_LABELS: EntryDiffLabels = {
  addedHeader: 'Newly available skills:\n',
  modifiedHeader: 'Updated skills (unchanged skills remain as listed earlier):\n',
  removedHeader: 'No longer available skills:\n',
  renderRemoved: (id) => `- ${id}`,
  joiner: '\n',
};

export interface ISkillsCatalogReminderService {
  readonly _serviceBrand: undefined;
}

export const ISkillsCatalogReminderService: ServiceIdentifier<ISkillsCatalogReminderService> =
  createDecorator<ISkillsCatalogReminderService>('skillsCatalogReminderService');

function skillEntryKey(name: string, workspace?: string): string {
  return workspace === undefined ? name : `${name}\n${WORKSPACE_LINE_PREFIX}${workspace}`;
}

function parseSkillEntries(listing: string): Map<string, string> {
  const entries = new Map<string, string>();
  const lines = listing.split('\n');
  let currentName: string | undefined;
  let currentWorkspace: string | undefined;
  let currentBlock: string[] = [];
  let skipSection = false;

  const flush = (): void => {
    if (currentName !== undefined) {
      entries.set(skillEntryKey(currentName, currentWorkspace), currentBlock.join('\n'));
    }
    currentName = undefined;
    currentWorkspace = undefined;
    currentBlock = [];
  };

  for (const line of lines) {
    if (line.startsWith('### ')) {
      flush();
      skipSection = line.slice(4).trim().startsWith('Skill roots');
      continue;
    }
    if (skipSection) continue;
    const skillMatch = SKILL_ENTRY_HEADER.exec(line);
    if (skillMatch !== null) {
      flush();
      currentName = skillMatch[1]!.trim();
      currentBlock = [line];
      continue;
    }
    if (currentName !== undefined) {
      if (line.startsWith(WORKSPACE_LINE_PREFIX)) {
        const workspace = line.slice(WORKSPACE_LINE_PREFIX.length).trim();
        if (workspace.length > 0) currentWorkspace = workspace;
      }
      currentBlock.push(line);
    }
  }
  flush();
  return entries;
}

function collectSkillEntries(catalog: SkillCatalog, listing: string): Map<string, string> {
  if (typeof (catalog as Partial<SkillCatalog>).listInvocableSkills !== 'function') {
    return parseSkillEntries(listing);
  }
  const skills = catalog.listInvocableSkills().filter((skill) => skill.metadata.isSubSkill !== true);
  const entries = new Map<string, string>();
  for (const source of MODEL_SKILL_SOURCES) {
    for (const skill of skills) {
      if (skill.source !== source) continue;
      entries.set(skillEntryKey(skill.name, skill.workspaceDir), formatModelSkill(skill).join('\n'));
    }
  }
  return entries;
}

export class SkillsCatalogReminderService
  extends Service
  implements ISkillsCatalogReminderService
{
  declare readonly _serviceBrand: undefined;

  constructor(
    @IAgentReminderService reminder: IAgentReminderService,
    @IAgentLoopService loop: IAgentLoopService,
    @IAgentToolPolicyService private readonly toolPolicy: IAgentToolPolicyService,
    @ISessionSkillCatalog private readonly skillCatalog: ISessionSkillCatalog,
    @ILogService log: ILogService,
  ) {
    super();

    const control = registerEntryDiffReminder({
      reminder,
      variant: SKILLS_CATALOG_REMINDER_VARIANT,
      log,
      label: 'skills catalog',
      compute: async (state, signal) => {
        if (loop.data().profileName === undefined) return undefined;
        const skillActive = this.toolPolicy.isToolActive('Skill');
        if (!skillActive) return undefined;
        await this.skillCatalog.ready;
        signal?.throwIfAborted();

        const listing = this.skillCatalog.catalog.getModelSkillListing();
        const currEntries = collectSkillEntries(this.skillCatalog.catalog, listing);
        const currHashes = hashEntryBlocks(currEntries);
        const hash = hashReminderText(JSON.stringify({ skillActive, listing }));

        if (state.fullHash === undefined) {
          if (listing.length === 0 || loop.data().profileName === undefined) return undefined;
          return {
            content: `# Skills\n\n${SKILLS_SECTION_PROSE}\n\n${listing}\n\nThis skill listing supersedes any earlier skill listing.`,
            disclosure: { hash, full: true, entryHashes: currHashes },
          };
        }
        if (state.lastHash === hash) return undefined;
        const diffContent = renderEntryDiff(state.entryHashes ?? {}, currEntries, currHashes, SKILLS_DIFF_LABELS);
        if (diffContent.length === 0 || loop.data().profileName === undefined) return undefined;
        return { content: diffContent, disclosure: { hash, full: false, entryHashes: currHashes } };
      },
    });

    const changeSub = this.skillCatalog.onDidChange(control.markDirty);
    this._register(combinedDisposable(control.registration, changeSub));
  }
}
