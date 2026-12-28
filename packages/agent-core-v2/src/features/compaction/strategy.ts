import {
  defaultCompactionRetention,
  type CompactionRetentionStrategy,
} from '#/agent/contextMemory/compactionRetention';
import type { ProfileModelContext } from '#/agent/profile/profile';

export interface CompactionConfig {
  readonly triggerRatio: number;
  readonly blockRatio: number;
  readonly reservedContextSize: number;
  readonly maxOverflowCompactionAttempts: number;
}

export const DEFAULT_COMPACTION_CONFIG: CompactionConfig = {
  triggerRatio: 0.85,
  blockRatio: 0.85,
  reservedContextSize: 50_000,
  maxOverflowCompactionAttempts: 3,
};

export function resolveModelCompactionConfig(model: ProfileModelContext): CompactionConfig {
  const triggerRatio = model.compactionTriggerRatio ?? DEFAULT_COMPACTION_CONFIG.triggerRatio;
  const blockRatio = Math.max(triggerRatio, DEFAULT_COMPACTION_CONFIG.blockRatio);
  return {
    ...DEFAULT_COMPACTION_CONFIG,
    triggerRatio,
    blockRatio,
    reservedContextSize:
      model.reservedContextSize ?? DEFAULT_COMPACTION_CONFIG.reservedContextSize,
  };
}

export class CompactionStrategy {
  static fromModelContext(
    context: () => ProfileModelContext,
    retentionStrategy: CompactionRetentionStrategy = defaultCompactionRetention,
  ): CompactionStrategy {
    return new CompactionStrategy(
      () => {
        const { model } = context();
        return model.maxInputSize ?? model.maxContextSize ?? 0;
      },
      () => resolveModelCompactionConfig(context()),
      retentionStrategy,
    );
  }

  constructor(
    private readonly maxSizeProvider: () => number,
    private readonly configProvider:
      | CompactionConfig
      | (() => CompactionConfig) = DEFAULT_COMPACTION_CONFIG,
    readonly retentionStrategy: CompactionRetentionStrategy = defaultCompactionRetention,
  ) {}

  private get maxSize(): number {
    return this.maxSizeProvider();
  }

  private get config(): CompactionConfig {
    return typeof this.configProvider === 'function' ? this.configProvider() : this.configProvider;
  }

  thresholdTokens(): number {
    const maxSize = this.maxSize;
    if (!Number.isFinite(maxSize) || maxSize <= 0) return Number.POSITIVE_INFINITY;
    return thresholdAtRatio(maxSize, this.config.triggerRatio, this.config.reservedContextSize);
  }

  blockThresholdTokens(): number {
    const maxSize = this.maxSize;
    if (!Number.isFinite(maxSize) || maxSize <= 0) return Number.POSITIVE_INFINITY;
    return thresholdAtRatio(maxSize, this.config.blockRatio, this.config.reservedContextSize);
  }

  shouldCompact(usedSize: number): boolean {
    const maxSize = this.maxSize;
    if (maxSize <= 0) return false;
    const config = this.config;
    return (
      usedSize >= maxSize * config.triggerRatio ||
      shouldUseReservedContext(usedSize, maxSize, config.reservedContextSize)
    );
  }

  shouldBlock(usedSize: number): boolean {
    const maxSize = this.maxSize;
    if (maxSize <= 0) return false;
    const config = this.config;
    return (
      usedSize >= maxSize * config.blockRatio ||
      shouldUseReservedContext(usedSize, maxSize, config.reservedContextSize)
    );
  }

  postCompactionMessageBudget(baseOverheadTokens: number): number {
    const maxSize = this.maxSize;
    if (!Number.isFinite(maxSize) || maxSize <= 0) return Number.POSITIVE_INFINITY;
    const config = this.config;
    const ratioThreshold = maxSize * config.triggerRatio;
    const reservedSize = config.reservedContextSize;
    const softTarget =
      reservedSize > 0 && reservedSize < maxSize
        ? Math.min(ratioThreshold, maxSize - reservedSize)
        : ratioThreshold;
    const overhead = Math.max(0, baseOverheadTokens);
    const outputReserve = Math.min(2_048, Math.floor(maxSize * 0.05));
    const hardBudget = Math.max(0, maxSize - outputReserve - overhead);
    const softBudget = Math.max(0, softTarget - overhead);
    const viableFloor = Math.min(hardBudget, 4_096);
    return Math.floor(Math.max(softBudget, viableFloor));
  }

  get checkAfterStep(): boolean {
    const config = this.config;
    return config.triggerRatio !== config.blockRatio;
  }

  get maxOverflowCompactionAttempts(): number {
    return this.config.maxOverflowCompactionAttempts;
  }
}

function shouldUseReservedContext(
  usedSize: number,
  maxSize: number,
  reservedSize: number,
): boolean {
  return reservedSize > 0 && reservedSize < maxSize && usedSize + reservedSize >= maxSize;
}

function thresholdAtRatio(maxSize: number, ratio: number, reservedSize: number): number {
  const byRatio = Math.ceil(maxSize * ratio);
  return reservedSize > 0 && reservedSize < maxSize
    ? Math.min(byRatio, maxSize - reservedSize)
    : byRatio;
}
