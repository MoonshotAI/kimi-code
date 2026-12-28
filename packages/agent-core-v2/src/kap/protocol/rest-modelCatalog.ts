import { z } from 'zod';

import { PROVIDER_ID_PATTERN } from './primitives';

export const modelCatalogItemSchema = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
  display_name: z.string().min(1).optional(),
  max_context_size: z.number().int().min(1),
  capabilities: z.array(z.string()).optional(),
  support_efforts: z.array(z.string()).optional(),
  default_effort: z.string().optional(),
  fold: z.boolean(),
  upgrade: z
    .object({
      model: z.string().min(1),
      migration_markdown: z.string(),
      retirement_at: z.string().optional(),
    })
    .optional(),
});
export type ModelCatalogItem = z.infer<typeof modelCatalogItemSchema>;

export const providerCatalogStatusSchema = z.enum([
  'connected',
  'error',
  'unconfigured',
]);
export type ProviderCatalogStatus = z.infer<typeof providerCatalogStatusSchema>;

export const providerCatalogItemSchema = z.object({
  id: z.string().min(1),
  display_name: z.string().min(1).optional(),
  type: z.string().min(1),
  base_url: z.string().min(1).optional(),
  default_model: z.string().min(1).optional(),
  api_key_env: z.string().optional(),
  has_api_key: z.boolean(),
  status: providerCatalogStatusSchema,
  models: z.array(z.string().min(1)).optional(),
  registry: z
    .object({
      id: z.string().min(1),
      url: z.string().min(1),
      excluded: z.array(z.string()),
    })
    .optional(),
});
export type ProviderCatalogItem = z.infer<typeof providerCatalogItemSchema>;

export const setDefaultModelResponseSchema = z.object({
  default_model: z.string().min(1),
  model: modelCatalogItemSchema,
});
export type SetDefaultModelResponse = z.infer<typeof setDefaultModelResponseSchema>;

export const providerRefreshChangeSchema = z.object({
  provider_id: z.string().min(1),
  provider_name: z.string().min(1),
  added: z.number().int().min(0),
  removed: z.number().int().min(0),
});
export type ProviderRefreshChange = z.infer<typeof providerRefreshChangeSchema>;

export const providerRefreshFailureSchema = z.object({
  provider: z.string().min(1),
  reason: z.string().min(1),
});
export type ProviderRefreshFailure = z.infer<typeof providerRefreshFailureSchema>;

export const retiredDefaultSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  from_display_name: z.string().min(1),
});
export type RetiredDefault = z.infer<typeof retiredDefaultSchema>;

export const refreshProviderModelsResponseSchema = z.object({
  changed: z.array(providerRefreshChangeSchema),
  unchanged: z.array(z.string().min(1)),
  failed: z.array(providerRefreshFailureSchema),
  retired_default: retiredDefaultSchema.optional(),
});
export type RefreshProviderModelsResponse = z.infer<typeof refreshProviderModelsResponseSchema>;

export const listModelsResponseSchema = z.object({
  items: z.array(modelCatalogItemSchema),
});
export type ListModelsResponse = z.infer<typeof listModelsResponseSchema>;

export const listProvidersResponseSchema = z.object({
  items: z.array(providerCatalogItemSchema),
});
export type ListProvidersResponse = z.infer<typeof listProvidersResponseSchema>;

export const getProviderResponseSchema = providerCatalogItemSchema.extend({
  api_key: z.string().optional(),
});
export type GetProviderResponse = z.infer<typeof getProviderResponseSchema>;

export const providerWireTypeSchema = z.enum([
  'kimi',
  'openai',
  'openai_responses',
  'anthropic',
  'bedrock',
  'google-genai',
  'vertexai',
]);
export type ProviderWireType = z.infer<typeof providerWireTypeSchema>;

export const createProviderModelSchema = z.object({
  model: z.string().min(1),
  max_context_size: z.number().int().min(1),
  display_name: z.string().min(1).optional(),
  capabilities: z.array(z.string()).optional(),
  protocol: z.enum(['anthropic', 'openai', 'openai_responses']).optional(),
  max_output_size: z.number().int().min(1).optional(),
  support_efforts: z.array(z.string().min(1)).optional(),
  off_effort: z.string().min(1).optional(),
  adaptive_thinking: z.boolean().optional(),
});
export type CreateProviderModel = z.infer<typeof createProviderModelSchema>;

function refineProviderForm(
  value: { base_url?: string | undefined; default_model?: string | undefined; models: Array<{ model: string }> },
  ctx: z.RefinementCtx,
): void {
  if (value.base_url !== undefined && value.base_url.includes('${')) {
    ctx.addIssue({
      code: 'custom',
      message: 'base_url must not contain an environment variable placeholder',
      path: ['base_url'],
    });
  }
  const seen = new Set<string>();
  for (const entry of value.models) {
    if (seen.has(entry.model)) {
      ctx.addIssue({
        code: 'custom',
        message: `duplicate model: ${entry.model}`,
        path: ['models'],
      });
      return;
    }
    seen.add(entry.model);
  }
  if (value.default_model !== undefined && !value.models.some((entry) => entry.model === value.default_model)) {
    ctx.addIssue({
      code: 'custom',
      message: 'default_model must be one of models[].model',
      path: ['default_model'],
    });
  }
}

export const providerIdSchema = z
  .string()
  .regex(
    PROVIDER_ID_PATTERN,
    'id must start with a letter or digit and may only contain letters, digits, "-", "_" and spaces',
  );

const providerFormFields = {
  display_name: z.string().trim().optional(),
  type: providerWireTypeSchema,
  api_key: z.string().optional(),
  api_key_env: z.string().optional(),
  base_url: z.string().trim().optional(),
  default_model: z.string().min(1).optional(),
  models: z.array(createProviderModelSchema).min(1),
};

export const createProviderRequestSchema = z
  .object({ id: providerIdSchema, ...providerFormFields })
  .superRefine(refineProviderForm);
export type CreateProviderRequest = z.infer<typeof createProviderRequestSchema>;

export const createProviderResponseSchema = providerCatalogItemSchema;
export type CreateProviderResponse = z.infer<typeof createProviderResponseSchema>;

export const replaceProviderRequestSchema = z
  .object({ new_id: providerIdSchema.optional().meta({ deprecated: true }), ...providerFormFields })
  .superRefine(refineProviderForm);
export type ReplaceProviderRequest = z.infer<typeof replaceProviderRequestSchema>;

export const replaceProviderResponseSchema = z.object({
  provider: providerCatalogItemSchema,
});
export type ReplaceProviderResponse = z.infer<typeof replaceProviderResponseSchema>;

export const catalogModelItemSchema = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  max_context_size: z.number().int().min(1),
  capabilities: z.array(z.string()).optional(),
  reasoning: z.boolean(),
  max_output_size: z.number().int().min(1).optional(),
  support_efforts: z.array(z.string()).optional(),
  off_effort: z.string().optional(),
});
export type CatalogModelItem = z.infer<typeof catalogModelItemSchema>;

export const catalogProviderItemSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  wire_type: providerWireTypeSchema.nullable(),
  base_url: z.string().nullable(),
  guessed: z.boolean(),
  needs_base_url: z.boolean(),
  rejected: z.boolean(),
  reject_reason: z.string().nullable(),
  env_key: z.string().nullable(),
  models: z.array(catalogModelItemSchema),
});
export type CatalogProviderItem = z.infer<typeof catalogProviderItemSchema>;

export const listCatalogProvidersResponseSchema = z.object({
  items: z.array(catalogProviderItemSchema),
});
export type ListCatalogProvidersResponse = z.infer<typeof listCatalogProvidersResponseSchema>;

export const getCatalogProviderResponseSchema = catalogProviderItemSchema;
export type GetCatalogProviderResponse = z.infer<typeof getCatalogProviderResponseSchema>;

export const providerCollectionActionBodySchema = z.object({
  catalog_id: z.string().min(1).optional(),
  api_key: z.string().optional(),
  base_url: z.string().optional(),
  id: providerIdSchema.optional(),
  display_name: z.string().trim().optional(),
  url: z.string().min(1).optional(),
});
export type ProviderCollectionActionBody = z.infer<typeof providerCollectionActionBodySchema>;

export const importCatalogProviderResponseSchema = z.object({
  provider: providerCatalogItemSchema,
  models_imported: z.number().int().min(0),
});
export type ImportCatalogProviderResponse = z.infer<typeof importCatalogProviderResponseSchema>;

export const importCustomRegistryResponseSchema = z.object({
  providers: z.array(providerCatalogItemSchema),
  models_imported: z.number().int().min(0),
  credential_env: z.record(z.string(), z.string()).optional(),
});
export type ImportCustomRegistryResponse = z.infer<typeof importCustomRegistryResponseSchema>;

export const fetchProviderModelsRequestSchema = z.object({
  type: providerWireTypeSchema,
  base_url: z.string().trim().min(1).max(4096),
  api_key: z.string().max(16_384).optional(),
  provider_id: providerIdSchema.optional(),
  headers: z.record(z.string().min(1).max(256), z.string().max(16_384)).optional(),
  timeout_ms: z.number().int().min(1).max(30_000).optional(),
});
export type FetchProviderModelsRequest = z.infer<typeof fetchProviderModelsRequestSchema>;

export const fetchProviderModelsResponseSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    models: z.array(
      z.object({
        id: z.string().min(1),
        owned_by: z.string().optional(),
      }),
    ),
  }),
  z.object({
    ok: z.literal(false),
    kind: z.enum(['auth', 'not_found', 'network', 'timeout', 'parse', 'http', 'too_large']),
    status: z.number().int().optional(),
    detail: z.string().optional(),
  }),
]);
export type FetchProviderModelsResponse = z.infer<typeof fetchProviderModelsResponseSchema>;
