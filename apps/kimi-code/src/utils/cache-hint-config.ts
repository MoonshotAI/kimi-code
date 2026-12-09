import {
  cacheHintConfigSchema,
  type CacheHintConfig,
} from '@moonshot-ai/kimi-code-product/cache-hint';
import type { ClientConfigFetchOptions } from '@moonshot-ai/kimi-code-product/client-configs/node';

import { clientConfigs } from '#/utils/client-configs';

const CONFIG_NAME = 'estimated_cache_duration';

export type { CacheHintConfig } from '@moonshot-ai/kimi-code-product/cache-hint';
export type CacheHintConfigFetchOptions = ClientConfigFetchOptions;

export async function getCacheHintConfig(
  options: CacheHintConfigFetchOptions = {},
): Promise<CacheHintConfig | undefined> {
  return clientConfigs.get(CONFIG_NAME, cacheHintConfigSchema, options);
}

export function refreshCacheHintConfigInBackground(
  options: CacheHintConfigFetchOptions = {},
): void {
  void getCacheHintConfig(options).catch(() => undefined);
}

export function peekCacheHintConfig(now?: number): CacheHintConfig | undefined {
  return clientConfigs.peek(CONFIG_NAME, cacheHintConfigSchema, now);
}

export function resetCacheHintConfigCache(): void {
  clientConfigs.reset(CONFIG_NAME);
}
