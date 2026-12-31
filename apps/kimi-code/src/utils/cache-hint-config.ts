import {
  ESTIMATED_CACHE_DURATION_CONFIG_NAME,
  cacheHintConfigSchema,
  type CacheHintConfig,
  type ClientConfigFetchOptions,
} from '@moonshot-ai/kimi-code-product/client-configs/node';

import { clientConfigs } from '#/utils/client-configs';

export type { CacheHintConfig };
export type CacheHintConfigFetchOptions = ClientConfigFetchOptions;

export async function getCacheHintConfig(
  options: CacheHintConfigFetchOptions = {},
): Promise<CacheHintConfig | undefined> {
  return clientConfigs.get(ESTIMATED_CACHE_DURATION_CONFIG_NAME, cacheHintConfigSchema, options);
}

export function refreshCacheHintConfigInBackground(
  options: CacheHintConfigFetchOptions = {},
): void {
  void getCacheHintConfig(options).catch(() => undefined);
}

export function peekCacheHintConfig(now?: number): CacheHintConfig | undefined {
  return clientConfigs.peek(ESTIMATED_CACHE_DURATION_CONFIG_NAME, cacheHintConfigSchema, now);
}

export function resetCacheHintConfigCache(): void {
  clientConfigs.reset(ESTIMATED_CACHE_DURATION_CONFIG_NAME);
}
