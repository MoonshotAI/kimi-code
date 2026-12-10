import { z } from 'zod';

const resultRef = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('session'), turn_number: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) }),
  z.object({ kind: z.literal('file'), artifact_id: z.string() }),
  z.object({ kind: z.literal('background'), task_id: z.string() }),
  z.object({ kind: z.literal('market'), workspace_id: z.string(), card_id: z.string(), run_id: z.string() }),
]);

const run = z.object({
  execution_id: z.string(),
  task_id: z.string(),
  idempotency_key: z.string(),
  prompt_id: z.string(),
  requested_at: z.number(),
  handed_off_at: z.number().optional(),
  started_at: z.number().optional(),
  finished_at: z.number().optional(),
  failure_kind: z.enum(['permission', 'quota', 'rate_limit', 'other']).optional(),
  error: z.string().optional(),
  state: z.enum(['queued', 'handing_off', 'running', 'waiting_approval', 'waiting_result', 'finished', 'failed', 'interrupted', 'cancelled', 'needs_review']),
  turn_numbers: z.array(z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)),
  tool_call_ids: z.array(z.string()),
  result_refs: z.array(resultRef),
});

export const workspaceTaskRunSchema = z.discriminatedUnion('trigger', [
  run.extend({ trigger: z.literal('manual') }),
  run.extend({
    trigger: z.literal('scheduled'), scheduled_at: z.number(), occurrence_end: z.number(),
    coalesced_count: z.number().int().positive(),
  }),
]);

const snapshotSchema = z.object({
  id: z.string(),
  cron: z.string(),
  prompt: z.string(),
  created_at: z.number(),
  recurring: z.boolean().optional(),
  last_fired_at: z.number().optional(),
  tags: z.record(z.string(), z.string()).optional(),
});

export const workspaceTaskSchema = z.object({
  workspace_id: z.string(),
  session_id: z.string(),
  task_id: z.string(),
  task: snapshotSchema,
  plan_state: z.enum(['active', 'cancelled', 'one_shot_fired', 'expired', 'legacy_ended']),
  ended_at: z.number().optional(),
  next_fire_at: z.number().nullable(),
  time_zone: z.string(),
  run_condition: z.enum(['unloaded', 'busy', 'idle', 'disabled']),
  latest_execution: workspaceTaskRunSchema.optional(),
  source_loaded: z.boolean(),
  has_unresolved_execution: z.boolean(),
  stale_threshold_at: z.number().nullable(),
  history_incomplete: z.boolean(),
});

export const taskQuery = z.strictObject({
  before: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export const taskPage = <T extends z.ZodType>(item: T) => z.object({
  items: z.array(item), next_cursor: z.string().optional(), incomplete_session_ids: z.array(z.string()),
});
