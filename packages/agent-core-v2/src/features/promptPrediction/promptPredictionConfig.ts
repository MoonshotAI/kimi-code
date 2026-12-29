import { z } from 'zod';

export const PromptPredictionConfigSchema = z.object({
  enabled: z.boolean().optional(),
});

export type PromptPredictionConfig = z.infer<typeof PromptPredictionConfigSchema>;
