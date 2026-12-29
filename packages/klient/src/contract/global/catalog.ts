import type {
  ModelCatalogItem as KapModelCatalogItem,
  ProviderCatalogItem as KapProviderCatalogItem,
  SetDefaultModelResponse as KapSetDefaultModelResponse,
} from '@moonshot-ai/kap-server/contract';
import { z } from 'zod';

import type { ServiceContract, StreamingProcedureContract } from '../types.js';

export const modelCatalogItemSchema = z.object({
  provider: z.string(),
  model: z.string(),
  display_name: z.string().optional(),
  max_context_size: z.number(),
  capabilities: z.array(z.string()).optional(),
  support_efforts: z.array(z.string()).optional(),
  default_effort: z.string().optional(),
  upgrade: z
    .object({
      model: z.string(),
      migration_markdown: z.string(),
      retirement_at: z.string().optional(),
    })
    .optional(),
  fold: z.boolean(),
}) satisfies z.ZodType<KapModelCatalogItem>;

export const providerCatalogStatusSchema = z.enum(['connected', 'error', 'unconfigured']);

export const providerCatalogItemSchema = z.object({
  id: z.string(),
  display_name: z.string().optional(),
  type: z.string(),
  base_url: z.string().optional(),
  default_model: z.string().optional(),
  api_key_env: z.string().optional(),
  has_api_key: z.boolean(),
  status: providerCatalogStatusSchema,
  models: z.array(z.string()).optional(),
  registry: z
    .object({
      id: z.string(),
      url: z.string(),
      excluded: z.array(z.string()),
    })
    .optional(),
}) satisfies z.ZodType<KapProviderCatalogItem>;

export const setDefaultModelResponseSchema = z.object({
  default_model: z.string(),
  model: modelCatalogItemSchema,
}) satisfies z.ZodType<KapSetDefaultModelResponse>;

const generateInputSchema = z.object({
  systemPrompt: z.string(),
  messages: z.array(z.unknown()),
  tools: z.array(z.unknown()).optional(),
  responseFormat: z.unknown().optional(),
});

const generateParamsSchema = z.object({
  protocol: z.unknown().optional(),
  model: z.unknown().optional(),
  endpoint: z.unknown().optional(),
}).optional();

const generateEventSchema = z.object({
  type: z.string(),
}).passthrough();

export const catalogContract = {
  listModels: { input: z.tuple([]), output: z.array(modelCatalogItemSchema) },
  listProviders: { input: z.tuple([]), output: z.array(providerCatalogItemSchema) },
  getProvider: { input: z.tuple([z.string()]), output: providerCatalogItemSchema },
  setDefaultModel: { input: z.tuple([z.string()]), output: setDefaultModelResponseSchema },
  generate: {
    input: z.tuple([z.string(), generateInputSchema, generateParamsSchema]),
    chunk: generateEventSchema,
    streaming: true,
  } as StreamingProcedureContract,
} satisfies ServiceContract;
