import { z } from 'zod';

export const resourceConfigParamsSchema = z.object({
  name: z.string().min(1),
});

export const resourceConfigQuerySchema = z.object({
  client_version: z.string(),
});

export const resourceConfigItemSchema = z.object({
  id: z.string(),
  content: z.record(z.string(), z.unknown()),
});
export type ResourceConfigItemDto = z.infer<typeof resourceConfigItemSchema>;

export const resourceConfigResultSchema = z.object({
  name: z.string(),
  item: resourceConfigItemSchema.nullable(),
});
export type ResourceConfigResult = z.infer<typeof resourceConfigResultSchema>;

export const resourceConfigShownRequestSchema = z.object({
  id: z.string().min(1),
});
export type ResourceConfigShownRequest = z.infer<typeof resourceConfigShownRequestSchema>;

export const resourceConfigShownResultSchema = z.object({
  recorded: z.boolean(),
});
export type ResourceConfigShownResult = z.infer<typeof resourceConfigShownResultSchema>;
