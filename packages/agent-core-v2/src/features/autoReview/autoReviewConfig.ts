import { z } from 'zod';

export const AutoReviewConfigSchema = z.object({
  model: z.string().min(1).optional(),
  effort: z.string().min(1).optional(),
  timeoutMs: z.number().int().min(1000).max(120000).optional(),
});

export type AutoReviewConfig = z.infer<typeof AutoReviewConfigSchema>;
