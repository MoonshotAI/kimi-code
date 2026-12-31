import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { combinedDisposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { PLUGIN_SECTIONS_PROSE } from '#/features/agentProfile/catalog/profile-shared';
import { hashReminderText } from '#/features/reminder/hashStateFold';
import {
  hashEntryBlocks,
  registerEntryDiffReminder,
  renderEntryDiff,
  type EntryDiffLabels,
} from '#/features/reminder/entryDiffReminder';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { defineState } from '#/state/state';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { WarningIssued } from '#/features/agentProfile/agent/profileOps';
import { IPluginService } from '../app/plugin';

export const PLUGIN_INSTRUCTIONS_REMINDER_VARIANT = 'plugin_instructions';
export const PLUGIN_SECTIONS_MAX_BYTES = 64 * 1024;

const PLUGIN_DIFF_LABELS: EntryDiffLabels = {
  addedHeader: 'New plugin instructions:\n',
  modifiedHeader: 'Updated plugin instructions (unchanged plugin instructions remain as listed earlier):\n',
  removedHeader: 'No longer contributing system instructions:\n',
  renderRemoved: (id) => `- plugin ${id}`,
  joiner: '\n\n',
};

export const pluginInstructionsBudgetWarningsKey = defineState<Set<string>>(
  'pluginInstructionsReminder.emittedBudgetWarnings',
  () => new Set(),
);

export interface IPluginInstructionsReminderService {
  readonly _serviceBrand: undefined;
}

export const IPluginInstructionsReminderService: ServiceIdentifier<IPluginInstructionsReminderService> =
  createDecorator<IPluginInstructionsReminderService>('pluginInstructionsReminderService');

function buildPluginBlocks(
  sections: readonly { readonly pluginId: string; readonly content: string }[],
): { readonly blocks: Map<string, string>; readonly skipped: readonly string[] } {
  const byPlugin = new Map<string, string[]>();
  const skipped: string[] = [];
  let totalBytes = 0;

  for (const section of sections) {
    const block = `<!-- From: plugin ${section.pluginId} -->\n${section.content}`;
    const bytes = Buffer.byteLength(block, 'utf8');
    if (totalBytes + bytes > PLUGIN_SECTIONS_MAX_BYTES) {
      skipped.push(section.pluginId);
      continue;
    }
    totalBytes += bytes;
    const list = byPlugin.get(section.pluginId) ?? [];
    list.push(block);
    byPlugin.set(section.pluginId, list);
  }

  const blocks = new Map<string, string>();
  for (const [pluginId, list] of byPlugin) blocks.set(pluginId, list.join('\n\n'));
  return { blocks, skipped };
}

export class PluginInstructionsReminderService
  extends Service
  implements IPluginInstructionsReminderService
{
  declare readonly _serviceBrand: undefined;

  constructor(
    @IAgentReminderService reminder: IAgentReminderService,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentLoopService loop: IAgentLoopService,
    @IPluginService private readonly plugins: IPluginService,
    @IAgentStateService private readonly states: IAgentStateService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @ILogService log: ILogService,
  ) {
    super();
    this.states.contributeState(pluginInstructionsBudgetWarningsKey);
    if (scopeContext.agentId !== MAIN_AGENT_ID) return;

    const control = registerEntryDiffReminder({
      reminder,
      variant: PLUGIN_INSTRUCTIONS_REMINDER_VARIANT,
      log,
      label: 'plugin instructions',
      compute: async (state, signal) => {
        if (loop.data().profileName === undefined) return undefined;
        signal?.throwIfAborted();
        const sections = await this.plugins.enabledSystemPrompts();
        signal?.throwIfAborted();
        if (loop.data().profileName === undefined) return undefined;

        const { blocks, skipped } = buildPluginBlocks(sections);
        await this.warnSkipped(skipped);

        const currHashes = hashEntryBlocks(blocks);
        const resolved = [...blocks.values()].join('\n\n');
        const hash = hashReminderText(resolved);

        if (state.fullHash === undefined) {
          if (resolved.length === 0 || loop.data().profileName === undefined) return undefined;
          return {
            content: `# Plugin Instructions\n\n${PLUGIN_SECTIONS_PROSE}\n\n${resolved}\n\nThese plugin instructions are current and supersede any earlier plugin instruction sections.`,
            disclosure: { hash, full: true, entryHashes: currHashes },
          };
        }
        if (state.lastHash === hash) return undefined;
        const diffContent = renderEntryDiff(state.entryHashes ?? {}, blocks, currHashes, PLUGIN_DIFF_LABELS);
        if (diffContent.length === 0 || loop.data().profileName === undefined) return undefined;
        return { content: diffContent, disclosure: { hash, full: false, entryHashes: currHashes } };
      },
    });

    const reloadSub = this.plugins.onDidReload(control.markDirty);
    const mutateSub = this.plugins.onDidMutate(control.markDirty);
    this._register(combinedDisposable(control.registration, reloadSub, mutateSub));
  }

  private async warnSkipped(skipped: readonly string[]): Promise<void> {
    if (skipped.length === 0) return;
    const emitted = this.states.get(pluginInstructionsBudgetWarningsKey);
    const newlySkipped = skipped.filter((id) => !emitted.has(id));
    if (newlySkipped.length === 0) return;
    for (const id of newlySkipped) emitted.add(id);
    await this.dispatcher.dispatch(
      new WarningIssued({
        agentId: this.scopeContext.agentId,
        message:
          `Plugin system-prompt contributions from ${newlySkipped.map((id) => `"${id}"`).join(', ')} ` +
          `were skipped: the aggregate ${PLUGIN_SECTIONS_MAX_BYTES / 1024} KB budget is exhausted.`,
        code: 'plugin-sections-oversized',
      }),
    );
  }
}
