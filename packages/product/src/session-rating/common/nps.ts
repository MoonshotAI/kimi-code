import { z } from 'zod';

import type { RatingOffer, RatingReport } from './types';

export const NPS_SURVEY_CONFIG_NAME = 'nps_survey';
export const NPS_SUBMISSION_STATUS_PATH = '/nps/submission_status';
export const SHARED_CROSS_SURVEY_COOLDOWN_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_NPS_MIN_USER_TURNS = 5;
export const DEFAULT_NPS_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;
export const NPS_MAX_CONSECUTIVE_COOLDOWNS = 2;
export const NPS_STATUS_CHECK_THROTTLE_MS = 3_000;

export interface LocalizedSurveyCopy {
  readonly zh: string;
  readonly en: string;
}

export interface EnabledNpsSurveyConfig {
  readonly enable: true;
  readonly activity_id: string;
  readonly survey_url: string;
  readonly min_user_turns: number;
  readonly cooldown_ms: number;
  readonly link_text: LocalizedSurveyCopy;
  readonly sub_text: LocalizedSurveyCopy;
}

export interface DisabledNpsSurveyConfig {
  readonly enable: false;
  readonly activity_id?: string;
}

export type NpsSurveyConfig = EnabledNpsSurveyConfig | DisabledNpsSurveyConfig;

export type NpsSurveySource = 'desktop_card' | 'cli_bar';

export interface NpsOffer {
  readonly appearanceId: string;
  readonly survey: 'nps';
  readonly activityId: string;
  readonly surveyUrl: string;
  readonly turnId?: string;
  readonly linkText: LocalizedSurveyCopy;
  readonly subText: LocalizedSurveyCopy;
}

export type TailSurveyOffer = RatingOffer | NpsOffer;

export type NpsReport = {
  readonly type: 'nps_shown' | 'nps_clicked' | 'nps_dismiss' | 'nps_abandon';
  readonly appearanceId: string;
};

export type TailSurveyReport = RatingReport | NpsReport;

export type NpsStatusValue = 'open' | 'submitted' | 'withdrawn';

export interface NpsStatusCheckResult {
  readonly status: NpsStatusValue;
}

export interface NpsSubmissionStatus {
  readonly activity_id?: string;
  readonly submitted: boolean;
}

const nonEmptyTrimmedString = z.string().trim().min(1);

const httpUrlSchema = z
  .string()
  .trim()
  .refine((value) => {
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch {
      return false;
    }
  });

const localizedCopySchema = z.object({
  zh: nonEmptyTrimmedString,
  en: nonEmptyTrimmedString,
});

const enabledNpsSurveyConfigSchema = z.object({
  enable: z.literal(true),
  activity_id: nonEmptyTrimmedString,
  survey_url: httpUrlSchema,
  min_user_turns: z.number().int().min(1).default(DEFAULT_NPS_MIN_USER_TURNS),
  cooldown_ms: z.number().min(0).default(DEFAULT_NPS_COOLDOWN_MS),
  link_text: localizedCopySchema,
  sub_text: localizedCopySchema,
});

const disabledNpsSurveyConfigSchema = z.object({
  enable: z.literal(false),
  activity_id: nonEmptyTrimmedString.optional(),
});

export const npsSurveyConfigSchema: z.ZodType<NpsSurveyConfig> = z.union([
  enabledNpsSurveyConfigSchema,
  disabledNpsSurveyConfigSchema,
]);

export const npsSubmissionStatusSchema: z.ZodType<NpsSubmissionStatus> = z.object({
  activity_id: nonEmptyTrimmedString.optional(),
  submitted: z.boolean(),
});

export function buildNpsSurveyUrl(
  baseSurveyUrl: string,
  params: {
    readonly source: NpsSurveySource;
    readonly sessionId: string;
    readonly turnId?: string;
  },
): string | undefined {
  let url: URL;
  try {
    url = new URL(baseSurveyUrl);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return undefined;
  }
  url.searchParams.set('source', params.source);
  if (params.sessionId.length > 0) {
    url.searchParams.set('session_id', params.sessionId);
  }
  if (params.turnId !== undefined && params.turnId.length > 0) {
    url.searchParams.set('turn_id', params.turnId);
  }
  return url.toString();
}
