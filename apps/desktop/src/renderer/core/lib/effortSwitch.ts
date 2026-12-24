import type { EffortSwitchConfig } from '@moonshot-ai/kimi-code-product/client-configs/common';

export {
  EFFORT_SWITCH_CONFIG_NAME,
  matchEffortSwitchRule,
  parseEffortSwitchConfig,
  type EffortSwitchConfig,
  type EffortSwitchRule,
} from '@moonshot-ai/kimi-code-product/client-configs/common';

export type EffortSwitchAction = 'continue' | 'cancel';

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
