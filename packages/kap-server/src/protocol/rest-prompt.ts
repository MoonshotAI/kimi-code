import { isoDateTimeSchema } from '@moonshot-ai/agent-core-v2/_base/utils/isoDateTime';
import {
  promptPermissionModeSchema,
  promptThinkingSchema,
} from '@moonshot-ai/agent-core-v2/app/sessionLegacy/sessionProtocol';
import { z } from 'zod';

import { messageContentSchema } from './message';
import { creationOnlyProfileSchema } from './session';

export { promptPermissionModeSchema, promptThinkingSchema };
export type {
  PromptPermissionMode,
  PromptThinking,
} from '@moonshot-ai/agent-core-v2/app/sessionLegacy/sessionProtocol';

export const promptSkillActivationSchema = z.object({
  name: z.string().min(1),
  path: z.string().optional(),
  args: z.string().optional(),
});
export type PromptSkillActivation = z.infer<typeof promptSkillActivationSchema>;

export const promptSubmissionSchema = z
  .object({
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
    prompt_id: z.string().min(1).optional(),
    skills: z.array(promptSkillActivationSchema).min(1).optional(),
  })
  .strict();
export type PromptSubmission = z.infer<typeof promptSubmissionSchema>;

export const promptStatusSchema = z.enum(['running', 'queued', 'blocked', 'failed']);
export type PromptStatus = z.infer<typeof promptStatusSchema>;

export const promptItemSchema = z.object({
  prompt_id: z.string().min(1),
  user_message_id: z.string().min(1),
  status: promptStatusSchema,
  content: z.array(messageContentSchema).min(1),
  created_at: isoDateTimeSchema,
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type PromptItem = z.infer<typeof promptItemSchema>;

export const promptListResponseSchema = z.object({
  active: promptItemSchema.nullable(),
  queued: z.array(promptItemSchema),
});
export type PromptListResponse = z.infer<typeof promptListResponseSchema>;

export const promptSubmitResultSchema = promptItemSchema;
export type PromptSubmitResult = z.infer<typeof promptSubmitResultSchema>;

export const promptSteerRequestSchema = z
  .object({
    prompt_ids: z.array(z.string().min(1)).min(1),
  })
  .strict();
export type PromptSteerRequest = z.infer<typeof promptSteerRequestSchema>;

export const promptSteerResultSchema = z.object({
  steered: z.literal(true),
  prompt_ids: z.array(z.string().min(1)).min(1),
});
export type PromptSteerResult = z.infer<typeof promptSteerResultSchema>;

export const promptAbortResponseSchema = z.object({
  aborted: z.boolean(),
  at_seq: z.number().int().nonnegative().optional(),
});
export type PromptAbortResponse = z.infer<typeof promptAbortResponseSchema>;
