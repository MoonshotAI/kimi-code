export type TokenUsageSource = 'remote' | 'partial' | 'estimated';

export interface TokenUsage {
  inputOther: number;
  output: number;
  inputCacheRead?: number;
  inputCacheCreation: number;
  source?: TokenUsageSource;
  cacheReported?: boolean;
  raw?: Record<string, unknown>;
}

export function emptyUsage(source?: TokenUsageSource): TokenUsage {
  return {
    inputOther: 0,
    output: 0,
    inputCacheCreation: 0,
    ...(source === undefined ? {} : { source }),
  };
}

export function usageSourceOf(usage: TokenUsage): TokenUsageSource {
  return usage.source ?? 'remote';
}

export function isCacheReported(usage: TokenUsage): boolean {
  return usage.cacheReported ?? usage.inputCacheRead !== undefined;
}

export function inputTotal(usage: TokenUsage): number {
  return usage.inputOther + (usage.inputCacheRead ?? 0) + usage.inputCacheCreation;
}

export function grandTotal(usage: TokenUsage): number {
  return inputTotal(usage) + usage.output;
}

export function toPublicUsage(usage: TokenUsage): TokenUsage {
  return {
    inputOther: usage.inputOther,
    output: usage.output,
    ...(usage.inputCacheRead === undefined ? {} : { inputCacheRead: usage.inputCacheRead }),
    inputCacheCreation: usage.inputCacheCreation,
    ...(usage.source === undefined || usage.source === 'remote' ? {} : { source: usage.source }),
  };
}

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  const source = aggregateUsageSource(a.source, b.source);
  const inputCacheRead =
    a.inputCacheRead === undefined && b.inputCacheRead === undefined
      ? undefined
      : (a.inputCacheRead ?? 0) + (b.inputCacheRead ?? 0);
  const cacheReported =
    a.cacheReported === undefined && b.cacheReported === undefined
      ? undefined
      : isCacheReported(a) && isCacheReported(b);
  return {
    inputOther: a.inputOther + b.inputOther,
    output: a.output + b.output,
    ...(inputCacheRead === undefined ? {} : { inputCacheRead }),
    inputCacheCreation: a.inputCacheCreation + b.inputCacheCreation,
    ...(cacheReported === undefined ? {} : { cacheReported }),
    ...(source === 'remote' ? {} : { source }),
  };
}

export function mergeUsagePatch(
  base: TokenUsage | undefined,
  patch: Partial<TokenUsage>,
): TokenUsage {
  const inputCacheRead = patch.inputCacheRead ?? base?.inputCacheRead;
  const cacheReported =
    patch.cacheReported ??
    base?.cacheReported ??
    (patch.inputCacheRead !== undefined || base?.inputCacheRead !== undefined ? true : undefined);
  const raw = patch.raw ?? base?.raw;
  const source = patch.source ?? base?.source;
  return {
    inputOther: patch.inputOther ?? base?.inputOther ?? 0,
    output: patch.output ?? base?.output ?? 0,
    ...(inputCacheRead === undefined ? {} : { inputCacheRead }),
    inputCacheCreation: patch.inputCacheCreation ?? base?.inputCacheCreation ?? 0,
    ...(cacheReported === undefined ? {} : { cacheReported }),
    ...(source === undefined ? {} : { source }),
    ...(raw === undefined ? {} : { raw }),
  };
}

function aggregateUsageSource(
  a: TokenUsageSource | undefined,
  b: TokenUsageSource | undefined,
): TokenUsageSource {
  const left = a ?? 'remote';
  const right = b ?? 'remote';
  if (left === right) return left;
  if (left === 'remote' && right === 'remote') return 'remote';
  if (left === 'estimated' && right === 'estimated') return 'estimated';
  return 'partial';
}
