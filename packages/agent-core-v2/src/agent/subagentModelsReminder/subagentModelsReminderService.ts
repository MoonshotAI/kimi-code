import { Disposable } from '#/_base/di/lifecycle';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IConfigService } from '#/app/config/config';
import { LifecycleScope } from '#/app/scopes';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import type { ContextInjectionContext, ContextInjectionResult } from '#/features/reminder/types';
import { IProviderCatalogService } from '#/provider-catalog/providerCatalogService';
import {
  resolveSubagentModelPool,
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
    const current = currentDisclosure(pool, this.profile.data().modelAlias);
    const unchanged =
      lastDisclosure === undefined
        ? !offersModels(current)
        : sameDisclosure(lastDisclosure, current);
    if (unchanged) return undefined;
    return {
      content: renderSubagentModelsReminder(current, pool !== undefined, lastDisclosure !== undefined),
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
const INHERITED_CALLER_DESCRIPTION = 'inherits your model and thinking effort';

function mergeCallerModel(
  pool: SubagentModelPool,
  callerModel: string | undefined,
): Record<string, NormalizedSubagentModelEntry> {
  if (pool.followMain !== true || callerModel === undefined) return { ...pool.models };
  const entry = Object.hasOwn(pool.models, callerModel) ? pool.models[callerModel] : undefined;
  if (entry === undefined) {
    return { [callerModel]: { description: INHERITED_CALLER_DESCRIPTION }, ...pool.models };
  }
  if (entry.effort !== undefined) return { ...pool.models };
  const description =
    entry.description === ''
      ? INHERITED_CALLER_DESCRIPTION
      : `${entry.description} (inherits your thinking effort)`;
  return { ...pool.models, [callerModel]: { description } };
}

function currentDisclosure(
  pool: SubagentModelPool | undefined,
  callerModel: string | undefined,
): SubagentModelsDisclosure {
  if (pool === undefined) return NO_SUBAGENT_MODELS;
  const models = mergeCallerModel(pool, callerModel);
  if (Object.keys(models).length <= 1) return NO_SUBAGENT_MODELS;
  return {
    ...(callerModel !== undefined && Object.hasOwn(models, callerModel) ? { callerModel } : {}),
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
  if (left.callerModel !== right.callerModel || left.rule !== right.rule) return false;
  const leftKeys = Object.keys(left.models);
  const rightKeys = Object.keys(right.models);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key, index) => rightKeys[index] === key && sameEntry(left.models[key], right.models[key]))
  );
}

function formatModelLine(label: string, description: string): string {
  return description === '' ? `- ${label}` : `- ${label}: ${description}`;
}

function renderSubagentModelsReminder(
  disclosure: SubagentModelsDisclosure,
  hasPool: boolean,
  changed: boolean,
): string {
  if (!offersModels(disclosure)) {
    if (hasPool) {
      return 'The subagent model list was withdrawn: only one subagent model is configured now, and subagents bind it automatically. Omit the model parameter.';
    }
    return 'The subagent model list was withdrawn: no [secondary_model] pool is configured now. Omit the model parameter; subagents inherit your model.';
  }
  const { callerModel } = disclosure;
  const lines = ['Available subagent models (pass one via model for every new subagent):'];
  for (const [alias, entry] of Object.entries(disclosure.models)) {
    const callerMarker = alias === callerModel ? ' (your current model)' : '';
    const effortMarker = entry.effort !== undefined ? ` [effort: ${entry.effort}]` : '';
    lines.push(formatModelLine(`${alias}${callerMarker}${effortMarker}`, entry.description));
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
