import { Disposable } from '#/_base/di/lifecycle';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IConfigService } from '#/app/config/config';
import { LifecycleScope } from '#/app/scopes';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import type { ContextInjectionContext, ContextInjectionResult } from '#/features/reminder/types';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import {
  INHERIT_SUBAGENT_MODEL,
  resolveSubagentModelPool,
  subagentModelCandidates,
  type NormalizedSubagentModelEntry,
  type SubagentModelPool,
} from '#/session/subagent/configSection';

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
  ) {
    super();
    this._register(
      reminder.register<SubagentModelsDisclosure>(
        SUBAGENT_MODELS_REMINDER_VARIANT,
        (context) => this.inject(context),
      ),
    );
  }

  private inject({
    lastDisclosure,
  }: ContextInjectionContext<SubagentModelsDisclosure>):
    | ContextInjectionResult<SubagentModelsDisclosure>
    | undefined {
    if (this.profile.data().profileName === undefined) return undefined;
    if (!this.hasActiveSubagentTool()) return undefined;
    const pool = resolveSubagentModelPool(this.config, this.modelCatalog);
    const current = currentDisclosure(pool);
    const unchanged =
      lastDisclosure === undefined
        ? !offersModels(current)
        : sameDisclosure(lastDisclosure, current);
    if (unchanged) return undefined;
    return {
      content: renderSubagentModelsReminder(current, pool, lastDisclosure !== undefined),
      disclosure: current,
    };
  }

  private hasActiveSubagentTool(): boolean {
    return (
      this.toolPolicy.isToolActive('Agent') ||
      this.toolPolicy.isToolActive('AgentSwarm') ||
      this.toolPolicy.isToolActive('TowerSpawn')
    );
  }
}

const NO_SUBAGENT_MODELS: SubagentModelsDisclosure = { models: {} };
const INHERITED_CALLER_ENTRY: NormalizedSubagentModelEntry = {
  description: 'inherits your model and thinking effort',
};

function currentDisclosure(pool: SubagentModelPool | undefined): SubagentModelsDisclosure {
  if (pool === undefined) return NO_SUBAGENT_MODELS;
  const candidates = subagentModelCandidates(pool);
  if (candidates.length <= 1) return NO_SUBAGENT_MODELS;
  const models: Record<string, NormalizedSubagentModelEntry> = {};
  for (const alias of candidates) {
    models[alias] = alias === INHERIT_SUBAGENT_MODEL ? INHERITED_CALLER_ENTRY : pool.models[alias]!;
  }
  return {
    ...(pool.rule !== undefined ? { rule: pool.rule } : {}),
    models,
  };
}

function offersModels(disclosure: SubagentModelsDisclosure): boolean {
  return Object.keys(disclosure.models).length > 0;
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
  const leftKeys = Object.keys(left.models);
  const rightKeys = Object.keys(right.models);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key, index) => rightKeys[index] === key && sameEntry(left.models[key], right.models[key]))
  );
}

function formatModelLine(label: string, description: string): string {
  const singleLine = description.replaceAll(/\s*\r?\n\s*/g, ' ').trim();
  return singleLine === '' ? `- ${label}` : `- ${label}: ${singleLine}`;
}

function renderSubagentModelsReminder(
  disclosure: SubagentModelsDisclosure,
  pool: SubagentModelPool | undefined,
  changed: boolean,
): string {
  if (!offersModels(disclosure)) {
    if (pool !== undefined && subagentModelCandidates(pool).length === 0) {
      return 'The subagent model list was withdrawn: no subagent models are currently available from [secondary_model]. Spawning subagents will fail until a candidate model is added or follow_main is enabled.';
    }
    if (pool !== undefined) {
      return 'The subagent model list was withdrawn: only one subagent model is configured now, and subagents bind it automatically. Omit the model parameter.';
    }
    return 'The subagent model list was withdrawn: no [secondary_model] pool is configured now. Omit the model parameter; subagents inherit your model.';
  }
  const lines = ['Available subagent models (pass one via model for every new subagent):'];
  for (const [alias, entry] of Object.entries(disclosure.models)) {
    const effortMarker = entry.effort !== undefined ? ` [effort: ${entry.effort}]` : '';
    lines.push(formatModelLine(`${alias}${effortMarker}`, entry.description));
  }
  const body =
    disclosure.rule !== undefined
      ? `${lines.join('\n')}\n\nSelection rule:\n${disclosure.rule}`
      : lines.join('\n');
  if (!changed) return body;
  return `The available subagent models changed; the list below replaces any earlier subagent model list.\n\n${body}`;
}

registerScopedService(
  LifecycleScope.Agent,
  IAgentSubagentModelsReminderService,
  AgentSubagentModelsReminderService,
  ScopeActivation.OnScopeCreated,
  'subagent',
);
