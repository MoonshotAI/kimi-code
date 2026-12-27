import { z } from 'zod';

export const ProviderRegistryConfigSchema = z.object({
  url: z.string().min(1),
  apiKey: z.string().optional(),
  apiKeyEnv: z.string().optional(),
  exclude: z.array(z.string()).optional(),
});
