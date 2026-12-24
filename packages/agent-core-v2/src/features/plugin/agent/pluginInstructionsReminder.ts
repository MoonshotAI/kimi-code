import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { ILogService } from '#/_base/log/log';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { PLUGIN_SECTIONS_PROSE } from '#/app/agentProfileCatalog/profile-shared';
import {
  hashReminderText,
  registerHashReminder,
} from '#/features/reminder/hashStateFold';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { defineState } from '#/state/state';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { WarningIssued } from '#/agent/profile/profileOps';
import { IPluginService } from '../app/plugin';

export const PLUGIN_INSTRUCTIONS_REMINDER_VARIANT = 'plugin_instructions';
export const PLUGIN_SECTIONS_MAX_BYTES = 64 * 1024;

export const pluginInstructionsBudgetWarningsKey = defineState<Set<string>>(
  'pluginInstructionsReminder.emittedBudgetWarnings',
  () => new Set(),
);

export interface IPluginInstructionsReminderService {
  readonly _serviceBrand: undefined;
}

export const IPluginInstructionsReminderService: ServiceIdentifier<IPluginInstructionsReminderService> =
  createDecorator<IPluginInstructionsReminderService>('pluginInstructionsReminderService');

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
    this._register(
      registerHashReminder(
        reminder,
        PLUGIN_INSTRUCTIONS_REMINDER_VARIANT,
        loop,
        log,
        'plugin instructions',
        (signal) => this.resolveSnapshot(signal),
      ),
    );
  }

  private async resolveSnapshot(signal?: AbortSignal): Promise<{ content: string; hash: string; empty: boolean } | undefined> {
    signal?.throwIfAborted();
    const sections = await this.plugins.enabledSystemPrompts();
    signal?.throwIfAborted();

    const parts: string[] = [];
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
      parts.push(block);
    }
    await this.warnSkipped(skipped);

    const resolved = parts.join('\n\n');
    const hash = hashReminderText(resolved);
    if (resolved.length === 0) {
      return { content: 'Enabled plugins no longer contribute system instructions; disregard any earlier plugin instruction sections.', hash, empty: true };
    }
    return {
      content: `# Plugin Instructions\n\n${PLUGIN_SECTIONS_PROSE}\n\n${resolved}\n\nThese plugin instructions are current and supersede any earlier plugin instruction sections.`,
      hash,
      empty: false,
    };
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
