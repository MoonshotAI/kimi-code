import { z } from 'zod';

import type { LoopEmitted, LoopTurn } from '@moonshot-ai/core/loop/index';

import { allowMissing } from '../helpers.js';
import type { EventRegistration } from '../types.js';

interface StreamEventRegistration {
  readonly kind: 'stream';
  readonly name: string;
  readonly type?: string;
  readonly schema: z.ZodType;
}

type AgentEventRegistration = EventRegistration | StreamEventRegistration;

export const agentLoopEventSchema = z.object({
  type: z.literal('agent.loop.event'),
  agentId: z.string(),
  time: z.number(),
  event: z.looseObject({ type: z.string() }),
  turn: z.looseObject({ id: z.number() }).optional(),
});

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

export const agentOpenSourceSchema = z.enum(['startup', 'resume', 'fork', 'subagent']);

export const agentCloseReasonSchema = z.enum(['remove', 'session_close', 'evicted', 'open_failed']);

export const agentOpeningEventSchema = z.object({
  type: z.literal('agent.opening'),
  agentId: z.string(),
  time: z.number(),
  source: agentOpenSourceSchema,
  reopened: z.boolean(),
  parentAgentId: z.string().optional(),
  forkedFrom: z.string().optional(),
  profile: z.string().optional(),
});

export const agentOpenedEventSchema = agentOpeningEventSchema.extend({
  type: z.literal('agent.opened'),
});

export const agentClosingEventSchema = z.object({
  type: z.literal('agent.closing'),
  agentId: z.string(),
  time: z.number(),
  reason: agentCloseReasonSchema,
});

export const agentClosedEventSchema = agentClosingEventSchema.extend({
  type: z.literal('agent.closed'),
});

export interface AgentEventPayloads {
  'agent.loop.event': {
    readonly type: 'agent.loop.event';
    readonly agentId: string;
    readonly time: number;
    readonly event: LoopEmitted;
    readonly turn?: LoopTurn;
  };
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
  'agent.opening': z.infer<typeof agentOpeningEventSchema>;
  'agent.opened': z.infer<typeof agentOpenedEventSchema>;
  'agent.closing': z.infer<typeof agentClosingEventSchema>;
  'agent.closed': z.infer<typeof agentClosedEventSchema>;
}

export type AgentEventName = keyof AgentEventPayloads;

export const agentEvents = {
  'agent.loop.event': {
    kind: 'stream',
    name: 'events',
    type: 'agent.loop.event',
    schema: agentLoopEventSchema,
  },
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
  'agent.opening': { kind: 'stream', name: 'events', type: 'agent.opening', schema: agentOpeningEventSchema },
  'agent.opened': { kind: 'stream', name: 'events', type: 'agent.opened', schema: agentOpenedEventSchema },
  'agent.closing': { kind: 'stream', name: 'events', type: 'agent.closing', schema: agentClosingEventSchema },
  'agent.closed': { kind: 'stream', name: 'events', type: 'agent.closed', schema: agentClosedEventSchema },
} satisfies Record<AgentEventName, AgentEventRegistration>;
