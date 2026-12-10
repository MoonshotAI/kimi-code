import { z } from 'zod';

const StringRecordSchema = z.record(z.string(), z.string());

export const MAX_MCP_TIMEOUT_MS = 2_147_483_647;
export const McpTimeoutMsSchema = z.number().int().min(1).max(MAX_MCP_TIMEOUT_MS);

const McpServerCommonFields = {
  enabled: z.boolean().optional(),
  deferred: z.boolean().optional(),
  startupTimeoutMs: McpTimeoutMsSchema.optional(),
  toolTimeoutMs: McpTimeoutMsSchema.optional(),
  enabledTools: z.array(z.string()).optional(),
  disabledTools: z.array(z.string()).optional(),
} as const;

export const McpServerStdioConfigSchema = z.object({
  transport: z.literal('stdio'),
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  env: StringRecordSchema.optional(),
  cwd: z.string().optional(),
  executor: z.enum(['local', 'kaos']).optional(),
  environment_id: z.string().min(1).optional(),
  ...McpServerCommonFields,
});

export type McpServerStdioConfig = z.infer<typeof McpServerStdioConfigSchema>;

export const McpServerHttpConfigSchema = z.object({
  transport: z.literal('http'),
  url: z.string().url(),
  headers: StringRecordSchema.optional(),
  auth: z.literal('oauth').optional(),
  bearerTokenEnvVar: z.string().min(1).optional(),
  ...McpServerCommonFields,
});

export type McpServerHttpConfig = z.infer<typeof McpServerHttpConfigSchema>;

export const McpServerSseConfigSchema = z.object({
  transport: z.literal('sse'),
  url: z.string().url(),
  headers: StringRecordSchema.optional(),
  auth: z.literal('oauth').optional(),
  bearerTokenEnvVar: z.string().min(1).optional(),
  ...McpServerCommonFields,
});

export type McpServerSseConfig = z.infer<typeof McpServerSseConfigSchema>;
export type McpRemoteServerConfig = McpServerHttpConfig | McpServerSseConfig;

const McpServerConfigDiscriminatedSchema = z.discriminatedUnion('transport', [
  McpServerStdioConfigSchema,
  McpServerHttpConfigSchema,
  McpServerSseConfigSchema,
]);

export type McpServerTransport = 'stdio' | 'http' | 'sse';

const TRANSPORT_BY_TYPE: Readonly<Record<string, McpServerTransport>> = {
  sse: 'sse',
  http: 'http',
  'streamable-http': 'http',
  stdio: 'stdio',
};

export function mcpTransportForType(type: string): McpServerTransport | undefined {
  return Object.hasOwn(TRANSPORT_BY_TYPE, type) ? TRANSPORT_BY_TYPE[type] : undefined;
}

function transportFromType(obj: Record<string, unknown>): McpServerTransport | undefined {
  const type = obj['type'];
  if (typeof type !== 'string') return undefined;
  const transport = mcpTransportForType(type);
  if (transport === undefined) return undefined;
  const requiredField = transport === 'stdio' ? 'command' : 'url';
  return typeof obj[requiredField] === 'string' ? transport : undefined;
}

function inferTransport(obj: Record<string, unknown>): McpServerTransport | undefined {
  if (typeof obj['command'] === 'string') return 'stdio';
  if (typeof obj['url'] === 'string') return 'http';
  return undefined;
}

export const McpServerConfigSchema = z.preprocess((raw) => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return raw;
  const obj = raw as Record<string, unknown>;
  if ('transport' in obj) return obj;
  const transport = transportFromType(obj) ?? inferTransport(obj);
  return transport === undefined ? obj : { ...obj, transport };
}, McpServerConfigDiscriminatedSchema);

export type McpServerConfig = z.infer<typeof McpServerConfigSchema>;
