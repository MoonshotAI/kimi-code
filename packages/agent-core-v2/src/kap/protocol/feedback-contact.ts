import { z } from 'zod';

export const FEEDBACK_CONTACT_MAX_LENGTH = 254;

export const feedbackContactSchema = z
  .string()
  .trim()
  .min(1)
  .max(FEEDBACK_CONTACT_MAX_LENGTH)
  .pipe(z.email());

export type FeedbackContactParseResult =
  | { readonly ok: true; readonly value?: string }
  | { readonly ok: false };

export function parseFeedbackContact(raw: string): FeedbackContactParseResult {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { ok: true };
  const parsed = feedbackContactSchema.safeParse(trimmed);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
}
