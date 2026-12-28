/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { z } from 'zod';

import type { KimiErrorPayload } from '#/_base/errors/serialize';
import {
  ContextApplyCompaction,
  ContextClear,
  type ContextApplyCompactionPayload,
} from '#/agent/contextMemory/contextEvents';
import { AgentEvent2, type AgentDomainTrait } from '#/app/event/event2';
import { defineState } from '#/state/state';
import type { WireLineRange } from '#/wire/record';

import type { CompactionBeginData, CompactionResult, CompactionSource } from './fullCompaction';

export type CompactionPhase = 'idle' | 'running';

export interface CompactionState {
  readonly phase: CompactionPhase;
}

const fullCompactionBeginSchema = z.object({
  agentId: z.string(),
  instruction: z.string().optional(),
  source: z.custom<CompactionSource>(),
});

export class FullCompactionBegin extends AgentEvent2<
  z.infer<typeof fullCompactionBeginSchema>
> {
  static override readonly type = 'full_compaction.begin';
  static override readonly durable = true;
  static override readonly schema = fullCompactionBeginSchema;
}
export interface FullCompactionBegin extends CompactionBeginData {
  readonly agentId: string;
}

const fullCompactionCancelSchema = z.object({
  agentId: z.string(),
  error: z.custom<KimiErrorPayload>().optional(),
});

export class FullCompactionCancel extends AgentEvent2<
  z.infer<typeof fullCompactionCancelSchema>
> {
  static override readonly type = 'full_compaction.cancel';
  static override readonly durable = true;
  static override readonly schema = fullCompactionCancelSchema;
}
export interface FullCompactionCancel {
  readonly agentId: string;
  readonly error?: KimiErrorPayload;
}

const fullCompactionCompleteSchema = z.object({ agentId: z.string() });

export class FullCompactionComplete extends AgentEvent2<
  z.infer<typeof fullCompactionCompleteSchema>
> {
  static override readonly type = 'full_compaction.complete';
  static override readonly durable = true;
  static override readonly schema = fullCompactionCompleteSchema;
}
export interface FullCompactionComplete {
  readonly agentId: string;
}

export interface CompactionStartedPayload {
  readonly agentId: string;
  readonly trigger: CompactionSource;
  readonly instruction?: string;
}

export class CompactionStarted extends AgentEvent2<CompactionStartedPayload> {
  static override readonly type = 'compaction.started';
  static override readonly observable = true;
}
export interface CompactionStarted extends CompactionStartedPayload {}

export interface CompactionBlockedPayload {
  readonly agentId: string;
  readonly turnId?: number;
}

export class CompactionBlocked extends AgentEvent2<CompactionBlockedPayload> {
  static override readonly type = 'compaction.blocked';
  static override readonly observable = true;
}
export interface CompactionBlocked extends CompactionBlockedPayload {}

export interface CompactionScheduleChangedPayload {
  readonly agentId: string;
  readonly promptId?: string;
  readonly instruction?: string;
}

export class CompactionScheduleChanged extends AgentEvent2<CompactionScheduleChangedPayload> {
  static override readonly type = 'compaction.schedule_changed';
  static override readonly observable = true;
}
export interface CompactionScheduleChanged extends CompactionScheduleChangedPayload {}

export class CompactionCancelled extends AgentEvent2<AgentDomainTrait> {
  static override readonly type = 'compaction.cancelled';
  static override readonly observable = true;
}
export interface CompactionCancelled {
  readonly agentId: string;
}

export interface CompactionCompletedPayload {
  readonly agentId: string;
  readonly result: CompactionResult;
}

export class CompactionCompleted extends AgentEvent2<CompactionCompletedPayload> {
  static override readonly type = 'compaction.completed';
  static override readonly observable = true;
}
export interface CompactionCompleted extends CompactionCompletedPayload {}

export interface CompactionStartedEvent extends Omit<CompactionStartedPayload, 'agentId'> {
  readonly type: 'compaction.started';
}

export interface CompactionBlockedEvent extends Omit<CompactionBlockedPayload, 'agentId'> {
  readonly type: 'compaction.blocked';
}

export interface CompactionScheduleChangedEvent extends Omit<CompactionScheduleChangedPayload, 'agentId'> {
  readonly type: 'compaction.schedule_changed';
}

export interface CompactionCancelledEvent {
  readonly type: 'compaction.cancelled';
}

export interface CompactionCompletedEvent extends Omit<CompactionCompletedPayload, 'agentId'> {
  readonly type: 'compaction.completed';
}

export const fullCompactionKey = defineState(
  'fullCompaction',
  (): CompactionState => ({ phase: 'idle' }),
)
  .replayable({ schema: z.custom<CompactionState>() })
  .on(FullCompactionBegin, (s, e, ctx) => {
    if (s.phase !== 'running') {
      s.phase = 'running';
    }
    ctx.emit(
      new CompactionStarted({
        agentId: e.agentId,
        trigger: e.source,
        instruction: e.instruction,
      }),
    );
  })
  .on(FullCompactionCancel, (s) => {
    if (s.phase !== 'idle') {
      s.phase = 'idle';
    }
  })
  .on(FullCompactionComplete, (s) => {
    if (s.phase !== 'idle') {
      s.phase = 'idle';
    }
  });

export const fullCompactionWireRangesKey = defineState<readonly WireLineRange[]>(
  'fullCompaction.wireRanges',
  () => [],
)
  .replayable({ schema: z.custom<readonly WireLineRange[]>() })
  .on(ContextApplyCompaction, (s, e) => {
    const wireLines = (e as unknown as ContextApplyCompactionPayload).wireLines;
    return wireLines === undefined ? undefined : [...s, wireLines];
  })
  .on(ContextClear, (s) => (s.length === 0 ? undefined : []));

export const fullCompactionCompactionCountInTurnKey = defineState<number>(
  'fullCompaction.compactionCountInTurn',
  () => 0,
);

export const fullCompactionObservedMaxContextTokensByModelKey = defineState<Map<string, number>>(
  'fullCompaction.observedMaxContextTokensByModel',
  () => new Map(),
);

export const fullCompactionLastCompactedTokenCountKey = defineState<number | null>(
  'fullCompaction.lastCompactedTokenCount',
  () => null,
);

export const fullCompactionConsecutiveOverflowCompactionsKey = defineState<number>(
  'fullCompaction.consecutiveOverflowCompactions',
  () => 0,
);

export const fullCompactionActiveTurnIdKey = defineState<number | undefined>(
  'fullCompaction.activeTurnId',
  () => undefined as number | undefined,
);
