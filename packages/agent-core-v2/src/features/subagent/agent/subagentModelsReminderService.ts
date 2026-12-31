import { Disposable } from '#/_base/di/lifecycle';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentToolPolicyService } from '#/features/permission/agent/toolPolicy/toolPolicy';
import { IConfigService } from '#/app/config/config';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import type { ContextInjectionContext, ContextInjectionResult } from '#/features/reminder/types';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { ICloudSecondaryModelService } from '#/features/subagent/session/cloudSecondaryModel';
import {
  INHERIT_SUBAGENT_MODEL,
  resolveSubagentModelPool,
  subagentModelCandidates,
  type NormalizedSubagentModelEntry,
  type SubagentModelPool,
} from '#/features/subagent/session/configSection';

import {
  IAgentSubagentModelsReminderService,
  type SubagentModelsDisclosure,
} from './subagentModelsReminder';

export const SUBAGENT_MODELS_REMINDER_VARIANT = 'subagent_models';

export class AgentSubagentModelsReminderService
  extends Disposable
  implements IAgentSubagentModelsReminderService
{
  declare readonly _serviceBrand: undefined;

  constructor(
    @IAgentReminderService reminder: IAgentReminderService,
    @IAgentLoopService private readonly profile: IAgentLoopService,
    @IAgentToolPolicyService private readonly toolPolicy: IAgentToolPolicyService,
    @IConfigService private readonly config: IConfigService,
    @IProviderCatalogService private readonly modelCatalog: IProviderCatalogService,
    @ICloudSecondaryModelService private readonly cloudSecondaryModel?: ICloudSecondaryModelService,
  ) {
    super();
    this._register(
      reminder.register<SubagentModelsDisclosure>(
        SUBAGENT_MODELS_REMINDER_VARIANT,
        (context) => this.inject(context),
      ),
    );
  }

  private async inject({
    lastDisclosure,
  }: ContextInjectionContext<SubagentModelsDisclosure>): Promise<
    ContextInjectionResult<SubagentModelsDisclosure> | undefined
  > {
    const loopData = this.profile.data();
    if (loopData.profileName === undefined) return undefined;
    if (!this.hasActiveSubagentTool()) return undefined;
    await this.cloudSecondaryModel?.ready;
    this.cloudSecondaryModel?.refreshInBackground();
    const current = currentDisclosure(
      resolveSubagentModelPool(this.config, this.modelCatalog),
      loopData.modelAlias,
    );
    if (sameDisclosure(lastDisclosure ?? INHERITING, current)) return undefined;
    return { content: renderSubagentModelsReminder(current), disclosure: current };
  }

  private hasActiveSubagentTool(): boolean {
    return (
      this.toolPolicy.isToolActive('Agent') ||
      this.toolPolicy.isToolActive('AgentSwarm') ||
      this.toolPolicy.isToolActive('TowerSpawn')
    );
  }
}

const INHERITING: SubagentModelsDisclosure = { models: {} };

function inheritedCallerEntry(callerModelAlias: string | undefined): NormalizedSubagentModelEntry {
  return {
    description:
      callerModelAlias !== undefined && callerModelAlias.length > 0
        ? `inherits your current model (${callerModelAlias}) and thinking effort`
        : 'inherits your model and thinking effort',
  };
}

function currentDisclosure(
  pool: SubagentModelPool | undefined,
  callerModelAlias: string | undefined,
): SubagentModelsDisclosure {
  if (pool === undefined) return INHERITING;
  if (Object.keys(pool.models).length === 0) {
    return pool.followMain === true ? INHERITING : { unavailable: true, models: {} };
  }
  const candidates = subagentModelCandidates(pool);
  const inheritedEntry = inheritedCallerEntry(callerModelAlias);
  const models: Record<string, NormalizedSubagentModelEntry> = {};
  for (const alias of candidates) {
    models[alias] = alias === INHERIT_SUBAGENT_MODEL ? inheritedEntry : pool.models[alias]!;
  }
  return {
    ...(candidates.length > 1 && pool.rule !== undefined ? { rule: pool.rule } : {}),
    models,
  };
}

function sameEntry(
  left: NormalizedSubagentModelEntry | undefined,
  right: NormalizedSubagentModelEntry | undefined,
): boolean {
  return left?.description === right?.description && left?.effort === right?.effort;
}

function sameDisclosure(
  left: SubagentModelsDisclosure,
  right: SubagentModelsDisclosure,
): boolean {
  if (left.rule !== right.rule) return false;
  if ((left.unavailable === true) !== (right.unavailable === true)) return false;
  const leftKeys = Object.keys(left.models);
  return (
    leftKeys.length === Object.keys(right.models).length &&
    leftKeys.every(
      (key) => Object.hasOwn(right.models, key) && sameEntry(left.models[key], right.models[key]),
    )
  );
}

function formatModelLine(label: string, description: string): string {
  const singleLine = description.replaceAll(/\s*\r?\n\s*/g, ' ').trim();
  return singleLine === '' ? `- ${label}` : `- ${label}: ${singleLine}`;
}

function renderSubagentModelsReminder(disclosure: SubagentModelsDisclosure): string {
  const entries = Object.entries(disclosure.models);
  const lines = ['Subagent model notice (replaces any earlier one).', ''];
  if (disclosure.unavailable === true) {
    lines.push(
      'No subagent model is currently available from [secondary_model]: spawning subagents will fail until a candidate model is added or follow_main is enabled.',
    );
  } else if (entries.length === 0) {
    lines.push(
      'No subagent model is configured now: new subagents inherit your model and thinking effort. Omit the model parameter.',
    );
  } else {
    lines.push(
      entries.length === 1
        ? 'Every new subagent runs on this model, bound automatically (omit the model parameter):'
        : 'Available subagent models (pass one via model for every new subagent):',
    );
    for (const [alias, entry] of entries) {
      const effortMarker = entry.effort !== undefined ? ` [effort: ${entry.effort}]` : '';
      lines.push(formatModelLine(`${alias}${effortMarker}`, entry.description));
    }
    if (disclosure.rule !== undefined) lines.push('', 'Selection rule:', disclosure.rule);
  }
  return lines.join('\n');
}
