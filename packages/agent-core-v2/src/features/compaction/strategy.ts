import {
  defaultCompactionRetention,
  type CompactionRetentionStrategy,
} from '#/agent/contextMemory/compactionRetention';
import type { ProfileModelContext } from '#/agent/profile/profile';

export const DEFAULT_COMPACTION_CONFIG = {
  triggerRatio: 0.85,
  blockRatio: 0.85,
  reservedContextSize: 50_000,
  maxOverflowCompactionAttempts: 3,
} as const;

type CompactionContext = {
  readonly model: Pick<ProfileModelContext['model'], 'maxInputSize' | 'maxContextSize'>;
  readonly compactionTriggerRatio?: number;
  readonly reservedContextSize?: number;
};

function thresholds(context: CompactionContext) {
  const window = context.model.maxInputSize ?? context.model.maxContextSize ?? 0;
  const reserve = context.reservedContextSize ?? DEFAULT_COMPACTION_CONFIG.reservedContextSize;
  const triggerRatio = context.compactionTriggerRatio ?? DEFAULT_COMPACTION_CONFIG.triggerRatio;
  const blockRatio = Math.max(triggerRatio, DEFAULT_COMPACTION_CONFIG.blockRatio);
  const threshold = (ratio: number): number => {
    if (!Number.isFinite(window) || window <= 0) return Infinity;
    return reserve > 0 && reserve < window ? Math.min(window * ratio, window - reserve) : window * ratio;
  };
  return {
    trigger: threshold(triggerRatio),
    block: threshold(blockRatio),
    checkAfterStep: triggerRatio !== blockRatio,
  };
}

export class RuntimeCompactionStrategy {
  constructor(
    private readonly context: () => CompactionContext,
    readonly retentionStrategy: CompactionRetentionStrategy = defaultCompactionRetention,
  ) {}

  shouldCompact(usedSize: number): boolean {
    return usedSize >= thresholds(this.context()).trigger;
  }

  shouldBlock(usedSize: number): boolean {
    return usedSize >= thresholds(this.context()).block;
  }

  postCompactionMessageBudget(baseOverheadTokens: number): number {
    const { trigger } = thresholds(this.context());
    return Math.max(0, Math.floor(trigger - Math.max(0, baseOverheadTokens)));
  }

  get checkAfterStep(): boolean {
    return thresholds(this.context()).checkAfterStep;
  }
}
