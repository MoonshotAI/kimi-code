import { z } from 'zod';

export const providerConfigResponseSchema = z.object({
  type: z.string(),
  base_url: z.string().optional(),
  default_model: z.string().optional(),
  api_key_env: z.string().optional(),
  has_api_key: z.boolean(),
});
export type ProviderConfigResponse = z.infer<typeof providerConfigResponseSchema>;

export const experimentalBucketSchema = z.record(z.string(), z.boolean());

export const experimentalConfigSchema = z
  .object({
    cli: experimentalBucketSchema.optional(),
    desktop: experimentalBucketSchema.optional(),
  })
  .strict();

const configFieldsSchema = z.object({
  default_provider: z.string().optional(),
  default_model: z.string().optional(),
  models: z.record(z.string(), z.unknown()).optional(),
  thinking: z.unknown().optional(),
  plan_mode: z.boolean().optional(),
  yolo: z.boolean().optional(),
  default_permission_mode: z.string().optional(),
  default_plan_mode: z.boolean().optional(),
  auto_session_title: z.boolean().optional(),
  permission: z.unknown().optional(),
  hooks: z.array(z.unknown()).optional(),
  services: z.unknown().optional(),
  merge_all_available_skills: z.boolean().optional(),
  extra_skill_dirs: z.array(z.string()).optional(),
  loop_control: z.unknown().optional(),
  background: z.unknown().optional(),
  subagent: z.unknown().optional(),
  secondary_model: z.unknown().optional(),
  experimental: experimentalConfigSchema.optional(),
  telemetry: z.boolean().optional(),
  disable_feedback_survey: z.boolean().optional(),
  update_channel: z.enum(['latest', 'canary', 'stable']).optional(),
});

export const configWarningItemSchema = z.object({
  domain: z.string().optional(),
  message: z.string(),
});
export type ConfigWarningItemResponse = z.infer<typeof configWarningItemSchema>;

export const cloudSecondaryModelResponseSchema = z.object({
  version: z.number().int().min(0),
  models: z.record(
    z.string(),
    z.object({
      description: z.string(),
      effort: z.string().optional(),
    }),
  ),
  follow_main: z.boolean().optional(),
  rule: z.string().optional(),
});
export type CloudSecondaryModelResponse = z.infer<typeof cloudSecondaryModelResponseSchema>;

export const configResponseSchema = configFieldsSchema
  .extend({
    providers: z.record(z.string(), providerConfigResponseSchema).default({}),
    secondary_model_cloud: cloudSecondaryModelResponseSchema.nullable().optional(),
    raw: z.record(z.string(), z.unknown()).optional(),
    warnings: z.array(configWarningItemSchema).optional(),
  })
  .passthrough();
export type ConfigResponse = z.infer<typeof configResponseSchema>;

export const patchConfigRequestSchema = configFieldsSchema.extend({
  providers: z.record(z.string(), z.unknown()).optional(),
});
export type PatchConfigRequest = z.infer<typeof patchConfigRequestSchema>;
