import type { ConversationRequestDebug, ConversationUsage } from '../conversation/types';

const MIN_STREAM_MS_FOR_TPS = 50;
const MIN_DECODE_SAMPLE_MS = 1000;
const MIN_BURST_TTFT_MS = 1000;
const MIN_BURST_TTFT_TO_STREAM_RATIO = 4;

function isPostTtftBurst(firstTokenMs: number | undefined, streamMs: number): boolean {
  if (firstTokenMs === undefined) return false;
  return (
    streamMs < MIN_DECODE_SAMPLE_MS &&
    firstTokenMs >= MIN_BURST_TTFT_MS &&
    firstTokenMs >= streamMs * MIN_BURST_TTFT_TO_STREAM_RATIO
  );
}

export function requestInputTotal(usage: ConversationUsage): number {
  return usage.input_other + usage.input_cache_read + usage.input_cache_creation;
}

export function requestCacheHitRate(usage: ConversationUsage): number | undefined {
  const total = requestInputTotal(usage);
  return total <= 0 ? undefined : Math.round((usage.input_cache_read / total) * 100);
}

export function requestTps(debug: ConversationRequestDebug): number | undefined {
  const streamMs = debug.timing?.stream_ms;
  const output = debug.usage?.output;
  if (streamMs === undefined || streamMs < MIN_STREAM_MS_FOR_TPS || output === undefined || output <= 0) return undefined;
  if (isPostTtftBurst(debug.timing?.first_token_ms, streamMs)) return undefined;
  return output / (streamMs / 1000);
}

export function formatStepMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}
