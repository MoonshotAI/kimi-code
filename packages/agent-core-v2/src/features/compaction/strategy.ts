import { estimateMessageTokens } from '@moonshot-ai/core/llm/context-usage';
import type { Message } from '@moonshot-ai/core/llm/message';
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
  postCompactionMessageBudget(baseOverheadTokens: number, bound?: 'target' | 'limit'): number;
  readonly retentionStrategy: CompactionRetentionStrategy;
  readonly checkAfterStep: boolean;
  readonly maxCompactionPerTurn: number;
  readonly maxOverflowCompactionAttempts: number;
}

export class RuntimeCompactionStrategy implements CompactionStrategy {
  constructor(
    private readonly context: () => ProfileModelContext,
    private readonly estimateMessage: (message: Message) => number = estimateMessageTokens,
    readonly retentionStrategy: CompactionRetentionStrategy = defaultCompactionRetention,
  ) { }

  shouldCompact(usedSize: number): boolean {
    return this.delegate().shouldCompact(usedSize);
  }

  shouldBlock(usedSize: number): boolean {
    return this.delegate().shouldBlock(usedSize);
  }

  postCompactionMessageBudget(baseOverheadTokens: number, bound?: 'target' | 'limit'): number {
    return this.delegate().postCompactionMessageBudget(baseOverheadTokens, bound);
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
      this.estimateMessage,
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
    protected readonly estimateMessage: (message: Message) => number = estimateMessageTokens,
    readonly retentionStrategy: CompactionRetentionStrategy = defaultCompactionRetention,
  ) { }

  protected get maxSize(): number {
    return this.maxSizeProvider();
  }

  shouldCompact(usedSize: number): boolean {
    if (this.maxSize <= 0) return false;
    return (
      usedSize >= this.ratioThreshold() ||
      this.shouldUseReservedContext(usedSize)
    );
  }

  shouldBlock(usedSize: number): boolean {
    if (this.maxSize <= 0) return false;
    return (
      usedSize >= this.maxSize * this.config.blockRatio ||
      this.shouldUseReservedContext(usedSize)
    );
  }

  postCompactionMessageBudget(baseOverheadTokens: number, bound: 'target' | 'limit' = 'target'): number {
    if (!Number.isFinite(this.maxSize) || this.maxSize <= 0) return Number.POSITIVE_INFINITY;
    const reservedSize = this.config.reservedContextSize;
    const softTarget = reservedSize > 0 && reservedSize < this.maxSize
      ? Math.min(this.ratioThreshold(), this.maxSize - reservedSize)
      : this.ratioThreshold();
    const overhead = Math.max(0, baseOverheadTokens);
    const outputReserve = Math.min(2_048, Math.floor(this.maxSize * 0.05));
    const hardBudget = Math.max(0, this.maxSize - outputReserve - overhead);
    if (bound === 'limit') return Math.floor(hardBudget);
    const softBudget = Math.max(0, softTarget - overhead);
    const viableFloor = Math.min(hardBudget, 4_096);
    return Math.floor(Math.max(softBudget, viableFloor));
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

  private ratioThreshold(): number {
    return this.maxSize * this.config.triggerRatio;
  }

  private shouldUseReservedContext(usedSize: number): boolean {
    const reservedSize = this.config.reservedContextSize;
    return reservedSize > 0 && reservedSize < this.maxSize && usedSize + reservedSize >= this.maxSize;
  }
}
