import { z } from 'zod';

export const upcomingGoalSchema = z.object({
  id: z.string(),
  objective: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type UpcomingGoalWire = z.infer<typeof upcomingGoalSchema>;

export const goalQueueResponseSchema = z.object({
  goals: z.array(upcomingGoalSchema),
});
export type GoalQueueResponse = z.infer<typeof goalQueueResponseSchema>;

export const appendGoalQueueItemRequestSchema = z.strictObject({
  objective: z.string().min(1),
});
export type AppendGoalQueueItemRequest = z.infer<typeof appendGoalQueueItemRequestSchema>;

export const updateGoalQueueItemRequestSchema = z.strictObject({
  objective: z.string().min(1),
});
export type UpdateGoalQueueItemRequest = z.infer<typeof updateGoalQueueItemRequestSchema>;

export const moveGoalQueueItemRequestSchema = z.strictObject({
  direction: z.enum(['up', 'down']),
});
export type MoveGoalQueueItemRequest = z.infer<typeof moveGoalQueueItemRequestSchema>;

export const restoreGoalQueueItemRequestSchema = z.strictObject({
  id: z.string().min(1),
  objective: z.string().min(1),
  created_at: z.string().min(1),
  updated_at: z.string().min(1),
});
export type RestoreGoalQueueItemRequest = z.infer<typeof restoreGoalQueueItemRequestSchema>;

export const goalQueueItemParamSchema = z.object({
  session_id: z.string().min(1),
  goal_id: z.string().min(1),
});

export const goalQueueItemTailParamSchema = z.strictObject({
  session_id: z.string().min(1),
  tail: z.string().min(1),
});
