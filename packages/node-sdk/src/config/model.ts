import {
  BUDGET_THINKING_EFFORTS,
  matchKnownAnthropicModelProfile,
  matchUnknownClaudeProfile,
} from '@moonshot-ai/core/llm/builtin/protocol/anthropic/legalize';

import { resolveDefaultThinkingEffort } from '@moonshot-ai/agent-core-v2/provider-catalog/model/default-thinking-effort';
import type { ThinkingEffort } from '@moonshot-ai/core/llm/request';

import type { KimiConfig, ModelAlias, ProviderType } from './schema';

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

export function initialThinkingEffort(config: KimiConfig, alias: string): ThinkingEffort | undefined {
  const raw = config.models?.[alias];
  if (raw === undefined) return undefined;
  const model = effectiveModelAlias(raw, config.providers?.[raw.provider]?.type ?? raw.protocol);
  const capabilities = model.capabilities ?? [];
  const alwaysThinking = capabilities.includes('always_thinking');
  return resolveDefaultThinkingEffort(
    config.thinking,
    {
      provider: model.provider,
      name: model.model,
      capability: { thinking: alwaysThinking || capabilities.includes('thinking') },
      thinking: {
        supportEfforts: model.supportEfforts,
        defaultEffort: model.defaultEffort,
        alwaysThinking,
        adaptiveThinking: model.adaptiveThinking,
      },
    },
    alias === config.defaultModel,
  );
}

export function defaultThinkingConfigFor(
  effort: ThinkingEffort,
  model?: Pick<ModelAlias, 'supportEfforts' | 'defaultEffort'>,
): { enabled: boolean; effort?: string } {
  if (effort === 'off') return { enabled: false };
  if (effort === 'on') return { enabled: true };
  const efforts = model?.supportEfforts;
  if (efforts !== undefined && efforts.includes(effort)) {
    const declared = model?.defaultEffort;
    const ceiling =
      declared !== undefined && efforts.includes(declared)
        ? efforts.indexOf(declared)
        : efforts.length - 2;
    if (ceiling < 0) return { enabled: true };
    if (efforts.indexOf(effort) > ceiling) return { enabled: true, effort: efforts[ceiling]! };
  }
  return { enabled: true, effort };
}
