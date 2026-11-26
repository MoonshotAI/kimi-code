export interface CompactionResult {
  summary: string;
  contextSummary?: string;
  compactedCount: number;
  tokensBefore: number;
  tokensAfter: number;
  keptUserMessageCount?: number;
  keptHeadUserMessageCount?: number;
  droppedCount?: number;
}

export type CompactionSource = 'manual' | 'auto';

export type CompactionTriggerKind = 'manual' | 'threshold' | 'overflow_recovery';

export interface CompactionBeginData {
  instruction?: string;
  source: CompactionSource;
}
