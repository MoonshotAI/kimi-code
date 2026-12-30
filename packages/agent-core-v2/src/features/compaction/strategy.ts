import {
  defaultCompactionRetention,
  type CompactionRetentionStrategy,
} from '#/agent/contextMemory/compactionRetention';
import type { ProfileModelContext } from '#/agent/profile/profile';

export const DEFAULT_COMPACTION_CONFIG = {
  triggerRatio: 0.85,
  maxOverflowCompactionAttempts: 3,
} as const;

type CompactionContext = {
  readonly model: Pick<ProfileModelContext['model'], 'maxInputSize' | 'maxContextSize'>;
  readonly compactionTriggerRatio?: number;
  readonly reservedContextSize?: number;
};

function compactionThreshold(context: CompactionContext, target: 'trigger' | 'window'): number {
  const window = context.model.maxInputSize ?? context.model.maxContextSize ?? 0;
  if (!Number.isFinite(window) || window <= 0) return Infinity;
  const reserve = context.reservedContextSize ?? 0;
  const ratio = context.compactionTriggerRatio ?? DEFAULT_COMPACTION_CONFIG.triggerRatio;
  const limit = target === 'window' ? window : window * ratio;
  return reserve > 0 && reserve < window ? Math.min(limit, window - reserve) : limit;
}

export class RuntimeCompactionStrategy {
  constructor(
    private readonly context: () => CompactionContext,
    readonly retentionStrategy: CompactionRetentionStrategy = defaultCompactionRetention,
  ) {}

  shouldCompact(usedSize: number): boolean {
    return usedSize >= compactionThreshold(this.context(), 'trigger');
  }

  postCompactionMessageBudget(baseOverheadTokens: number, target: 'trigger' | 'window' = 'trigger'): number {
    const limit = compactionThreshold(this.context(), target);
    return Math.max(0, Math.floor(limit - Math.max(0, baseOverheadTokens)));
  }

  get checkAfterStep(): boolean {
    const ratio = this.context().compactionTriggerRatio;
    return ratio !== undefined && ratio < DEFAULT_COMPACTION_CONFIG.triggerRatio;
  }
}
