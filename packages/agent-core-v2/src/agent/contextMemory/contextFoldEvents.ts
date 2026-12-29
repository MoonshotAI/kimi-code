/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { z } from 'zod';

import { allowMissing } from '#/_base/utils/allowMissing';
import { AgentEvent2, registerEvent2Class } from '#/app/event/event2';

import type { ContextMessage } from './types';

// Durable domain fold tokens owned by EventDispatcher for Live defineState folding and cold journal replay.
const contextMessageSchema = allowMissing(z.custom<ContextMessage>());

const contextAppendMessageSchema = z.object({
  agentId: z.string(),
  message: contextMessageSchema,
});

export class ContextAppendMessage extends AgentEvent2<
  z.infer<typeof contextAppendMessageSchema>
> {
  static override readonly type = 'context.append_message';
  static override readonly durable = true;
  static override readonly schema = contextAppendMessageSchema;
}
export interface ContextAppendMessage {
  readonly agentId: string;
  readonly message: ContextMessage;
}

registerEvent2Class(ContextAppendMessage);

const contextClearSchema = z.object({ agentId: z.string() });

export class ContextClear extends AgentEvent2<z.infer<typeof contextClearSchema>> {
  static override readonly type = 'context.clear';
  static override readonly durable = true;
  static override readonly schema = contextClearSchema;
}
export interface ContextClear {
  readonly agentId: string;
}

registerEvent2Class(ContextClear);

const contextCompactionBaseShape = {
  agentId: z.string(),
  tokensBefore: z.number().optional(),
  tokensAfter: z.number().optional(),
  summaryOutputTokens: z.number().optional(),
  anchorInputTokens: z.number().optional(),
  keptUserMessageCount: z.number().optional(),
  keptHeadUserMessageCount: z.number().optional(),
  appendedInjectionCount: z.number().optional(),
  droppedCount: z.number().optional(),
  legacyTail: z.boolean().optional(),
  postCompactionBudget: z.number().optional(),
  protectedTailStart: z.number().int().nonnegative().optional(),
  retentionStrategy: z.string().optional(),
  wireLines: z
    .object({ start: z.number().int().nonnegative(), end: z.number().int().nonnegative() })
    .optional(),
};

const contextApplyCompactionSchema = z.union([
  z.object({
    ...contextCompactionBaseShape,
    summary: z.string(),
    compactedCount: z.number(),
    contextSummary: z.string().optional(),
  }),
  z.object({
    ...contextCompactionBaseShape,
    contextSummary: z.string(),
    compactedCount: z.number(),
    summary: z.string().optional(),
  }),
  z.object({
    ...contextCompactionBaseShape,
    summary: contextMessageSchema,
    count: z.number(),
    compactedCount: z.number().optional(),
  }),
]);

export type ContextApplyCompactionPayload = z.infer<typeof contextApplyCompactionSchema>;

export class ContextApplyCompaction extends AgentEvent2<ContextApplyCompactionPayload> {
  static override readonly type = 'context.apply_compaction';
  static override readonly durable = true;
  static override readonly schema = contextApplyCompactionSchema;
}

registerEvent2Class(ContextApplyCompaction);
