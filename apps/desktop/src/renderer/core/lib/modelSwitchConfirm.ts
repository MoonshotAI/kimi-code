import type { ModelSwitchRule } from '@moonshot-ai/kimi-code-product/client-configs/common';

export {
  matchModelSwitchRule,
  MODEL_SWITCH_CONFIRM_CONFIG_NAME,
  parseModelSwitchConfirmConfig,
  type ModelSwitchConfirmConfig,
  type ModelSwitchLocalizedString,
  type ModelSwitchRule,
  type ModelSwitchSessionType,
} from '@moonshot-ai/kimi-code-product/client-configs/common';

export type ModelSwitchAction = 'compact' | 'continue' | 'cancel';

export function upstreamModelIdFromConfigModels(
  models: Record<string, unknown> | undefined,
  aliasId: string,
): string | undefined {
  const entry = models?.[aliasId];
  if (typeof entry !== 'object' || entry === null) return undefined;
  const model = (entry as Record<string, unknown>)['model'];
  return typeof model === 'string' ? model : undefined;
}

export function resolveModelSwitchHint(
  rule: ModelSwitchRule | undefined,
  locale: 'en' | 'zh',
): string | undefined {
  if (rule?.hint === undefined) return undefined;
  return (locale === 'zh' ? rule.hint.zh : undefined) ?? rule.hint.en;
}

export function resolveModelSwitchWarning(
  rule: ModelSwitchRule | undefined,
  locale: 'en' | 'zh',
): string | undefined {
  if (rule?.warning === undefined) return undefined;
  return (locale === 'zh' ? rule.warning.zh : undefined) ?? rule.warning.en;
}
