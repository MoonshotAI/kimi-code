import { z } from 'zod';

export const contextGroupSchema = z.object({
  role: z.string().min(1),
  count: z.number().int().nonnegative(),
  tokens: z.number().int().nonnegative(),
});
export type ContextGroup = z.infer<typeof contextGroupSchema>;

export const contextTokensSchema = z.object({
  used: z.number().int().nonnegative(),
  max: z.number().int().nonnegative().optional(),
});
export type ContextTokens = z.infer<typeof contextTokensSchema>;

export const contextSummarySchema = z.object({
  session_id: z.string().min(1),
  agent_id: z.string().min(1),
  captured_at: z.number().int().nonnegative(),
  model: z.string().optional(),
  tokens: contextTokensSchema,
  groups: z.array(contextGroupSchema),
});
export type ContextSummary = z.infer<typeof contextSummarySchema>;

export const contextItemSegmentSchema = z.enum(['thinking', 'reply', 'tool_call']);
export type ContextItemSegment = z.infer<typeof contextItemSegmentSchema>;

export const contextItemSummarySchema = z.object({
  id: z.string().min(1),
  role: z.string().min(1),
  segment: contextItemSegmentSchema.optional(),
  name: z.string().optional(),
  sequence: z.number().int().positive().optional(),
  preview: z.string(),
  tokens: z.number().int().nonnegative(),
  has_media: z.boolean(),
});
export type ContextItemSummary = z.infer<typeof contextItemSummarySchema>;

export const contextItemsResponseSchema = z.object({
  summary: contextSummarySchema,
  tools: z.array(contextItemSummarySchema),
  items: z.array(contextItemSummarySchema),
  total: z.number().int().nonnegative(),
  has_more: z.boolean(),
});
export type ContextItemsResponse = z.infer<typeof contextItemsResponseSchema>;

export const contextItemPartSchema = z.object({
  kind: z.enum(['text', 'think', 'definition', 'function', 'media']),
  text: z.string().optional(),
  name: z.string().optional(),
  tokens: z.number().int().nonnegative().optional(),
  data: z.unknown().optional(),
});
export type ContextItemPart = z.infer<typeof contextItemPartSchema>;

export const contextItemDetailSchema = contextItemSummarySchema.omit({ preview: true }).extend({
  parts: z.array(contextItemPartSchema),
  raw: z.unknown(),
});
export type ContextItemDetail = z.infer<typeof contextItemDetailSchema>;

export const contextExchangeKindSchema = z.enum(['turn', 'compaction', 'prediction', 'operation', 'next']);
export type ContextExchangeKind = z.infer<typeof contextExchangeKindSchema>;

export const contextExchangeStatusSchema = z.enum(['in_flight', 'completed', 'failed', 'aborted', 'preview']);
export type ContextExchangeStatus = z.infer<typeof contextExchangeStatusSchema>;

export const contextExchangeTokensSchema = z.object({
  input: z.number().int().nonnegative(),
  measured: z.boolean(),
  max: z.number().int().nonnegative().optional(),
  max_output: z.number().int().nonnegative().optional(),
  output: z.number().int().nonnegative().optional(),
  cache_read: z.number().int().nonnegative().optional(),
  cache_creation: z.number().int().nonnegative().optional(),
  input_other: z.number().int().nonnegative().optional(),
  delta_input: z.number().int().optional(),
});
export type ContextExchangeTokens = z.infer<typeof contextExchangeTokensSchema>;

export const contextExchangeTimingSchema = z.object({
  ttft_ms: z.number().nonnegative().optional(),
  stream_ms: z.number().nonnegative().optional(),
  duration_ms: z.number().nonnegative().optional(),
});
export type ContextExchangeTiming = z.infer<typeof contextExchangeTimingSchema>;

export const contextCacheBreakReasonSchema = z.enum([
  'system_changed',
  'tools_changed',
  'history_rewritten',
  'model_changed',
  'ttl_or_provider',
]);
export type ContextCacheBreakReason = z.infer<typeof contextCacheBreakReasonSchema>;

export const contextCacheBreakSchema = z.object({
  reason: contextCacheBreakReasonSchema,
  prev_cache_read: z.number().int().nonnegative(),
  curr_cache_read: z.number().int().nonnegative(),
});
export type ContextCacheBreak = z.infer<typeof contextCacheBreakSchema>;

export const contextExchangeBriefSchema = z.object({
  prompt: z.string().optional(),
  entered: z.string().optional(),
  reply: z.string().optional(),
});
export type ContextExchangeBrief = z.infer<typeof contextExchangeBriefSchema>;

export const contextExchangeErrorSchema = z.object({
  kind: z.string().optional(),
  message: z.string(),
  status_code: z.number().int().optional(),
});
export type ContextExchangeError = z.infer<typeof contextExchangeErrorSchema>;

export const contextExchangeSummarySchema = z.object({
  id: z.string().min(1),
  seq: z.number().int().positive().optional(),
  kind: contextExchangeKindSchema,
  status: contextExchangeStatusSchema,
  attempt: z.number().int().positive(),
  recovery_projection: z.string().optional(),
  turn_id: z.number().int().nonnegative().optional(),
  step: z.number().int().nonnegative().optional(),
  started_at: z.number().int().nonnegative().optional(),
  finished_at: z.number().int().nonnegative().optional(),
  provider: z.string().optional(),
  protocol: z.string().optional(),
  model: z.string().optional(),
  model_alias: z.string().optional(),
  thinking_effort: z.string().optional(),
  tokens: contextExchangeTokensSchema,
  timing: contextExchangeTimingSchema.optional(),
  finish_reason: z.string().nullable().optional(),
  request_id: z.string().optional(),
  cache_break: contextCacheBreakSchema.optional(),
  groups: z.array(contextGroupSchema),
  brief: contextExchangeBriefSchema,
  error: contextExchangeErrorSchema.optional(),
});
export type ContextExchangeSummary = z.infer<typeof contextExchangeSummarySchema>;

export const contextLifecycleEventKindSchema = z.enum([
  'compaction',
  'injection',
  'skill',
  'tools_changed',
  'model_switched',
  'cache_break',
  'retry_or_recovery',
]);
export type ContextLifecycleEventKind = z.infer<typeof contextLifecycleEventKindSchema>;

export const contextLifecycleEventSchema = z.object({
  id: z.string().min(1),
  exchange_id: z.string().min(1),
  seq: z.number().int().positive().optional(),
  turn_id: z.number().int().nonnegative().optional(),
  step: z.number().int().nonnegative().optional(),
  timestamp: z.number().int().nonnegative().optional(),
  kind: contextLifecycleEventKindSchema,
  title: z.string(),
  detail: z.string().optional(),
  tokens_delta: z.number().int().optional(),
  tokens_before: z.number().int().nonnegative().optional(),
  tokens_after: z.number().int().nonnegative().optional(),
  removed_count: z.number().int().nonnegative().optional(),
  duration_ms: z.number().nonnegative().optional(),
});
export type ContextLifecycleEvent = z.infer<typeof contextLifecycleEventSchema>;

export const contextExchangesResponseSchema = z.object({
  session_id: z.string().min(1),
  agent_id: z.string().min(1),
  captured_at: z.number().int().nonnegative(),
  legacy_history: z.boolean(),
  exchanges: z.array(contextExchangeSummarySchema),
  events: z.array(contextLifecycleEventSchema),
});
export type ContextExchangesResponse = z.infer<typeof contextExchangesResponseSchema>;

export const contextToolSourceSchema = z.enum(['builtin', 'mcp', 'user']);
export type ContextToolSource = z.infer<typeof contextToolSourceSchema>;

export const contextToolParamSchema = z.object({
  name: z.string(),
  type: z.string(),
  required: z.boolean(),
  description: z.string().optional(),
});
export type ContextToolParam = z.infer<typeof contextToolParamSchema>;

export const contextToolAuditItemSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  source: contextToolSourceSchema,
  tokens: z.number().int().nonnegative(),
  call_count: z.number().int().nonnegative(),
  description: z.string(),
  params: z.array(contextToolParamSchema),
  raw_schema: z.unknown(),
});
export type ContextToolAuditItem = z.infer<typeof contextToolAuditItemSchema>;

export const contextToolsAuditSummarySchema = z.object({
  total_count: z.number().int().nonnegative(),
  total_tokens: z.number().int().nonnegative(),
  unused_count: z.number().int().nonnegative(),
  unused_tokens: z.number().int().nonnegative(),
  mcp_count: z.number().int().nonnegative(),
  mcp_tokens: z.number().int().nonnegative(),
});
export type ContextToolsAuditSummary = z.infer<typeof contextToolsAuditSummarySchema>;

export const contextProfilerToolMetaSchema = z.object({
  tool_name: z.string().min(1),
  args: z.unknown().optional(),
  file_path: z.string().optional(),
  command: z.string().optional(),
  duration_ms: z.number().nonnegative().optional(),
});
export type ContextProfilerToolMeta = z.infer<typeof contextProfilerToolMetaSchema>;

export const contextProfilerItemSchema = z.object({
  id: z.string().min(1),
  hash: z.string().min(1),
  role: z.string().min(1),
  segment: contextItemSegmentSchema.optional(),
  name: z.string().optional(),
  model: z.string().optional(),
  title: z.string(),
  subtitle: z.string().optional(),
  preview: z.string(),
  tokens: z.number().int().nonnegative(),
  has_media: z.boolean(),
  is_error: z.boolean().optional(),
  line_count: z.number().int().nonnegative().optional(),
  entered_exchange_id: z.string().optional(),
  entered_seq: z.number().int().positive().optional(),
  entered_turn_id: z.number().int().nonnegative().optional(),
  entered_step: z.number().int().nonnegative().optional(),
  tool_meta: contextProfilerToolMetaSchema.optional(),
  parts: z.array(contextItemPartSchema),
});
export type ContextProfilerItem = z.infer<typeof contextProfilerItemSchema>;

export const contextToolDeltaEntrySchema = z.object({
  name: z.string().min(1),
  source: contextToolSourceSchema,
  tokens: z.number().int().nonnegative(),
});
export type ContextToolDeltaEntry = z.infer<typeof contextToolDeltaEntrySchema>;

export const contextSystemDeltaSchema = z.object({
  before_tokens: z.number().int().nonnegative(),
  after_tokens: z.number().int().nonnegative(),
});
export type ContextSystemDelta = z.infer<typeof contextSystemDeltaSchema>;

export const contextExchangeDeltaSchema = z.object({
  previous_exchange_id: z.string().min(1),
  previous_seq: z.number().int().positive().optional(),
  previous_input_tokens: z.number().int().nonnegative(),
  previous_output_tokens: z.number().int().nonnegative(),
  current_input_tokens: z.number().int().nonnegative(),
  net_delta_tokens: z.number().int(),
  prefix_intact: z.boolean(),
  system_changed: contextSystemDeltaSchema.nullable(),
  tools_added: z.array(contextToolDeltaEntrySchema),
  tools_removed: z.array(contextToolDeltaEntrySchema),
  added_items: z.array(contextProfilerItemSchema),
  removed_items: z.array(contextProfilerItemSchema),
});
export type ContextExchangeDelta = z.infer<typeof contextExchangeDeltaSchema>;

export const contextFileActivitySchema = z.object({
  path: z.string().min(1),
  operations: z.array(z.string()),
  read_count: z.number().int().nonnegative(),
  write_count: z.number().int().nonnegative(),
  search_count: z.number().int().nonnegative(),
  tokens: z.number().int().nonnegative(),
});
export type ContextFileActivity = z.infer<typeof contextFileActivitySchema>;

export const contextCommandActivitySchema = z.object({
  command: z.string().min(1),
  exchange_id: z.string().min(1),
  seq: z.number().int().positive().optional(),
  turn_id: z.number().int().nonnegative().optional(),
  step: z.number().int().nonnegative().optional(),
  tokens: z.number().int().nonnegative(),
  is_error: z.boolean(),
  duration_ms: z.number().nonnegative().optional(),
});
export type ContextCommandActivity = z.infer<typeof contextCommandActivitySchema>;

export const contextSuggestionSchema = z.object({
  id: z.string().min(1),
  severity: z.enum(['info', 'warn']),
  title: z.string(),
  detail: z.string(),
  savings_tokens: z.number().int().nonnegative().optional(),
});
export type ContextSuggestion = z.infer<typeof contextSuggestionSchema>;

export const contextExchangeHttpSchema = z.object({
  method: z.string().min(1),
  url: z.string().optional(),
  status_code: z.number().int().optional(),
  status_text: z.string().optional(),
  request_headers: z.record(z.string(), z.string()),
  response_headers: z.record(z.string(), z.string()),
  headers_captured: z.boolean(),
});
export type ContextExchangeHttp = z.infer<typeof contextExchangeHttpSchema>;

export const contextResponseMetaSchema = z.object({
  usage: z.unknown().optional(),
  timing: z.unknown().optional(),
  finish_reason: z.string().nullable().optional(),
  raw_finish_reason: z.string().nullable().optional(),
  request_id: z.string().optional(),
  message_id: z.string().optional(),
  assistant_message: z.unknown().optional(),
  error: contextExchangeErrorSchema.optional(),
});
export type ContextResponseMeta = z.infer<typeof contextResponseMetaSchema>;

export const contextExchangeDetailSchema = z.object({
  exchange: contextExchangeSummarySchema,
  tools_audit: contextToolsAuditSummarySchema,
  tools: z.array(contextToolAuditItemSchema),
  items: z.array(contextProfilerItemSchema),
  delta: contextExchangeDeltaSchema.nullable(),
  files: z.array(contextFileActivitySchema),
  commands: z.array(contextCommandActivitySchema),
  suggestions: z.array(contextSuggestionSchema),
  http: contextExchangeHttpSchema.optional(),
  wire_body: z.unknown().optional(),
  response_meta: contextResponseMetaSchema.optional(),
});
export type ContextExchangeDetail = z.infer<typeof contextExchangeDetailSchema>;
