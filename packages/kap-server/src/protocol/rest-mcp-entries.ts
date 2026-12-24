import { z } from 'zod';

import { repeatedParam } from './rest-session';

export const mcpEntrySourceSchema = z.enum(['custom', 'plugin', 'managed']);
export const mcpEntryScopeSchema = z.enum(['global', 'project']);
export const mcpEntryTransportSchema = z.enum(['stdio', 'http', 'sse']);

export const mcpOverrideSchema = z.object({
  source: z.literal('managed'),
});

export const mcpEntrySchema = z.object({
  name: z.string().min(1),
  source: mcpEntrySourceSchema,
  scope: mcpEntryScopeSchema,
  config_path: z.string().optional(),
  project_id: z.string().optional(),
  project_dir: z.string().optional(),
  plugin: z.object({ id: z.string(), name: z.string() }).optional(),
  description: z.string().optional(),
  transport: mcpEntryTransportSchema,
  summary: z.string(),
  enabled: z.boolean(),
  editable: z.boolean(),
  managed: z.boolean(),
  overridden_by: mcpOverrideSchema.optional(),
});
export type McpEntryWire = z.infer<typeof mcpEntrySchema>;

export const mcpEntryConfigSchema = z
  .record(z.string(), z.unknown())
  .describe('Pass-through MCP server entry exactly as written in mcp.json (camelCase keys, optional Claude Code `type`).');

export const mcpEditTargetSchema = z.discriminatedUnion('scope', [
  z.object({ scope: z.literal('global') }),
  z.object({ scope: z.literal('project'), project_id: z.string().min(1) }),
]);
export type McpEditTargetWire = z.infer<typeof mcpEditTargetSchema>;

export const listMcpEntriesQuerySchema = z.object({
  source: repeatedParam(mcpEntrySourceSchema),
  scope: repeatedParam(mcpEntryScopeSchema),
  project_id: z.string().min(1).optional(),
});

export const listMcpEntriesResponseSchema = z.object({
  servers: z.array(mcpEntrySchema),
});

export const readMcpEntryRequestSchema = z.object({
  target: mcpEditTargetSchema,
  name: z.string().min(1),
});

export const readMcpEntryResponseSchema = z.object({
  name: z.string(),
  scope: z.enum(['global', 'project']),
  config_path: z.string(),
  entry: mcpEntryConfigSchema,
});

export const parseMcpEntriesRequestSchema = z.object({
  text: z.string(),
});

export const mcpParseErrorSchema = z.object({
  server: z.string().optional(),
  code: z.enum(['invalid-json', 'empty', 'missing-name', 'missing-field', 'unknown-type', 'unsupported-type', 'invalid-value']),
  field: z.string().optional(),
  message: z.string(),
});

export const parseMcpEntriesResponseSchema = z.object({
  servers: z.array(
    z.object({ name: z.string(), transport: mcpEntryTransportSchema, entry: mcpEntryConfigSchema }),
  ),
  errors: z.array(mcpParseErrorSchema),
  duplicates: z.array(z.string()).optional(),
});

export const testMcpEntryRequestSchema = z.object({
  name: z.string().min(1),
  entry: mcpEntryConfigSchema,
  project_id: z.string().min(1).optional(),
});

export const testMcpEntryResponseSchema = z.object({
  status: z.enum(['connected', 'needs-auth', 'failed']),
  message: z.string(),
  tool_count: z.number().int().nonnegative().optional(),
});

export const saveMcpEntriesRequestSchema = z.object({
  target: mcpEditTargetSchema,
  mode: z.enum(['create', 'update']),
  servers: z.array(z.object({ name: z.string().min(1), entry: mcpEntryConfigSchema })).min(1),
  overwrite: z.boolean().optional(),
});

export const saveMcpEntriesResponseSchema = z.object({
  servers: z.array(mcpEntrySchema),
});

export const setMcpEntryEnabledRequestSchema = z.object({
  target: mcpEditTargetSchema,
  name: z.string().min(1),
  enabled: z.boolean(),
});

export const deleteMcpEntryRequestSchema = z.object({
  target: mcpEditTargetSchema,
  name: z.string().min(1),
});
export type DeleteMcpEntryRequest = z.infer<typeof deleteMcpEntryRequestSchema>;

export const mcpServerConflictDetailsSchema = z.object({
  conflicts: z.array(
    z.object({
      name: z.string(),
      source: mcpEntrySourceSchema,
      scope: mcpEntryScopeSchema,
      config_path: z.string().optional(),
      project_id: z.string().optional(),
    }),
  ),
});
