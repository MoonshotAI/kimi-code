import {
  DEFAULT_MODEL_SWITCH_CONFIRM_CONFIG,
  MODEL_SWITCH_CONFIRM_CONFIG_NAME,
  type ClientConfigFetchOptions,
  type ModelSwitchConfirmConfig,
  type ModelSwitchLocalizedString,
  type ModelSwitchRule,
  type ModelSwitchSessionType,
} from '@moonshot-ai/kimi-code-product/client-configs/node';

import {
  needsClientConfigRefresh,
  peekSwitchConfirmConfig,
  refreshClientConfigs,
  resetClientConfigCache,
} from '#/utils/switch-confirm-configs';

export {
  DEFAULT_MODEL_SWITCH_CONFIRM_CONFIG,
  MODEL_SWITCH_CONFIRM_CONFIG_NAME,
  type ModelSwitchConfirmConfig,
  type ModelSwitchLocalizedString,
  type ModelSwitchRule,
  type ModelSwitchSessionType,
};

export type ModelSwitchAction = 'compact' | 'continue' | 'cancel';

export async function refreshModelSwitchConfirmConfig(
  options: ClientConfigFetchOptions = {},
): Promise<ModelSwitchConfirmConfig | undefined> {
  const values = await refreshClientConfigs([MODEL_SWITCH_CONFIRM_CONFIG_NAME], options);
  return values[MODEL_SWITCH_CONFIRM_CONFIG_NAME];
}

export function needsModelSwitchConfirmConfigRefresh(): boolean {
  return needsClientConfigRefresh(MODEL_SWITCH_CONFIRM_CONFIG_NAME);
}

export function peekModelSwitchConfirmConfig(): ModelSwitchConfirmConfig | undefined {
  return peekSwitchConfirmConfig(MODEL_SWITCH_CONFIRM_CONFIG_NAME);
}

export function resetModelSwitchConfirmConfigCache(): void {
  resetClientConfigCache(MODEL_SWITCH_CONFIRM_CONFIG_NAME);
}

export function matchModelSwitchRule(
  config: ModelSwitchConfirmConfig | undefined,
  fromModelId: string,
  toModelId: string,
  sessionType: 'old' | 'new',
  modelId?: string,
): ModelSwitchRule | undefined {
  if (config === undefined || !config.enable) return undefined;
  const hit = (ids: string | string[], id: string): boolean =>
    ids === '*' || (typeof ids === 'string' ? ids === id : ids.includes(id));
  return config.rules.find(
    (rule) =>
      (rule.session_type === 'all' || rule.session_type === sessionType) &&
      (rule.model_id === undefined || (modelId !== undefined && hit(rule.model_id, modelId))) &&
      hit(rule.from, fromModelId) &&
      hit(rule.to, toModelId),
  );
}

export function resolveModelSwitchHint(rule: ModelSwitchRule | undefined): string | undefined {
  return rule?.hint?.en;
}

export function resolveModelSwitchWarning(rule: ModelSwitchRule | undefined): string | undefined {
  return rule?.warning?.en;
}
