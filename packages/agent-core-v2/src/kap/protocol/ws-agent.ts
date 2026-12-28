import { z } from 'zod';

import { isoDateTimeSchema } from './primitives';

import { messageContentSchema } from './message';
import { promptSkillActivationSchema } from './rest-prompt';

const agentFrameFields = {
  session_id: z.string().min(1),
  agent_id: z.string().min(1),
  event_created_at: isoDateTimeSchema,
};

export const pendingCompactionSchema = z.object({
  prompt_id: z.string().min(1),
  instruction: z.string().optional(),
});
export type PendingCompactionState = z.infer<typeof pendingCompactionSchema>;

export const agentStateSchema = z.object({
  status: z.enum(['idle', 'running', 'ended']),
  compacting: z.boolean(),
  compacting_started_at: isoDateTimeSchema.optional(),
  pending_compaction: pendingCompactionSchema.optional(),
  model: z.string().optional(),
  missing_model: z.string().optional(),
  thinking: z.string().optional(),
  permission_mode: z.enum(['manual', 'yolo', 'auto']).optional(),
  plan_mode: z.boolean(),
  swarm_mode: z.boolean(),
  tower_mode: z.boolean(),
  plugin_dev_mode: z.boolean().optional(),
  profile_revision: z.number().int().nonnegative().optional(),
});
export type AgentState = z.infer<typeof agentStateSchema>;

export const agentEventMessageSchema = agentStateSchema.extend({
  type: z.literal('agent'),
  ...agentFrameFields,
});
export type AgentEventMessage = z.infer<typeof agentEventMessageSchema>;

export const contextStateSchema = z.object({
  context_tokens: z.number().int().nonnegative(),
  max_context_tokens: z.number().int().positive().optional(),
});
export type ContextState = z.infer<typeof contextStateSchema>;

export const contextEventMessageSchema = contextStateSchema.extend({
  type: z.literal('context'),
  ...agentFrameFields,
});
export type ContextEventMessage = z.infer<typeof contextEventMessageSchema>;

export const goalStateSchema = z.object({
  objective: z.string(),
  status: z.enum(['active', 'paused', 'blocked', 'complete']),
  completion_criterion: z.string().optional(),
  turns_used: z.number().int().nonnegative(),
  tokens_used: z.number().int().nonnegative(),
  wall_clock_ms: z.number().nonnegative(),
});
export type GoalState = z.infer<typeof goalStateSchema>;

export const goalEventMessageSchema = z.object({
  type: z.literal('goal'),
  ...agentFrameFields,
  goal: goalStateSchema.optional(),
});
export type GoalEventMessage = z.infer<typeof goalEventMessageSchema>;

export const todoItemSchema = z.object({
  title: z.string(),
  status: z.enum(['pending', 'in_progress', 'done']),
});
export type TodoItemState = z.infer<typeof todoItemSchema>;

export const todoEventMessageSchema = z.object({
  type: z.literal('todo'),
  ...agentFrameFields,
  items: z.array(todoItemSchema),
});
export type TodoEventMessage = z.infer<typeof todoEventMessageSchema>;

export const queuedInputSchema = z.object({
  prompt_id: z.string().min(1),
  user_message_id: z.string().min(1).optional(),
  content: z.array(messageContentSchema).optional(),
  skills: z.array(promptSkillActivationSchema).optional(),
  client_metadata: z.record(z.string(), z.unknown()).optional(),
  created_at: isoDateTimeSchema,
  steer: z.enum(['checking', 'refused']).optional(),
});
export type QueuedInput = z.infer<typeof queuedInputSchema>;

export const queueEventMessageSchema = z.object({
  type: z.literal('queue'),
  ...agentFrameFields,
  inputs: z.array(queuedInputSchema),
  canceled_prompt_ids: z.array(z.string().min(1)).optional(),
});
export type QueueEventMessage = z.infer<typeof queueEventMessageSchema>;

export const mcpServerStateSchema = z.object({
  name: z.string().min(1),
  transport: z.enum(['stdio', 'http', 'sse']),
  status: z.enum(['pending', 'connected', 'failed', 'disabled', 'needs-auth', 'removed']),
  tool_count: z.number().int().nonnegative(),
  error: z.string().optional(),
});
export type McpServerState = z.infer<typeof mcpServerStateSchema>;

export const mcpEventMessageSchema = z.object({
  type: z.literal('mcp'),
  ...agentFrameFields,
  servers: z.array(mcpServerStateSchema),
});
export type McpEventMessage = z.infer<typeof mcpEventMessageSchema>;

export type AgentFeedMessage =
  | AgentEventMessage
  | ContextEventMessage
  | GoalEventMessage
  | TodoEventMessage
  | QueueEventMessage
  | McpEventMessage;
