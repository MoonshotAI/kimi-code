import { z } from 'zod';

import { environmentStatusSchema } from './events-zod';

export const environmentBindingResponseSchema = z.object({
  workspace_id: z.string(),
  environment_id: z.string(),
  environment_cwd: z.string().optional(),
  cwd: z.string().optional().meta({ deprecated: true }),
});

export const sessionEnvironmentParamsSchema = z.object({
  session_id: z.string().min(1),
});

export const sessionEnvironmentEntrySchema = z.object({
  environment_id: z.string(),
  type: z.enum(['local', 'ssh', 'docker', 'command']),
  status: environmentStatusSchema,
  connect_error: z.string().optional(),
});

export const sessionEnvironmentsResponseSchema = z.object({
  environments: z.array(sessionEnvironmentEntrySchema),
});

export const sessionRuntimeParamsSchema = z.object({
  session_id: z.string().min(1),
});

export const runtimeBindingResponseSchema = z.object({
  workspace_id: z.string(),
  runtime_id: z.string(),
});

export const switchRuntimeRequestSchema = z.object({
  runtime_id: z.string().min(1),
}).strict();

export type EnvironmentBindingResponse = z.infer<typeof environmentBindingResponseSchema>;
export type SessionEnvironmentEntry = z.infer<typeof sessionEnvironmentEntrySchema>;
export type SessionEnvironmentsResponse = z.infer<typeof sessionEnvironmentsResponseSchema>;
export type RuntimeBindingResponse = z.infer<typeof runtimeBindingResponseSchema>;
export type SwitchRuntimeRequest = z.infer<typeof switchRuntimeRequestSchema>;
