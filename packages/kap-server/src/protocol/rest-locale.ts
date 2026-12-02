import { z } from 'zod';

export const localeSchema = z.enum(['en', 'zh']);
export type LocaleWire = z.infer<typeof localeSchema>;

export const localeResponseSchema = z.object({
  locale: localeSchema,
});
export type LocaleResponse = z.infer<typeof localeResponseSchema>;

export const setLocaleRequestSchema = z.strictObject({
  locale: localeSchema,
});
export type SetLocaleRequest = z.infer<typeof setLocaleRequestSchema>;
