import { z } from 'zod';

export const experimentalBucketSchema = z.record(z.string(), z.boolean());

export const experimentalConfigSchema = z
  .object({
    cli: experimentalBucketSchema.optional(),
    desktop: experimentalBucketSchema.optional(),
  })
  .strict();

export const providerConfigResponseSchema = z.object({
  type: z.string(),
  base_url: z.string().optional(),
  default_model: z.string().optional(),
  api_key_env: z.string().optional(),
  has_api_key: z.boolean(),
});
export type ProviderConfigResponse = z.infer<typeof providerConfigResponseSchema>;

export const configWarningItemSchema = z.object({
  domain: z.string().optional(),
  message: z.string(),
});
export type ConfigWarningItemResponse = z.infer<typeof configWarningItemSchema>;

export const configResponseSchema = z
  .object({
    providers: z.record(z.string(), providerConfigResponseSchema).default({}),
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
    subagent_backend: z.unknown().optional(),
    secondary_model: z.unknown().optional(),
    tools: z
      .object({
        enabled: z.array(z.string()).optional(),
        disabled: z.array(z.string()).optional(),
      })
      .optional(),
    experimental: experimentalConfigSchema.optional(),
    prompt_optimizer: z
      .object({
        timeout_ms: z.number().int().positive().optional(),
        effort: z.string().optional(),
      })
      .optional(),
    advisor: z
      .object({
        enabled: z.boolean().optional(),
        model: z.string().min(1).optional(),
        effort: z.string().optional(),
        timeout_ms: z.number().int().positive().optional(),
      })
      .optional(),
    sandbox: z.unknown().optional(),
    attachment: z.unknown().optional(),
    spill: z.unknown().optional(),
    lsp: z.unknown().optional(),
    telemetry: z.boolean().optional(),
    disable_feedback_survey: z.boolean().optional(),
    default_workspace: z.unknown().optional(),
    raw: z.record(z.string(), z.unknown()).optional(),
    warnings: z.array(configWarningItemSchema).optional(),
  })
  .passthrough();
export type ConfigResponse = z.infer<typeof configResponseSchema>;

export const patchConfigRequestSchema = z
  .object({
    providers: z.record(z.string(), z.unknown()).optional(),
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
    subagent_backend: z.unknown().optional(),
    secondary_model: z.unknown().optional(),
    mcp: z.unknown().optional(),
    image: z.unknown().optional(),
    model_catalog: z.unknown().optional(),
    builtin_product_skills: z.unknown().optional(),
    skills: z.unknown().optional(),
    extra_agent_dirs: z.array(z.string()).optional(),
    read: z.unknown().optional(),
    model_overrides: z.unknown().optional(),
    identity: z.unknown().optional(),
    github: z.unknown().optional(),
    github_proxy: z.unknown().optional(),
    swarm: z.unknown().optional(),
    superagent: z.unknown().optional(),
    cron: z.unknown().optional(),
    token_counting: z.unknown().optional(),
    operation_log: z.unknown().optional(),
    llm_requester: z.unknown().optional(),
    task: z.unknown().optional(),
    database: z.unknown().optional(),
    watch: z.unknown().optional(),
    tools: z
      .object({
        enabled: z.array(z.string()).optional(),
        disabled: z.array(z.string()).optional(),
      })
      .optional(),
    experimental: experimentalConfigSchema.optional(),
    prompt_optimizer: z
      .object({
        timeout_ms: z.number().int().positive().optional(),
        effort: z.string().optional(),
      })
      .optional(),
    advisor: z
      .object({
        enabled: z.boolean().optional(),
        model: z.string().min(1).optional(),
        effort: z.string().optional(),
        timeout_ms: z.number().int().positive().optional(),
      })
      .optional(),
    sandbox: z.unknown().optional(),
    attachment: z.unknown().optional(),
    spill: z.unknown().optional(),
    lsp: z.unknown().optional(),
    telemetry: z.boolean().optional(),
    disable_feedback_survey: z.boolean().optional(),
    workspace: z.unknown().optional(),
    default_workspace: z.unknown().optional(),
    raw: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type PatchConfigRequest = z.infer<typeof patchConfigRequestSchema>;
