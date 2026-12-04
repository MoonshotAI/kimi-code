import {
  BUDGET_THINKING_EFFORTS,
  matchKnownAnthropicModelProfile,
  matchUnknownClaudeProfile,
} from '@moonshot-ai/core/llm/builtin/protocol/anthropic/legalize';

import {
  defaultThinkingConfigFor,
  resolveDefaultThinkingEffort,
} from '@moonshot-ai/agent-core-v2/provider-catalog/model/default-thinking-effort';
import type { LlmModelSpec, ThinkingEffort } from '@moonshot-ai/core/llm/request';
import { defaultThinkingEffortForModel } from '@moonshot-ai/core/llm/thinking';

import type { KimiConfig, KimiConfigPatch, ModelAlias, ProviderType } from './schema';

export function effectiveModelAlias(
  alias: ModelAlias,
  providerType?: ProviderType,
): ModelAlias {
  const { overrides, ...base } = alias;
  const effective: ModelAlias = overrides === undefined ? alias : { ...base, ...overrides };

  if (
    overrides?.supportEfforts !== undefined &&
    overrides.defaultEffort === undefined &&
    effective.defaultEffort !== undefined &&
    !overrides.supportEfforts.includes(effective.defaultEffort)
  ) {
    delete effective.defaultEffort;
  }

  const clamped =
    effective.maxInputSize !== undefined && effective.maxInputSize > effective.maxContextSize
      ? { ...effective, maxInputSize: effective.maxContextSize }
      : effective;

  return withAnthropicProfile(clamped, providerType);
}

function withAnthropicProfile(model: ModelAlias, providerType?: ProviderType): ModelAlias {
  const modelName: string | undefined = model.model;
  if (modelName === undefined) return model;
  const protocol = model.protocol ?? providerType;
  const profile =
    providerType !== undefined && providerType !== 'kimi' && protocol === 'anthropic'
      ? (matchKnownAnthropicModelProfile(modelName) ?? matchUnknownClaudeProfile(modelName))
      : matchKnownAnthropicModelProfile(modelName);
  if (profile === undefined) return model;

  const capability = profile.canDisableThinking ? 'thinking' : 'always_thinking';
  const capabilities = model.capabilities ?? [];
  const hasCapability = capabilities.some(
    (candidate) => candidate.trim().toLowerCase() === capability,
  );
  const supportEfforts =
    model.supportEfforts ??
    (model.adaptiveThinking === false ? [...BUDGET_THINKING_EFFORTS] : [...profile.efforts]);

  return {
    ...model,
    capabilities: hasCapability ? capabilities : [...capabilities, capability],
    supportEfforts,
    defaultEffort:
      model.defaultEffort ?? (supportEfforts.includes('high') ? 'high' : undefined),
  };
}

export function effectiveModelAliases(
  models: Record<string, ModelAlias>,
): Record<string, ModelAlias> {
  return Object.fromEntries(
    Object.entries(models).map(([alias, model]) => [alias, effectiveModelAlias(model)]),
  );
}

function modelSpecFor(config: KimiConfig, alias: string): LlmModelSpec | undefined {
  const raw = config.models?.[alias];
  if (raw === undefined) return undefined;
  return modelSpecOf(effectiveModelAlias(raw, config.providers?.[raw.provider]?.type ?? raw.protocol));
}

function modelSpecOf(model: ModelAlias): LlmModelSpec {
  const capabilities = model.capabilities ?? [];
  const alwaysThinking = capabilities.includes('always_thinking');
  return {
    provider: model.provider,
    name: model.model,
    capability: { thinking: alwaysThinking || capabilities.includes('thinking') },
    thinking: {
      supportEfforts: model.supportEfforts,
      defaultEffort: model.defaultEffort,
      alwaysThinking,
      adaptiveThinking: model.adaptiveThinking,
    },
  };
}

export function modelDefaultThinkingEffort(model: ModelAlias): ThinkingEffort {
  return defaultThinkingEffortForModel(modelSpecOf(model));
}

export function initialThinkingEffort(config: KimiConfig, alias: string): ThinkingEffort | undefined {
  const model = modelSpecFor(config, alias);
  if (model === undefined) return undefined;
  return resolveDefaultThinkingEffort(config.thinking, model, alias === config.defaultModel);
}

export interface DefaultModelConfigStore {
  getConfig(options: { reload: true }): Promise<KimiConfig>;
  setConfig(patch: KimiConfigPatch): Promise<KimiConfig>;
}

export interface SavedDefaultModel {
  readonly saved: boolean;
  readonly thinking: { readonly enabled: boolean; readonly effort?: string };
}

export async function saveDefaultModel(
  store: DefaultModelConfigStore,
  alias: string,
  effort: ThinkingEffort,
  options: { readonly keepEffort?: boolean } = {},
): Promise<SavedDefaultModel> {
  const config = await store.getConfig({ reload: true });
  const thinking = defaultThinkingConfigFor(effort, modelSpecFor(config, alias));
  const keepEffort = options.keepEffort === true && config.defaultModel === alias;
  const patch = keepEffort ? { enabled: thinking.enabled } : thinking;
  if (
    config.defaultModel === alias &&
    config.thinking?.enabled === patch.enabled &&
    (keepEffort || config.thinking?.effort === patch.effort)
  ) {
    return { saved: false, thinking };
  }
  await store.setConfig({ defaultModel: alias, thinking: patch });
  return { saved: true, thinking };
}
