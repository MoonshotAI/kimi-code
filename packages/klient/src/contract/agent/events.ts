import { z } from 'zod';

import type { LoopEmitted } from '@moonshot-ai/core/loop/index';

import { allowMissing } from '../helpers.js';
import type { EventRegistration } from '../types.js';

interface StreamEventRegistration {
  readonly kind: 'stream';
  readonly name: string;
  readonly type?: string;
  readonly schema: z.ZodType;
}

type AgentEventRegistration = EventRegistration | StreamEventRegistration;

const LOOP_EVENT_TYPE_MAP: { readonly [K in LoopEmitted['type']]: true } = {
  'prompt.submitted': true,
  'prompt.notified': true,
  'prompt.reminded': true,
  'prompt.steered': true,
  'prompt.canceled': true,
  'turn.started': true,
  'turn.resumed': true,
  'turn.ended': true,
  'message.appended': true,
  'step.started': true,
  'step.ended': true,
  'llm.started': true,
  'llm.requested': true,
  'llm.notice': true,
  'llm.retry': true,
  'llm.ended': true,
  'llm.delta.response_header': true,
  'llm.delta.request_id': true,
  'llm.delta.timing': true,
  'llm.delta.part': true,
  'llm.delta.usage': true,
  'llm.delta.finish': true,
  'llm.delta.tool_call_end': true,
  'llm.delta.message_id': true,
  'tool.started': true,
  'tool.delta': true,
  'tool.ended': true,
  'tool.async_ended': true,
  'hook.failed': true,
  'context.settled': true,
  'context.rejected': true,
  'system_prompt.settled': true,
  'tools.settled': true,
};

export const LOOP_AGENT_EVENT_TYPES = Object.keys(LOOP_EVENT_TYPE_MAP) as readonly LoopEmitted['type'][];

export function loopAgentEventSchema<T extends LoopEmitted['type']>(type: T) {
  return z.looseObject({
    type: z.literal(type),
    agentId: z.string(),
    time: z.number(),
  });
}

export const toolCallStartedEventSchema = z.object({
  type: z.literal('tool.call.started'),
  time: z.number().optional(),
  origin: z.enum(['loop', 'shellCommand']).default('loop'),
  turnId: z.number(),
  toolCallId: z.string(),
  name: z.string(),
  args: allowMissing(z.unknown()),
  description: z.string().optional(),
  display: z.unknown().optional(),
});

export const toolUpdatedEventSchema = z.object({
  type: z.literal('tool.updated'),
  time: z.number().optional(),
  origin: z.enum(['loop', 'shellCommand']).default('loop'),
  turnId: z.number(),
  toolCallId: z.string(),
  taskId: z.string(),
  status: z.enum(['running', 'stopping', 'success', 'failed', 'aborted']),
  detached: z.boolean(),
  fields: z.record(z.string(), z.unknown()),
  output: z.object({ offset: z.number(), text: z.string() }).optional(),
});

export const toolResultEventSchema = z.object({
  type: z.literal('tool.result'),
  time: z.number().optional(),
  origin: z.enum(['loop', 'shellCommand']).default('loop'),
  turnId: z.number(),
  toolCallId: z.string(),
  output: allowMissing(z.unknown()),
  isError: z.boolean().optional(),
  synthetic: z.boolean().optional(),
});

export const promptCompletedEventSchema = z.object({
  type: z.literal('prompt.completed'),
  time: z.number().optional(),
  promptId: z.string(),
  finishedAt: z.string(),
  reason: z.enum(['completed', 'failed', 'blocked']).optional(),
});

export const promptAbortedEventSchema = z.object({
  type: z.literal('prompt.aborted'),
  time: z.number().optional(),
  promptId: z.string(),
  abortedAt: z.string(),
});

export const compactionStartedEventSchema = z.object({
  type: z.literal('compaction.started'),
  time: z.number().optional(),
  trigger: z.enum(['manual', 'auto']),
  instruction: z.string().optional(),
});

export const compactionBlockedEventSchema = z.object({
  type: z.literal('compaction.blocked'),
  time: z.number().optional(),
  turnId: z.number().optional(),
});

export const compactionCancelledEventSchema = z.object({
  type: z.literal('compaction.cancelled'),
  time: z.number().optional(),
});

export const compactionCompletedEventSchema = z.object({
  type: z.literal('compaction.completed'),
  time: z.number().optional(),
  result: z.object({
    summary: z.string(),
    compactedCount: z.number(),
    tokensBefore: z.number(),
    tokensAfter: z.number(),
    keptUserMessageCount: z.number().optional(),
    keptHeadUserMessageCount: z.number().optional(),
    droppedCount: z.number().optional(),
  }),
});

export const permissionApprovalRequestedEventSchema = z.looseObject({
  time: z.number().optional(),
  turnId: z.number(),
  toolCallId: z.string(),
  toolName: z.string(),
  action: z.string(),
});

export const permissionApprovalResolvedEventSchema = z.looseObject({
  time: z.number().optional(),
  turnId: z.number(),
  toolCallId: z.string(),
});

export const errorEventSchema = z.looseObject({
  time: z.number().optional(),
  message: z.string(),
});

export const warningEventSchema = z.object({
  type: z.literal('warning'),
  time: z.number().optional(),
  message: z.string(),
  code: z.string().optional(),
});

export const agentStatusUpdatedEventSchema = z.looseObject({
  time: z.number().optional(),
  phase: z.string().optional(),
});

export type LoopAgentEventPayloads = {
  readonly [K in LoopEmitted['type']]: Extract<LoopEmitted, { readonly type: K }> & {
    readonly agentId: string;
    readonly time: number;
  };
};

export interface AgentEventPayloads extends LoopAgentEventPayloads {
  'tool.call.started': z.infer<typeof toolCallStartedEventSchema>;
  'tool.updated': z.infer<typeof toolUpdatedEventSchema>;
  'tool.result': z.infer<typeof toolResultEventSchema>;
  'prompt.completed': z.infer<typeof promptCompletedEventSchema>;
  'prompt.aborted': z.infer<typeof promptAbortedEventSchema>;
  'compaction.started': z.infer<typeof compactionStartedEventSchema>;
  'compaction.blocked': z.infer<typeof compactionBlockedEventSchema>;
  'compaction.cancelled': z.infer<typeof compactionCancelledEventSchema>;
  'compaction.completed': z.infer<typeof compactionCompletedEventSchema>;
  'permission.approval.requested': z.infer<typeof permissionApprovalRequestedEventSchema>;
  'permission.approval.resolved': z.infer<typeof permissionApprovalResolvedEventSchema>;
  error: z.infer<typeof errorEventSchema>;
  warning: z.infer<typeof warningEventSchema>;
  'agent.status.updated': z.infer<typeof agentStatusUpdatedEventSchema>;
}

export type AgentEventName = keyof AgentEventPayloads;

const loopAgentEventRegistrations = Object.fromEntries(
  LOOP_AGENT_EVENT_TYPES.map((type) => [
    type,
    {
      kind: 'stream',
      name: 'events',
      type,
      schema: loopAgentEventSchema(type),
    },
  ]),
) as unknown as Record<LoopEmitted['type'], StreamEventRegistration>;

export const agentEvents = {
  ...loopAgentEventRegistrations,
  'tool.call.started': { kind: 'stream', name: 'events', type: 'tool.call.started', schema: toolCallStartedEventSchema },
  'tool.updated': { kind: 'stream', name: 'events', type: 'tool.updated', schema: toolUpdatedEventSchema },
  'tool.result': { kind: 'stream', name: 'events', type: 'tool.result', schema: toolResultEventSchema },
  'prompt.completed': { kind: 'stream', name: 'events', type: 'prompt.completed', schema: promptCompletedEventSchema },
  'prompt.aborted': { kind: 'stream', name: 'events', type: 'prompt.aborted', schema: promptAbortedEventSchema },
  'compaction.started': {
    kind: 'stream',
    name: 'events',
    type: 'compaction.started',
    schema: compactionStartedEventSchema,
  },
  'compaction.blocked': {
    kind: 'stream',
    name: 'events',
    type: 'compaction.blocked',
    schema: compactionBlockedEventSchema,
  },
  'compaction.cancelled': {
    kind: 'stream',
    name: 'events',
    type: 'compaction.cancelled',
    schema: compactionCancelledEventSchema,
  },
  'compaction.completed': {
    kind: 'stream',
    name: 'events',
    type: 'compaction.completed',
    schema: compactionCompletedEventSchema,
  },
  'permission.approval.requested': {
    kind: 'stream',
    name: 'events',
    type: 'permission.approval.requested',
    schema: permissionApprovalRequestedEventSchema,
  },
  'permission.approval.resolved': {
    kind: 'stream',
    name: 'events',
    type: 'permission.approval.resolved',
    schema: permissionApprovalResolvedEventSchema,
  },
  error: { kind: 'stream', name: 'events', type: 'error', schema: errorEventSchema },
  warning: { kind: 'stream', name: 'events', type: 'warning', schema: warningEventSchema },
  'agent.status.updated': {
    kind: 'stream',
    name: 'events',
    type: 'agent.status.updated',
    schema: agentStatusUpdatedEventSchema,
  },
} satisfies Record<AgentEventName, AgentEventRegistration>;
