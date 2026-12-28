import {
  defaultCompactionRetention,
  type CompactionRetentionStrategy,
} from '#/agent/contextMemory/compactionRetention';
import type { ProfileModelContext } from '#/agent/profile/profile';

export interface CompactionConfig {
  triggerRatio: number;
  blockRatio: number;
  reservedContextSize: number;
  maxCompactionPerTurn: number;
  maxOverflowCompactionAttempts: number;
}

export const DEFAULT_COMPACTION_CONFIG: CompactionConfig = {
  triggerRatio: 0.85,
  blockRatio: 0.85,
  reservedContextSize: 50_000,
  maxCompactionPerTurn: Infinity,
  maxOverflowCompactionAttempts: 3,
};

export interface CompactionStrategy {
  shouldCompact(usedSize: number): boolean;
  shouldBlock(usedSize: number): boolean;
  postCompactionMessageBudget(baseOverheadTokens: number): number;
  readonly retentionStrategy: CompactionRetentionStrategy;
  readonly checkAfterStep: boolean;
  readonly maxCompactionPerTurn: number;
  readonly maxOverflowCompactionAttempts: number;
}

export class RuntimeCompactionStrategy implements CompactionStrategy {
  constructor(
    private readonly context: () => ProfileModelContext,
    readonly retentionStrategy: CompactionRetentionStrategy = defaultCompactionRetention,
  ) { }

  shouldCompact(usedSize: number): boolean {
    return this.delegate().shouldCompact(usedSize);
  }

  shouldBlock(usedSize: number): boolean {
    return this.delegate().shouldBlock(usedSize);
  }

  postCompactionMessageBudget(baseOverheadTokens: number): number {
    return this.delegate().postCompactionMessageBudget(baseOverheadTokens);
  }

  get checkAfterStep(): boolean {
    return this.config().triggerRatio !== this.config().blockRatio;
  }

  get maxCompactionPerTurn(): number {
    return DEFAULT_COMPACTION_CONFIG.maxCompactionPerTurn;
  }

  get maxOverflowCompactionAttempts(): number {
    return DEFAULT_COMPACTION_CONFIG.maxOverflowCompactionAttempts;
  }

  private delegate(): DefaultCompactionStrategy {
    const model = this.context();
    return new DefaultCompactionStrategy(
      () => model.model.maxInputSize ?? model.model.maxContextSize ?? 0,
      this.config(model),
    );
  }

  private config(model: ProfileModelContext = this.context()): CompactionConfig {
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
}

export class DefaultCompactionStrategy implements CompactionStrategy {
  constructor(
    protected readonly maxSizeProvider: () => number,
    protected readonly config: CompactionConfig = DEFAULT_COMPACTION_CONFIG,
    readonly retentionStrategy: CompactionRetentionStrategy = defaultCompactionRetention,
  ) { }

  private threshold(ratio: number): number {
    const window = this.maxSizeProvider();
    if (!Number.isFinite(window) || window <= 0) return Number.POSITIVE_INFINITY;
    const reserve = this.config.reservedContextSize;
    return reserve > 0 && reserve < window
      ? Math.min(window * ratio, window - reserve)
      : window * ratio;
  }

  shouldCompact(usedSize: number): boolean {
    return usedSize >= this.threshold(this.config.triggerRatio);
  }

  shouldBlock(usedSize: number): boolean {
    return usedSize >= this.threshold(this.config.blockRatio);
  }

  postCompactionMessageBudget(baseOverheadTokens: number): number {
    const target = this.threshold(this.config.triggerRatio);
    return Math.max(0, Math.floor(target - Math.max(0, baseOverheadTokens)));
  }

  get checkAfterStep(): boolean {
    return this.config.triggerRatio !== this.config.blockRatio;
  }

  get maxCompactionPerTurn(): number {
    return this.config.maxCompactionPerTurn;
  }

  get maxOverflowCompactionAttempts(): number {
    return this.config.maxOverflowCompactionAttempts;
  }
}
