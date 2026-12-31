/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging, typescript-eslint/no-extraneous-class -- Pure wire record descriptor + payload interface declaration merging; static base class anchors the descriptor contract. */
import { z } from 'zod';

import { allowMissing } from '#/_base/utils/allowMissing';
import type { LoopRecordedEvent } from '#/agent/contextMemory/loopEventFold';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import type { ContentPart, ToolDescription } from '@moonshot-ai/core/llm/message';
import type { TurnContinuation } from '@moonshot-ai/core/loop/index';

import { dehydrateContextAppendLoopEvent } from '../dehydrate';
import type { RecordDehydrator } from '../record';
import type { WireReplyModel, WireTurnModelStep } from './attributionFrames';

export interface WireTurnErrorPayload {
  readonly code: string;
  readonly message: string;
  readonly name?: string;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly retryable?: boolean;
}

abstract class WireRecordDescriptor {
  static readonly type: string;
  static readonly durable = true;
  static readonly schema: z.ZodType;
  static readonly dehydrate?: RecordDehydrator;
}

const turnPromptSchema = z.object({
  agentId: z.string(),
  input: allowMissing(z.custom<readonly ContentPart[]>()),
  origin: allowMissing(z.custom<PromptOrigin>()),
  promptId: z.string().optional(),
  promptIds: z.array(z.string()).optional(),
  turnId: z.number().optional(),
  trigger: z.enum(['normal', 'notify', 'continue']).optional(),
});

export class TurnPromptRecord extends WireRecordDescriptor {
  static override readonly type = 'turn.prompt';
  static override readonly schema = turnPromptSchema;
}
export interface TurnPromptRecord {
  readonly agentId: string;
  readonly input: readonly ContentPart[];
  readonly promptId?: string;
  readonly promptIds?: readonly string[];
  readonly turnId?: number;
  readonly trigger?: 'normal' | 'notify' | 'continue';
}

const turnSteerSchema = z.object({
  agentId: z.string(),
  input: allowMissing(z.custom<readonly ContentPart[]>()),
  origin: allowMissing(z.custom<PromptOrigin>()),
  messageId: z.string().optional(),
  promptIds: z.array(z.string()).optional(),
  turnId: z.number().optional(),
});

export class TurnSteerRecord extends WireRecordDescriptor {
  static override readonly type = 'turn.steer';
  static override readonly schema = turnSteerSchema;
}

const turnCancelSchema = z.object({
  agentId: z.string(),
  turnId: z.number().optional(),
  target: z.enum(['active', 'queued']).optional(),
  reason: z.enum(['user_cancelled', 'aborted']).optional(),
});

export class TurnCancelRecord extends WireRecordDescriptor {
  static override readonly type = 'turn.cancel';
  static override readonly schema = turnCancelSchema;
}
export interface TurnCancelRecord {
  readonly agentId: string;
  readonly turnId?: number;
  readonly target?: 'active' | 'queued';
  readonly reason?: 'user_cancelled' | 'aborted';
}

const turnEndedSchema = z.object({
  agentId: z.string(),
  turnId: z.number(),
  reason: z.enum(['completed', 'cancelled', 'failed', 'blocked']),
  error: z.custom<WireTurnErrorPayload>().optional(),
  durationMs: z.number().optional(),
  stopReason: z.string().optional(),
  requestId: z.string().optional(),
  replyModel: z.custom<WireReplyModel>().optional(),
  modelSteps: z.array(z.custom<WireTurnModelStep>()).optional(),
  continuation: z.enum(['turn', 'background', 'none']).optional(),
  promptIds: z.array(z.string()).optional(),
});

export class TurnEndedRecord extends WireRecordDescriptor {
  static override readonly type = 'turn.ended';
  static override readonly schema = turnEndedSchema;
}
export interface TurnEndedRecord {
  readonly agentId: string;
  readonly turnId: number;
  readonly reason: 'completed' | 'cancelled' | 'failed' | 'blocked';
  readonly error?: WireTurnErrorPayload;
  readonly durationMs?: number;
  readonly stopReason?: string;
  readonly requestId?: string;
  readonly replyModel?: WireReplyModel;
  readonly modelSteps?: readonly WireTurnModelStep[];
  readonly continuation?: TurnContinuation;
  readonly promptIds?: readonly string[];
}

const contextAppendLoopEventSchema = z.object({
  agentId: z.string(),
  event: allowMissing(z.custom<LoopRecordedEvent>()),
});

export class ContextAppendLoopEventRecord extends WireRecordDescriptor {
  static override readonly type = 'context.append_loop_event';
  static override readonly dehydrate = dehydrateContextAppendLoopEvent;
  static override readonly schema = contextAppendLoopEventSchema;
}

const contextUndoSchema = z.object({
  agentId: z.string(),
  count: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});

export class ContextUndoRecord extends WireRecordDescriptor {
  static override readonly type = 'context.undo';
  static override readonly schema = contextUndoSchema;
}

const settledToolSchema = z.object({
  name: z.string(),
  description: z.string(),
  parameters: allowMissing(z.custom<Record<string, unknown>>()),
  deferred: z.literal(true).optional(),
});

const toolsSettledSchema = z.object({
  agentId: z.string(),
  tools: z.array(settledToolSchema).readonly(),
});

export class ToolsSettledRecord extends WireRecordDescriptor {
  static override readonly type = 'tools.settled';
  static override readonly schema = toolsSettledSchema;
}
export interface ToolsSettledRecord {
  readonly agentId: string;
  readonly tools: readonly ToolDescription[];
}

export const WIRE_LOOP_PROTOCOL_RECORDS = [
  ContextAppendLoopEventRecord,
  TurnPromptRecord,
  TurnSteerRecord,
  TurnEndedRecord,
  ContextUndoRecord,
  TurnCancelRecord,
  ToolsSettledRecord,
] as const;
