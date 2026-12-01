import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import { type AgentTool } from '#/tool/toolContract';

export const TowerSpawnToolInputSchema = z
  .object({
    name: z
      .string()
      .describe(
        'Unique tower name for the agent (e.g. "agent-build", "reviewer-a"). Used for inbox addressing and mission ownership.',
      ),
    kind: z
      .enum(['worker', 'reviewer'])
      .describe('workers execute a mission in their worktree; reviewers review one branch'),
    model: z
      .string()
      .optional()
      .describe(
        'Model alias for this new spawn, chosen from the available subagent models announced in <system-reminder>. Required for workers when such a list is announced; a reviewer may omit it to inherit the tower model. When no list is announced, omit it and the agent inherits the tower model.',
      ),
    mission_id: z
      .string()
      .optional()
      .describe('Required for workers: the mission id (e.g. "M1") from TowerPlan'),
    review_target: z
      .string()
      .optional()
      .describe('Required for reviewers: the branch to review (e.g. "feat/vulkan-build")'),
    instructions: z
      .string()
      .optional()
      .describe('Extra tower instructions appended to the generated briefing'),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.kind === 'worker' && (value.mission_id ?? '').trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['mission_id'],
        message: 'worker spawns require mission_id',
      });
    }
    if (value.kind === 'reviewer' && (value.review_target ?? '').trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['review_target'],
        message: 'reviewer spawns require review_target',
      });
    }
  });

export type TowerSpawnToolInput = z.infer<typeof TowerSpawnToolInputSchema>;

export interface ITowerSpawnTool extends AgentTool<TowerSpawnToolInput> {
  readonly _serviceBrand: undefined;
}
export const ITowerSpawnTool = createDecorator<ITowerSpawnTool>('towerSpawnTool');
