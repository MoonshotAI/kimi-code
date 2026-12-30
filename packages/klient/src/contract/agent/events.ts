import { z } from 'zod';

import { LOOP_EMITTED_TYPES, type LoopEmitted } from '@moonshot-ai/core/loop/index';
import type { AgentLoopBusEvent } from '@moonshot-ai/agent-core-v2';

import { allowMissing } from '../helpers.js';
import type { EventRegistration } from '../types.js';

interface StreamEventRegistration {
  readonly kind: 'stream';
  readonly name: string;
  readonly type?: string;
  readonly schema: z.ZodType;
}

type AgentEventRegistration = EventRegistration | StreamEventRegistration;

function loopEventRegistration<T extends LoopEmitted['type']>(type: T) {
  return {
    kind: 'stream',
    name: 'events',
    type,
    schema: z.object({ type: z.literal(type), agentId: z.string(), time: z.number() }).loose(),
  } as const;
}

export const loopStreamEvents = Object.fromEntries(
  LOOP_EMITTED_TYPES.map((type) => [type, loopEventRegistration(type)]),
) as { readonly [T in LoopEmitted['type']]: ReturnType<typeof loopEventRegistration<T>> };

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

type LoopFramePayloads = {
  [E in AgentLoopBusEvent as E['type']]: E;
};

export interface AgentEventPayloads extends LoopFramePayloads {
  'tool.call.started': z.infer<typeof toolCallStartedEventSchema>;
  'tool.updated': z.infer<typeof toolUpdatedEventSchema>;
  'tool.result': z.infer<typeof toolResultEventSchema>;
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

export const agentEvents = {
  ...loopStreamEvents,
  'tool.call.started': { kind: 'stream', name: 'events', type: 'tool.call.started', schema: toolCallStartedEventSchema },
  'tool.updated': { kind: 'stream', name: 'events', type: 'tool.updated', schema: toolUpdatedEventSchema },
  'tool.result': { kind: 'stream', name: 'events', type: 'tool.result', schema: toolResultEventSchema },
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
