import {
  MODEL_SWITCH_CONFIRM_CONFIG_NAME,
  type ClientConfigFetchOptions,
  type ModelSwitchConfirmConfig,
  type ModelSwitchLocalizedString,
  type ModelSwitchRule,
} from '@moonshot-ai/kimi-code-product/client-configs/node';

import { t, type LocalizedText } from '#/tui/i18n';
import {
  needsClientConfigRefresh,
  peekSwitchConfirmConfig,
  refreshClientConfigs,
  resetClientConfigCache,
} from '#/utils/switch-confirm-configs';

export {
  DEFAULT_MODEL_SWITCH_CONFIRM_CONFIG,
  matchModelSwitchRule,
  MODEL_SWITCH_CONFIRM_CONFIG_NAME,
  type ModelSwitchConfirmConfig,
  type ModelSwitchLocalizedString,
  type ModelSwitchRule,
  type ModelSwitchSessionType,
} from '@moonshot-ai/kimi-code-product/client-configs/node';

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

export function localizedConfigText(
  text: ModelSwitchLocalizedString | undefined,
): string | undefined {
  const { en, zh = en } = text ?? {};
  return t({ en, zh } as LocalizedText);
}

export function resolveModelSwitchHint(rule: ModelSwitchRule | undefined): string | undefined {
  return localizedConfigText(rule?.hint);
}

export function resolveModelSwitchWarning(rule: ModelSwitchRule | undefined): string | undefined {
  return localizedConfigText(rule?.warning);
}
