import { z } from 'zod';

import { HANDOVER_MAX_HOURS, HANDOVER_MIN_HOURS } from '../handover';

export const TowerInitInputSchema = z
  .object({
    base: z.string().min(1).optional(),
  })
  .strict();
export type TowerInitInput = z.infer<typeof TowerInitInputSchema>;

export const TowerPlanInputSchema = z
  .object({
    missions: z
      .array(
        z
          .object({
            title: z.string(),
            scope: z.array(z.string()).min(1),
            tasks: z
      .array(
        z.union([
          z.string(),
          z.object({ text: z.string().min(1), acceptance: z.boolean().optional() }).strict(),
        ]),
      )
      .optional(),
            context: z.string().optional(),
            deps: z.array(z.string()).optional(),
            kind: z.enum(['build', 'survey', 'artifact']).optional(),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();
export type TowerPlanInput = z.infer<typeof TowerPlanInputSchema>;

export const TowerSpawnInputSchema = z
  .object({
    name: z.string(),
    kind: z.enum(['worker', 'reviewer']),
    model: z.string().optional(),
    mission_id: z.string().optional(),
    review_target: z.string().optional(),
    instructions: z.string().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.kind === 'worker' && (value.mission_id ?? '').trim().length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['mission_id'],
        message: 'worker spawns require mission_id',
      });
    }
    if (value.kind === 'reviewer' && (value.review_target ?? '').trim().length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['review_target'],
        message: 'reviewer spawns require review_target',
      });
    }
  });
export type TowerSpawnInput = z.infer<typeof TowerSpawnInputSchema>;

export const TowerMergeInputSchema = z
  .object({
    branch: z.string(),
  })
  .strict();
export type TowerMergeInput = z.infer<typeof TowerMergeInputSchema>;

export const TowerRebaseInputSchema = z
  .object({
    mission: z.string(),
  })
  .strict();
export type TowerRebaseInput = z.infer<typeof TowerRebaseInputSchema>;

export const TowerReviewInputSchema = z
  .object({
    target: z.string(),
    reviewed_tip: z.string().optional(),
    status: z.string().regex(/^(clean|p[12]-\d+items)$/),
    merge: z.enum(['merge', 'fix-then-merge', 'hold']),
    findings: z.string(),
    checks: z.array(z.string()).optional(),
    decision: z.string(),
    acceptance_tip: z.string().optional(),
  })
  .strict();
export type TowerReviewInput = z.infer<typeof TowerReviewInputSchema>;

export const TowerSendInputSchema = z
  .object({
    to: z.string(),
    subject: z.string(),
    body: z.string(),
    scope: z.string().optional(),
    action: z.string().optional(),
    consent_ref: z.string().optional(),
  })
  .strict();
export type TowerSendInput = z.infer<typeof TowerSendInputSchema>;

export const TowerFindingInputSchema = z
  .object({
    type: z.enum(['bug', 'improve', 'vuln', 'idea']),
    title: z.string(),
    severity: z.enum(['low', 'medium', 'high', 'critical']).optional(),
    summary: z.string(),
    location: z.string().optional(),
    details: z.string(),
    suggested_fix: z.string(),
  })
  .strict();
export type TowerFindingInput = z.infer<typeof TowerFindingInputSchema>;

export const TowerMissionInputSchema = z
  .object({
    id: z.string(),
    status: z
      .enum(['planned', 'active', 'completed', 'blocked', 'paused', 'merged', 'abandoned'])
      .optional(),
    note: z.string().optional(),
    blocker: z.string().optional(),
    clear_blockers: z.boolean().optional(),
    task_done: z.string().optional(),
    task_drop: z.string().optional(),
    task_drop_reason: z.string().optional(),
    scope: z.array(z.string()).optional(),
  })
  .strict();
export type TowerMissionInput = z.infer<typeof TowerMissionInputSchema>;

export const TowerCompleteInputSchema = z
  .object({
    report: z
      .string()
      .refine((value) => value.trim().length > 0, { error: 'report must not be empty' }),
    key_artifacts: z.array(z.string()).optional(),
  })
  .strict();
export type TowerCompleteInput = z.infer<typeof TowerCompleteInputSchema>;

export const TowerTeardownInputSchema = z
  .object({
    force: z.boolean().optional(),
    exclude: z.array(z.string()).optional(),
    dry_run: z.boolean().optional(),
  })
  .strict();

export const TowerStateReadInputSchema = z
  .object({
    include_closed: z.boolean().optional(),
  })
  .strict();

export const TowerGateReadInputSchema = z
  .object({
    mission_id: z.string().trim().min(1).optional(),
  })
  .strict();

export const TowerWorkerTranscriptInputSchema = z
  .object({
    agent_id: z.string().trim().min(1),
    turns: z.number().int().min(1).max(20).optional(),
    offset: z.number().int().min(0).optional(),
  })
  .strict();

export const TowerInboxListInputSchema = z
  .object({
    limit: z.number().int().positive().optional(),
    include_read: z.boolean().optional(),
  })
  .strict();

export const TowerInboxAckInputSchema = z
  .object({
    message_ids: z.array(z.string().trim().min(1)).min(1),
  })
  .strict();
export type TowerTeardownInput = z.infer<typeof TowerTeardownInputSchema>;

export const TowerHandoverStartInputSchema = z
  .object({
    vision: z.string().trim().min(1).max(20_000),
    deliveryLevel: z
      .enum(['poc', 'demo', 'commercial'])
      .optional()
      .describe('Deliverable thoroughness/cost bar; defaults to "demo".'),
    startAt: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .optional()
      .describe('Future ISO 8601 start timestamp with timezone offset for delayed start; omit to start immediately.'),
    boundaries: z.string().trim().max(20_000).optional(),
    directions: z.array(z.string().trim().min(1).max(4_000)).max(50).optional(),
    forbiddenScopes: z.array(z.string().trim().min(1).max(500)).max(50).optional(),
    verifyCommands: z.array(z.string().trim().min(1).max(2_000)).max(30).optional(),
    allowExternalSideEffects: z
      .boolean()
      .optional()
      .describe('Allow git push / gh write / package publish during handover. Only pass true when the human explicitly authorized it in their own words; default false holds them in .tower/HANDOVER-DEFERRED.md.'),
    hours: z.number().min(HANDOVER_MIN_HOURS).max(HANDOVER_MAX_HOURS).optional(),
  })
  .strict();
export type TowerHandoverStartInput = z.infer<typeof TowerHandoverStartInputSchema>;

export const TowerHandoverNoteInputSchema = z
  .object({
    kind: z.enum(['dead-end', 'declined', 'evidence']),
    text: z.string().trim().min(10).max(2_000),
  })
  .strict();
export type TowerHandoverNoteInput = z.infer<typeof TowerHandoverNoteInputSchema>;

export const TowerHandoverStopInputSchema = z
  .object({
    reason: z.string().trim().max(4_000).optional(),
  })
  .strict();
export type TowerHandoverStopInput = z.infer<typeof TowerHandoverStopInputSchema>;

