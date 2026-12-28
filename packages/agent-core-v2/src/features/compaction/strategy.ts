import type { ProfileModelContext } from '#/agent/profile/profile';

export interface CompactionConfig {
  readonly triggerRatio: number;
  readonly blockRatio: number;
  readonly reservedContextSize: number;
  readonly maxCompactionPerTurn: number;
  readonly maxOverflowCompactionAttempts: number;
}

export const DEFAULT_COMPACTION_CONFIG: CompactionConfig = {
  triggerRatio: 0.85,
  blockRatio: 0.85,
  reservedContextSize: 50_000,
  maxCompactionPerTurn: Infinity,
  maxOverflowCompactionAttempts: 3,
};

export function resolveModelCompactionConfig(model: ProfileModelContext): CompactionConfig {
  const triggerRatio = model.compactionTriggerRatio ?? DEFAULT_COMPACTION_CONFIG.triggerRatio;
  return {
    ...DEFAULT_COMPACTION_CONFIG,
    triggerRatio,
    blockRatio: Math.max(triggerRatio, DEFAULT_COMPACTION_CONFIG.blockRatio),
    reservedContextSize:
      model.reservedContextSize ?? DEFAULT_COMPACTION_CONFIG.reservedContextSize,
  };
}

export class CompactionStrategy {
  static fromModelContext(
    context: () => ProfileModelContext,
    maxSize?: () => number,
  ): CompactionStrategy {
    return new CompactionStrategy(
      maxSize ?? (() => {
        const { model } = context();
        return model.maxInputSize ?? model.maxContextSize ?? 0;
      }),
      () => resolveModelCompactionConfig(context()),
    );
  }

  constructor(
    private readonly maxSizeProvider: () => number,
    private readonly configProvider:
      | CompactionConfig
      | (() => CompactionConfig) = DEFAULT_COMPACTION_CONFIG,
  ) {}

  private get maxSize(): number {
    return this.maxSizeProvider();
  }

  private get config(): CompactionConfig {
    return typeof this.configProvider === 'function' ? this.configProvider() : this.configProvider;
  }

  shouldCompact(usedSize: number): boolean {
    const maxSize = this.maxSize;
    if (maxSize <= 0) return false;
    const config = this.config;
    return (
      usedSize >= maxSize * config.triggerRatio ||
      exceedsReservedContext(usedSize, maxSize, config.reservedContextSize)
    );
  }

  shouldBlock(usedSize: number): boolean {
    const maxSize = this.maxSize;
    if (maxSize <= 0) return false;
    const config = this.config;
    return (
      usedSize >= maxSize * config.blockRatio ||
      exceedsReservedContext(usedSize, maxSize, config.reservedContextSize)
    );
  }

  postCompactionMessageBudget(baseOverheadTokens: number): number {
    const maxSize = this.maxSize;
    if (!Number.isFinite(maxSize) || maxSize <= 0) return Number.POSITIVE_INFINITY;
    const config = this.config;
    const ratioTarget = maxSize * config.triggerRatio;
    const reservedSize = config.reservedContextSize;
    const softTarget =
      reservedSize > 0 && reservedSize < maxSize
        ? Math.min(ratioTarget, maxSize - reservedSize)
        : ratioTarget;
    const overhead = Math.max(0, baseOverheadTokens);
    const outputReserve = Math.min(2_048, Math.floor(maxSize * 0.05));
    const hardBudget = Math.max(0, maxSize - outputReserve - overhead);
    const softBudget = Math.max(0, softTarget - overhead);
    return Math.floor(Math.max(softBudget, Math.min(hardBudget, 4_096)));
  }

  get checkAfterStep(): boolean {
    const config = this.config;
    return config.triggerRatio !== config.blockRatio;
  }

  get maxCompactionPerTurn(): number {
    return this.config.maxCompactionPerTurn;
  }

  get maxOverflowCompactionAttempts(): number {
    return this.config.maxOverflowCompactionAttempts;
  }
}

function exceedsReservedContext(usedSize: number, maxSize: number, reservedSize: number): boolean {
  return reservedSize > 0 && reservedSize < maxSize && usedSize + reservedSize >= maxSize;
}
