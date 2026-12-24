import { z } from 'zod';

export const clientConfigParamsSchema = z.object({
  name: z.string().min(1),
});

export const clientConfigResultSchema = z.object({
  name: z.string(),
  config: z.unknown().nullable(),
});
export type ClientConfigResult = z.infer<typeof clientConfigResultSchema>;

export const clientConfigBatchRequestSchema = z.object({
  names: z.array(z.string().min(1)).min(1).max(32),
});
export type ClientConfigBatchRequest = z.infer<typeof clientConfigBatchRequestSchema>;

export const clientConfigBatchResultSchema = z.object({
  configs: z.record(z.string(), z.unknown().nullable()),
});
export type ClientConfigBatchResult = z.infer<typeof clientConfigBatchResultSchema>;
