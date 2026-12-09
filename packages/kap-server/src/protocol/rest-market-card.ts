import { z } from 'zod';

const text = z.string().trim().min(1);
const adjustment = z.enum(['unadjusted', 'forward', 'backward']);

export const marketBindingSchema = z.object({
  security_code: z.string(),
  market_timezone: z.string(),
  currency: z.string(),
  unit: z.string(),
  adjustment: adjustment,
  adapter_id: z.string(),
  data_source_name: z.string(),
  actual_source: z.string(),
});

export const marketIdentitySchema = z.object({
  schema_version: z.literal(1),
  card_id: z.string(),
  workspace_id: z.string(),
  title: z.string(),
  created_at: z.string(),
  creation_key: z.string(),
  binding: marketBindingSchema,
  source_session_id: z.string().optional(),
});

export const marketQuoteSchema = z.object({
  security_code: z.string(),
  trade_date: z.string(),
  close: z.string(),
  currency: z.string(),
  unit: z.string(),
  adjustment: adjustment,
  actual_source: z.string(),
  finalized: z.literal(true),
});

export const marketCardRunSchema = z.object({
  run_id: z.string(),
  idempotency_key: z.string(),
  requested_date: z.string(),
  started_at: z.string(),
  finished_at: z.string().optional(),
  state: z.enum(['running', 'success', 'empty', 'invalid', 'error', 'interrupted']),
  query_parameters: z.record(z.string(), z.unknown()),
  plugin_tool_call_id: z.string().optional(),
  provider_request_id: z.string().optional(),
  error: z.string().optional(),
});

export const marketSuccessSchema = z.object({
  run_id: z.string(),
  quote: marketQuoteSchema,
  refreshed_at: z.string(),
});

export const marketCardSchema = z.object({
  card_id: z.string(),
  workspace_id: z.string(),
  identity: marketIdentitySchema.optional(),
  last_attempt: marketCardRunSchema.optional(),
  last_success: marketSuccessSchema.optional(),
  integrity_error: z.string().optional(),
});

export const marketRunAcceptedSchema = z.object({
  run_id: z.string(),
  card: marketCardSchema,
});

export const createMarketCardSchema = z.strictObject({
  security_code: text,
  requested_date: z.iso.date(),
  adjustment,
  title: text.optional(),
  idempotency_key: text,
});
export const refreshMarketCardSchema = z.strictObject({ idempotency_key: text });
export const marketWorkspaceParams = z.strictObject({ workspace_id: text });
export const marketCardParams = marketWorkspaceParams.extend({ card_id: z.uuid() });
export const marketRunParams = marketCardParams.extend({ run_id: z.uuid() });
export const marketArtifactParams = marketRunParams.extend({ kind: z.enum(['raw', 'table', 'response']) });
