import { createDecorator } from '#/_base/di/instantiation';
import type { IDisposable } from '#/_base/di/lifecycle';
import type { Event } from '#/_base/event';

export type CompactionSource = 'manual' | 'auto';

export interface CompactionBeginData {
  instruction?: string;
  source: CompactionSource;
}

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

export interface FullCompactionInput {
  readonly source: CompactionSource;
  readonly instruction?: string;
}

export interface PendingManualCompaction {
  readonly promptId: string;
  readonly instruction?: string;
}

export interface SubmitManualCompactionInput {
  readonly promptId?: string;
  readonly instruction?: string;
}

export interface SubmitManualCompactionAck {
  readonly promptId: string;
  readonly acceptedAs: 'compact' | 'queue';
}

export interface FullCompactionTask {
  readonly abortController: AbortController;
  readonly promise: Promise<CompactionResult>;
  readonly trigger: CompactionSource;
  readonly tokenCount: number;
  readonly startedAt: number;
  readonly requestId?: string;
}

export interface IAgentFullCompactionService {
  readonly _serviceBrand: undefined;

  readonly compacting: FullCompactionTask | null;
  readonly pendingManual: PendingManualCompaction | null;
  readonly busy: boolean;
  readonly onDidChangePendingManual: Event<PendingManualCompaction | null>;
  begin(input: FullCompactionInput): boolean;
  submitManual(input?: SubmitManualCompactionInput): SubmitManualCompactionAck;
  cancel(promptId?: string): boolean;
  settled(): Promise<void>;

  onWillCompact(listener: (task: FullCompactionTask) => void | Promise<void>): IDisposable;

  readonly onDidFinishCompaction: Event<FullCompactionTask>;
}

export const IAgentFullCompactionService = createDecorator<IAgentFullCompactionService>(
  'agentFullCompactionService',
);
