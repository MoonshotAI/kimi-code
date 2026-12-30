import { z } from 'zod';

export const MAX_MCP_TIMEOUT_MS = 2_147_483_647;
export const mcpTimeoutMsSchema = z.number().int().min(1).max(MAX_MCP_TIMEOUT_MS);

const stringRecordSchema = z.record(z.string(), z.string());
const serverNameSchema = z.string().min(1);

export const mcpServerNameParamSchema = z.object({ name: serverNameSchema });

export const mcpServerScopedQuerySchema = z.object({ cwd: z.string().min(1).optional() });

export const mcpAuthStatusesQuerySchema = z.object({
  cwd: z.string().min(1).optional(),
  verify: z.enum(['true', 'false']).optional(),
});

const mcpServerCommonWireFields = {
  enabled: z.boolean().optional(),
  deferred: z.boolean().optional(),
  startup_timeout_ms: mcpTimeoutMsSchema.optional(),
  tool_timeout_ms: mcpTimeoutMsSchema.optional(),
  enabled_tools: z.array(z.string()).optional(),
  disabled_tools: z.array(z.string()).optional(),
} as const;

const mcpServerStdioWireSchema = z.object({
  transport: z.literal('stdio'),
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  env: stringRecordSchema.optional(),
  cwd: z.string().optional(),
  executor: z.enum(['local', 'kaos']).optional(),
  environment_id: z.string().min(1).optional(),
  ...mcpServerCommonWireFields,
});

const mcpServerHttpWireSchema = z.object({
  transport: z.literal('http'),
  url: z.url(),
  headers: stringRecordSchema.optional(),
  auth: z.literal('oauth').optional(),
  bearer_token_env_var: z.string().min(1).optional(),
  ...mcpServerCommonWireFields,
});

const mcpServerSseWireSchema = z.object({
  transport: z.literal('sse'),
  url: z.url(),
  headers: stringRecordSchema.optional(),
  auth: z.literal('oauth').optional(),
  bearer_token_env_var: z.string().min(1).optional(),
  ...mcpServerCommonWireFields,
});

export const globalMcpServerConfigSchema = z.discriminatedUnion('transport', [
  mcpServerStdioWireSchema.extend({ name: serverNameSchema }),
  mcpServerHttpWireSchema.extend({ name: serverNameSchema }),
  mcpServerSseWireSchema.extend({ name: serverNameSchema }),
]);

export const mcpServerConfigBodySchema = z.discriminatedUnion('transport', [
  mcpServerStdioWireSchema,
  mcpServerHttpWireSchema,
  mcpServerSseWireSchema,
]);
export type McpServerConfigWire = z.infer<typeof mcpServerConfigBodySchema>;
export type GlobalMcpServerConfigWire = z.infer<typeof globalMcpServerConfigSchema>;

export const mcpTestServerBodySchema = z.object({
  name: serverNameSchema.optional(),
  server: globalMcpServerConfigSchema.optional(),
  cwd: z.string().min(1).optional(),
});

export const mcpServerLocatorSchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('global'), name: serverNameSchema }),
  z.object({
    source: z.literal('plugin'),
    plugin_id: z.string().min(1),
    server_name: z.string().min(1),
  }),
]);
export type McpServerLocatorWire = z.infer<typeof mcpServerLocatorSchema>;

export const mcpInspectServersBodySchema = z.object({
  targets: z.array(mcpServerLocatorSchema).optional(),
  cwd: z.string().min(1).optional(),
});

export const mcpAuthCompleteBodySchema = z.object({
  flow_id: z.string().min(1),
  timeout_ms: z.number().int().min(1).max(MAX_MCP_TIMEOUT_MS).optional(),
});

export const mcpAuthCancelBodySchema = z.object({ flow_id: z.string().min(1) });

export const mcpServerSourceSchema = z.enum(['global', 'plugin', 'caller']);

export const mcpServerAuthStateSchema = z.enum([
  'not-applicable',
  'bearer-token',
  'oauth-required',
  'oauth-authorized',
  'oauth-expired',
  'unavailable',
]);

export const mcpServerConfigDataSchema = z.union([
  mcpServerStdioWireSchema.extend({ env_keys: z.array(z.string()).optional() }),
  mcpServerHttpWireSchema.extend({ header_keys: z.array(z.string()).optional() }),
  mcpServerSseWireSchema.extend({ header_keys: z.array(z.string()).optional() }),
]);
export type McpServerConfigDataWire = z.infer<typeof mcpServerConfigDataSchema>;

export const mcpManagedServerSchema = z.object({
  name: z.string(),
  config: mcpServerConfigDataSchema,
  source: mcpServerSourceSchema,
  origin: z.string(),
  mutable: z.boolean(),
  plugin: z.object({ id: z.string(), name: z.string() }).optional(),
});
export type McpManagedServerWire = z.infer<typeof mcpManagedServerSchema>;

export const mcpServerTestResultSchema = z.object({
  success: z.boolean(),
  output: z.string(),
});

export const mcpServerAuthStatusSchema = z.object({
  name: z.string(),
  auth_status: mcpServerAuthStateSchema,
});
export type McpServerAuthStatusWire = z.infer<typeof mcpServerAuthStatusSchema>;

export const mcpServerInspectionSchema = z.object({
  server_id: z.string(),
  locator: mcpServerLocatorSchema,
  runtime_name: z.string(),
  canonical_url: z.string().optional(),
  origin: mcpServerSourceSchema,
  config: mcpServerConfigDataSchema,
  enabled: z.boolean(),
  editable: z.boolean(),
  auth_status: mcpServerAuthStateSchema,
  checked_at: z.number().optional(),
  error: z.string().optional(),
});
export type McpServerInspectionWire = z.infer<typeof mcpServerInspectionSchema>;

export const mcpServerAuthBeginResultSchema = z.union([
  z.object({
    status: z.literal('authorization-required'),
    flow_id: z.string(),
    authorization_url: z.string(),
  }),
  z.object({ status: z.literal('already-authorized') }),
]);
export type McpServerAuthBeginResultWire = z.infer<typeof mcpServerAuthBeginResultSchema>;
