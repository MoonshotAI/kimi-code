import { z } from 'zod';

import { isoDateTimeSchema } from './primitives';
import { messageContentSchema } from './message';
import { creationOnlyProfileSchema } from './session';
import {
  promptPermissionModeSchema,
  promptThinkingSchema,
} from './session-profile';

export { promptPermissionModeSchema, promptThinkingSchema };
export type { PromptPermissionMode, PromptThinking } from './session-profile';

export const promptSkillActivationSchema = z.object({
  name: z.string().min(1),
  path: z.string().optional(),
  args: z.string().optional(),
});
export type PromptSkillActivation = z.infer<typeof promptSkillActivationSchema>;

export const promptIdSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);

const promptSubmissionFields = {
  content: z.array(messageContentSchema).min(1),
  metadata: z.record(z.string(), z.unknown()).optional(),
  agent_id: z.string().min(1).optional(),
  profile: creationOnlyProfileSchema,
  model: z.string().min(1).optional().meta({ deprecated: true }),
  thinking: promptThinkingSchema.optional().meta({ deprecated: true }),
  permission_mode: promptPermissionModeSchema.optional().meta({ deprecated: true }),
  plan_mode: z.boolean().optional().meta({ deprecated: true }),
  swarm_mode: z.boolean().optional().meta({ deprecated: true }),
  goal_objective: z.string().optional().meta({ deprecated: true }),
  goal_control: z.enum(['pause', 'resume', 'cancel']).optional().meta({ deprecated: true }),
  disabled_tools: z.array(z.string()).optional(),
  skills: z.array(promptSkillActivationSchema).min(1).optional(),
};

export const promptSubmissionSchema = z.object({
  ...promptSubmissionFields,
  delivery: z.enum(['queue', 'steer']).optional(),
});
export type PromptSubmission = z.infer<typeof promptSubmissionSchema>;

export const legacyPromptSubmissionSchema = z.object({
  ...promptSubmissionFields,
  prompt_id: z.string().min(1).optional(),
});
export type LegacyPromptSubmission = z.infer<typeof legacyPromptSubmissionSchema>;

export const steerSubmissionSchema = z.object({
  ...promptSubmissionFields,
  prompt_id: z.string().min(1).optional(),
});
export type SteerSubmission = z.infer<typeof steerSubmissionSchema>;

export const promptStatusSchema = z.enum(['running', 'queued', 'blocked', 'failed']);
export type PromptStatus = z.infer<typeof promptStatusSchema>;

export const promptItemSchema = z.object({
  prompt_id: z.string().min(1),
  user_message_id: z.string().min(1),
  status: promptStatusSchema,
  content: z.array(messageContentSchema),
  created_at: isoDateTimeSchema,
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type PromptItem = z.infer<typeof promptItemSchema>;

export const promptListQuerySchema = z.object({
  include_audio: z.enum(['true', 'false']).optional(),
});
export type PromptListQuery = z.infer<typeof promptListQuerySchema>;

export const promptListResponseSchema = z.object({
  active: promptItemSchema.nullable(),
  queued: z.array(promptItemSchema),
});
export type PromptListResponse = z.infer<typeof promptListResponseSchema>;

export const promptSubmitResultSchema = promptItemSchema.extend({
  accepted_as: z.enum(['turn', 'steer', 'queue']),
  turn_id: z.string().optional(),
});
export type PromptSubmitResult = z.infer<typeof promptSubmitResultSchema>;

export const queueMoveRequestSchema = z.object({
  before_prompt_id: z.string().min(1).optional(),
});
export type QueueMoveRequest = z.infer<typeof queueMoveRequestSchema>;

export const promptSteerRequestSchema = z.object({
  prompt_ids: z.array(z.string().min(1)).min(1),
});
export type PromptSteerRequest = z.infer<typeof promptSteerRequestSchema>;

export const promptSteerResultSchema = z.object({
  steered: z.literal(true),
  prompt_ids: z.array(z.string().min(1)).min(1),
});
export type PromptSteerResult = z.infer<typeof promptSteerResultSchema>;

export const promptAbortResponseSchema = z.object({
  aborted: z.boolean(),
});
export type PromptAbortResponse = z.infer<typeof promptAbortResponseSchema>;
