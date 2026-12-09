import * as z from 'zod';

export const cacheHintModelRuleSchema = z.object({
  min_tokens_to_hint: z.number(),
  cache_duration: z.number(),
});

export const cacheHintConfigSchema = z.object({
  version: z.literal(1),
  config: z.record(z.string(), cacheHintModelRuleSchema),
});

export type CacheHintConfig = z.infer<typeof cacheHintConfigSchema>;

export interface CacheHintInput {
  readonly now: number;
  readonly lastActiveAt?: number;
  readonly totalTokens?: number;
  readonly modelId?: string;
  readonly config?: CacheHintConfig | null;
  readonly dismissed: boolean;
}

export type CacheHintSkipReason =
  | 'dismissed'
  | 'missing_config'
  | 'missing_model'
  | 'missing_activity'
  | 'missing_tokens'
  | 'rule_missing'
  | 'clock_skew'
  | 'within_duration'
  | 'below_threshold';

export type CacheHintDecision =
  | { readonly kind: 'skip'; readonly reason: CacheHintSkipReason }
  | { readonly kind: 'hint'; readonly idleSeconds: number; readonly totalTokens: number };

export function evaluateCacheHint(input: CacheHintInput): CacheHintDecision {
  if (input.dismissed) return { kind: 'skip', reason: 'dismissed' };
  const { config, modelId, lastActiveAt, totalTokens } = input;
  if (config === null || config === undefined) return { kind: 'skip', reason: 'missing_config' };
  if (modelId === undefined) return { kind: 'skip', reason: 'missing_model' };
  if (lastActiveAt === undefined) return { kind: 'skip', reason: 'missing_activity' };
  if (totalTokens === undefined) return { kind: 'skip', reason: 'missing_tokens' };
  const rule = config.config[modelId];
  if (rule === undefined) return { kind: 'skip', reason: 'rule_missing' };
  const idleMs = input.now - lastActiveAt;
  if (idleMs < 0) return { kind: 'skip', reason: 'clock_skew' };
  if (idleMs <= rule.cache_duration * 1000) return { kind: 'skip', reason: 'within_duration' };
  if (totalTokens < rule.min_tokens_to_hint) return { kind: 'skip', reason: 'below_threshold' };
  return { kind: 'hint', idleSeconds: Math.floor(idleMs / 1000), totalTokens };
}

export function formatIdleDuration(idleSeconds: number): string {
  const minutes = Math.max(1, Math.floor(idleSeconds / 60));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const restMinutes = minutes % 60;
    return restMinutes === 0 ? `${hours}h` : `${hours}h ${restMinutes}m`;
  }
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours === 0 ? `${days}d` : `${days}d ${restHours}h`;
}
