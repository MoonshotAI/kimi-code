import { providerCatalogItemSchema } from "@moonshot-ai/agent-core-v2/features/providerCatalog/catalog/model/catalog";
import { z } from "zod";

export const providerConfigResponseSchema = providerCatalogItemSchema
  .pick({
    api_key_env: true,
    has_api_key: true,
  })
  .extend({
    type: z.string(),
    base_url: z.string().optional(),
    ca_cert: z.string().optional(),
    default_model: z.string().optional(),
  });
export type ProviderConfigResponse = z.infer<
  typeof providerConfigResponseSchema
>;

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
  update_channel: z.enum(["latest", "canary", "stable"]).optional(),
});

export const configWarningItemSchema = z.object({
  domain: z.string().optional(),
  message: z.string(),
});
export type ConfigWarningItemResponse = z.infer<typeof configWarningItemSchema>;

export const configResponseSchema = configFieldsSchema
  .extend({
    providers: z.record(z.string(), providerConfigResponseSchema).default({}),
    raw: z.record(z.string(), z.unknown()).optional(),
    warnings: z.array(configWarningItemSchema).optional(),
  })
  .passthrough();
export type ConfigResponse = z.infer<typeof configResponseSchema>;

export const patchConfigRequestSchema = configFieldsSchema.extend({
  providers: z.record(z.string(), z.unknown()).optional(),
});
export type PatchConfigRequest = z.infer<typeof patchConfigRequestSchema>;
