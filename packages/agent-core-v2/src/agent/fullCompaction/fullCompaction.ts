import type {
  CompactionResult,
  CompactionSource,
  CompactionTriggerKind,
} from './types';
import { createDecorator } from "#/_base/di/instantiation";
import type { Event } from '#/_base/event';
import type { Hooks } from '#/hooks';

export interface FullCompactionInput {
  readonly source: CompactionSource;
  readonly instruction?: string;
  readonly trigger?: CompactionTriggerKind;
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

  readonly hooks: Hooks<{
    onWillCompact: FullCompactionTask;
  }>;

  readonly onDidFinishCompaction: Event<FullCompactionTask>;
}

export const IAgentFullCompactionService = createDecorator<IAgentFullCompactionService>('agentFullCompactionService');
