import { z } from 'zod';

import { type IConfigService } from '#/app/config/config';
import { registerConfigSection } from '#/app/config/configSectionContributions';

export const DRAFT_REVIEW_SECTION = 'draft_review';
export const DEFAULT_DRAFT_REVIEW_TIMEOUT_MS = 20 * 60 * 1000;

export const DraftReviewConfigSchema = z.object({
  timeoutMs: z.number().int().min(1).optional(),
});

export type DraftReviewConfig = z.infer<typeof DraftReviewConfigSchema>;

registerConfigSection(DRAFT_REVIEW_SECTION, DraftReviewConfigSchema, {
  defaultValue: { timeoutMs: DEFAULT_DRAFT_REVIEW_TIMEOUT_MS },
});

export function resolveDraftReviewTimeoutMs(config: IConfigService): number {
  return (
    config.get<DraftReviewConfig | undefined>(DRAFT_REVIEW_SECTION)?.timeoutMs ??
    DEFAULT_DRAFT_REVIEW_TIMEOUT_MS
  );
}
