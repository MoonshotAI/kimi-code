import {
  matchModelSwitchRule,
  type EffortSwitchConfig,
  type EffortSwitchRule,
  type ModelSwitchSessionType,
} from '@moonshot-ai/kimi-code-product/client-configs/common';

export {
  EFFORT_SWITCH_CONFIG_NAME,
  parseEffortSwitchConfig,
  type EffortSwitchConfig,
  type EffortSwitchRule,
} from '@moonshot-ai/kimi-code-product/client-configs/common';

export type EffortSwitchAction = 'continue' | 'cancel';

export function matchEffortSwitchRule(
  config: EffortSwitchConfig | undefined,
  fromEffort: string,
  toEffort: string,
  sessionType: Exclude<ModelSwitchSessionType, 'all'>,
  modelId?: string,
): EffortSwitchRule | undefined {
  return matchModelSwitchRule(config?.confirm, fromEffort, toEffort, sessionType, modelId);
}

export function resolveEffortDescription(
  config: EffortSwitchConfig | undefined,
  effort: string,
  locale: 'en' | 'zh',
): string | undefined {
  if (config?.descriptions?.enable !== true) return undefined;
  const description = config.descriptions.items?.[effort];
  if (description === undefined) return undefined;
  return (locale === 'zh' ? description.zh : undefined) ?? description.en;
}
