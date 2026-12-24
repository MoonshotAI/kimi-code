import { z } from 'zod';

export const capabilityStepSchema = z.object({
  id: z.string(),
  state: z.enum(['ok', 'missing', 'failed']),
  detail: z.string().optional(),
  optional: z.boolean().optional(),
});
export type CapabilityStepWire = z.infer<typeof capabilityStepSchema>;

export const capabilityInstallProgressSchema = z.object({
  running: z.boolean(),
  step: z.string().optional(),
  percent: z.number().min(0).max(100).optional(),
  error: z.string().optional(),
  note: z.string().optional(),
  confirmation_required: z.literal('stop-processes').optional(),
});

export const capabilityInstallOptionsSchema = z.object({
  stop_running_processes: z.boolean().optional(),
});
export type CapabilityInstallProgressWire = z.infer<typeof capabilityInstallProgressSchema>;

export const capabilityUnsupportedReasonSchema = z.discriminatedUnion('code', [
  z.object({ code: z.literal('macos') }),
  z.object({ code: z.literal('macos-version'), min_version: z.string() }),
  z.object({ code: z.literal('windows-x64') }),
  z.object({ code: z.literal('platform') }),
]);

export const capabilityStatusSchema = z.object({
  id: z.string(),
  plugin_id: z.string().optional(),
  display_name: z.string(),
  description: z.string(),
  supported: z.boolean(),
  unsupported_reason: capabilityUnsupportedReasonSchema.optional(),
  state: z.enum(['not_installed', 'partial', 'ready', 'unsupported']),
  version: z.string().optional(),
  steps: z.array(capabilityStepSchema),
  install: capabilityInstallProgressSchema,
});
export type CapabilityStatusWire = z.infer<typeof capabilityStatusSchema>;

export const listCapabilitiesResponseSchema = z.object({
  capabilities: z.array(capabilityStatusSchema),
});
export type ListCapabilitiesResponse = z.infer<typeof listCapabilitiesResponseSchema>;

export const capabilityIdParamSchema = z.object({
  capability_id: z.string().min(1),
});
export type CapabilityIdParam = z.infer<typeof capabilityIdParamSchema>;
