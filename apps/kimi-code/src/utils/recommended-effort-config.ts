import {
  recommendedEffortConfigSchema,
  RECOMMENDED_EFFORT_CONFIG_NAME,
  type ClientConfigFetchOptions,
  type RecommendedEffortConfig,
  type RecommendedEffortEntry,
} from '@moonshot-ai/kimi-code-product/client-configs/node';

import { clientConfigs } from '#/utils/client-configs';

export type { RecommendedEffortConfig, RecommendedEffortEntry };

export async function getRecommendedEffortConfig(
  options: ClientConfigFetchOptions = {},
): Promise<RecommendedEffortConfig | undefined> {
  return clientConfigs.get(RECOMMENDED_EFFORT_CONFIG_NAME, recommendedEffortConfigSchema, options);
}

export function resetRecommendedEffortConfigCache(): void {
  clientConfigs.reset(RECOMMENDED_EFFORT_CONFIG_NAME);
}
