import { isoDateTimeSchema } from '@moonshot-ai/agent-core-v2/_base/utils/isoDateTime';
import { z } from 'zod';

import { fsOpenInAppIdSchema } from './rest-fs';

export const metaCapabilitiesSchema = z.object({
  websocket: z.literal(true),
  file_upload: z.literal(true),
  feedback: z.literal(true).optional(),
  fs_query: z.literal(true),
  mcp: z.literal(true),
  tasks: z.literal(true),
  interactions_list: z.literal(true),
  session_wait: z.literal(true),
  agent_close: z.literal(true),
  session_continue: z.literal(true),
});

export type MetaCapabilities = z.infer<typeof metaCapabilitiesSchema>;

export const metaFeatureStateSchema = z.enum([
  'Pending',
  'Activating',
  'Active',
  'Unloading',
  'Failed',
]);

export const metaFeatureSchema = z.object({
  name: z.string().min(1),
  state: metaFeatureStateSchema,
  meta: z.record(z.string(), z.unknown()),
});

export type MetaFeature = z.infer<typeof metaFeatureSchema>;

export const metaResponseSchema = z.object({
  kimi_agent_protocol_version: z.string().min(1),
  server_version: z.string().min(1),
  product: z.string().min(1).optional(),
  capabilities: metaCapabilitiesSchema,
  server_id: z.string().min(1),
  started_at: isoDateTimeSchema,
  home_dir: z.string().min(1),
  open_in_apps: z.array(fsOpenInAppIdSchema),
  dangerous_bypass_auth: z.boolean(),
  experimental_flags: z.record(z.string(), z.boolean()).optional(),
  web_title: z.string().optional(),
  features: z.array(metaFeatureSchema).optional(),
  backend: z.enum(['v1', 'v2']).optional(),
});

export type MetaResponse = z.infer<typeof metaResponseSchema>;

export const experimentalFlagStateSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  surface: z.enum(['core', 'tui', 'both']),
  env: z.string(),
  defaultEnabled: z.boolean(),
  enabled: z.boolean(),
  source: z.enum(['master-env', 'env', 'config', 'default']),
  configValue: z.boolean().optional(),
});
export type ExperimentalFlagStateWire = z.infer<typeof experimentalFlagStateSchema>;

export const listExperimentsResponseSchema = z.object({
  experiments: z.array(experimentalFlagStateSchema),
});
export type ListExperimentsResponse = z.infer<typeof listExperimentsResponseSchema>;

