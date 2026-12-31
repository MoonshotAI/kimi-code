import { z } from 'zod';

export const urlMetadataQuerySchema = z.object({
  url: z.string().min(1).max(8192),
});
export type UrlMetadataQuery = z.infer<typeof urlMetadataQuerySchema>;

export const urlMetadataResponseSchema = z.object({
  url: z.string(),
  title: z.string().nullable(),
  site_name: z.string().nullable(),
});
export type UrlMetadataResponse = z.infer<typeof urlMetadataResponseSchema>;
