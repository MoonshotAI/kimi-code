import {
  defaultCompactionRetention,
  type CompactionRetentionStrategy,
} from '#/agent/contextMemory/compactionRetention';
import type { ProfileModelContext } from '#/features/agentProfile/agent/profile';

export const DEFAULT_COMPACTION_CONFIG = {
  triggerRatio: 0.85,
  maxOverflowCompactionAttempts: 3,
} as const;

type CompactionContext = {
  readonly model: Pick<ProfileModelContext['model'], 'maxInputSize' | 'maxContextSize'>;
  readonly compactionTriggerRatio?: number;
  readonly reservedContextSize?: number;
};

function compactionThreshold(context: CompactionContext): number {
  const window = context.model.maxInputSize ?? context.model.maxContextSize ?? 0;
  if (!Number.isFinite(window) || window <= 0) return Infinity;
  const reserve = context.reservedContextSize ?? 0;
  const trigger = window * (context.compactionTriggerRatio ?? DEFAULT_COMPACTION_CONFIG.triggerRatio);
  return reserve > 0 && reserve < window ? Math.min(trigger, window - reserve) : trigger;
}

export class RuntimeCompactionStrategy {
  constructor(
    private readonly context: () => CompactionContext,
    readonly retentionStrategy: CompactionRetentionStrategy = defaultCompactionRetention,
  ) {}

  shouldCompact(usedSize: number): boolean {
    return usedSize >= compactionThreshold(this.context());
  }

  postCompactionMessageBudget(baseOverheadTokens: number): number {
    const trigger = compactionThreshold(this.context());
    return Math.max(0, Math.floor(trigger - Math.max(0, baseOverheadTokens)));
  }

  get checkAfterStep(): boolean {
    const ratio = this.context().compactionTriggerRatio;
    return ratio !== undefined && ratio < DEFAULT_COMPACTION_CONFIG.triggerRatio;
  }
}
