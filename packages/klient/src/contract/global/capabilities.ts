import type {
  Camelize,
  CapabilityInstallProgressWire as KapCapabilityInstallProgress,
  CapabilityStatusWire as KapCapabilityStatus,
} from '@moonshot-ai/kap-server/contract';
import { z } from 'zod';

import type { ServiceContract } from '../types.js';

export const capabilityStepSchema = z.object({
  id: z.string(),
  state: z.enum(['ok', 'missing', 'failed']),
  detail: z.string().optional(),
  optional: z.boolean().optional(),
});

export const capabilityInstallProgressSchema = z.object({
  running: z.boolean(),
  step: z.string().optional(),
  percent: z.number().optional(),
  error: z.string().optional(),
  note: z.string().optional(),
  confirmationRequired: z.literal('stop-processes').optional(),
}) satisfies z.ZodType<Camelize<KapCapabilityInstallProgress>>;

const capabilitySummaryFields = {
  displayName: z.string(),
  description: z.string(),
  supported: z.boolean(),
  version: z.string().optional(),
} as const;

const capabilityReadinessSchema = z.enum(['not_installed', 'partial', 'ready', 'unsupported']);

export const capabilityStatusSchema = z.object({
  id: z.enum(['kimi-cu', 'kimi-webbridge']),
  pluginId: z.string().optional(),
  ...capabilitySummaryFields,
  state: capabilityReadinessSchema,
  steps: z.array(capabilityStepSchema),
  install: capabilityInstallProgressSchema,
}) satisfies z.ZodType<Camelize<KapCapabilityStatus>>;

export const capabilitiesContract = {
  listCapabilities: { input: z.tuple([]), output: z.array(capabilityStatusSchema) },
  getCapability: { input: z.tuple([z.string()]), output: capabilityStatusSchema },
  installCapability: {
    input: z.tuple([z.string(), z.object({ stopRunningProcesses: z.boolean().optional() }).optional()]),
    output: capabilityStatusSchema,
  },
} satisfies ServiceContract;
