import { z } from 'zod';

const localizedSurveyCopySchema = z.object({
  zh: z.string(),
  en: z.string(),
});

export const sessionRatingAppearanceSchema = z.discriminatedUnion('survey', [
  z.object({
    id: z.string(),
    survey: z.enum(['session', 'long_context']),
  }),
  z.object({
    id: z.string(),
    survey: z.literal('nps'),
    activity_id: z.string(),
    survey_url: z.string(),
    turn_id: z.string().optional(),
    link_text: localizedSurveyCopySchema,
    sub_text: localizedSurveyCopySchema,
  }),
]);
export type SessionRatingAppearance = z.infer<typeof sessionRatingAppearanceSchema>;

export const sessionRatingNpsStatusSchema = z.enum(['open', 'submitted', 'withdrawn']);
export type SessionRatingNpsStatus = z.infer<typeof sessionRatingNpsStatusSchema>;

export const sessionRatingResultSchema = z.object({
  appearance: sessionRatingAppearanceSchema.nullable(),
  nps_status: sessionRatingNpsStatusSchema.optional(),
});
export type SessionRatingResult = z.infer<typeof sessionRatingResultSchema>;

export const sessionRatingRequestSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('evaluate'),
    turn_id: z.string().min(1),
    allow_nps: z.boolean().optional(),
    allow_survey: z.boolean().optional(),
  }),
  z.object({ op: z.literal('shown'), appearance_id: z.string().min(1) }),
  z.object({
    op: z.literal('respond'),
    appearance_id: z.string().min(1),
    response: z.enum(['bad', 'fine', 'good', 'dismissed']),
  }),
  z.object({ op: z.literal('abandon'), appearance_id: z.string().min(1) }),
  z.object({ op: z.literal('nps_shown'), appearance_id: z.string().min(1) }),
  z.object({ op: z.literal('nps_clicked'), appearance_id: z.string().min(1) }),
  z.object({ op: z.literal('nps_dismiss'), appearance_id: z.string().min(1) }),
  z.object({ op: z.literal('nps_abandon'), appearance_id: z.string().min(1) }),
  z.object({ op: z.literal('nps_status'), appearance_id: z.string().min(1) }),
]);
export type SessionRatingRequest = z.infer<typeof sessionRatingRequestSchema>;
