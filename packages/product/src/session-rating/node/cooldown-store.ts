import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { z } from 'zod';

import { writeJsonFileSync } from '#/shared/node/json-file';

export const RATING_COOLDOWN_FILE_NAME = 'feedback-survey-state.json';

export interface RatingCooldownStore {
  read(): number | undefined;
  write(lastShownTime: number): void;
}

export interface NpsActivityState {
  readonly submitted: boolean;
  readonly cooldown_started_at?: number;
  readonly valid_turns_since_cooldown: number;
  readonly consecutive_cooldowns: number;
}

export interface SharedSurveyState {
  readonly version: 2;
  readonly last_survey_shown_time?: number;
  readonly last_nps_shown_time?: number;
  readonly nps_activities: Readonly<Record<string, NpsActivityState>>;
}

export interface SharedSurveyStateStore extends RatingCooldownStore {
  readState(): SharedSurveyState;
  updateState(mutator: (current: SharedSurveyState) => SharedSurveyState): SharedSurveyState;
  writeSurveyShown(shownAt: number): SharedSurveyState;
  writeNpsShown(shownAt: number): SharedSurveyState;
  recordValidUserTurn(): SharedSurveyState | undefined;
  markNpsSubmitted(activityId: string): SharedSurveyState;
  enterNpsCooldown(activityId: string, cooldownStartedAt: number): SharedSurveyState;
}

const finiteTimestampSchema = z.number().refine((value) => Number.isFinite(value));

const v1CooldownStateSchema = z.object({
  version: z.literal(1),
  last_shown_time: finiteTimestampSchema,
});

const npsActivityStateSchema: z.ZodType<NpsActivityState> = z.object({
  submitted: z.boolean().default(false),
  cooldown_started_at: finiteTimestampSchema.optional(),
  valid_turns_since_cooldown: z.number().int().min(0).default(0),
  consecutive_cooldowns: z.number().int().min(0).default(0),
});

const v2SharedStateSchema: z.ZodType<SharedSurveyState> = z.object({
  version: z.literal(2),
  last_survey_shown_time: finiteTimestampSchema.optional(),
  last_nps_shown_time: finiteTimestampSchema.optional(),
  nps_activities: z.record(z.string(), npsActivityStateSchema),
});

const EMPTY_SHARED_STATE: SharedSurveyState = {
  version: 2,
  nps_activities: {},
};

function parseRawSurveyState(raw: unknown): SharedSurveyState | undefined {
  const v2 = v2SharedStateSchema.safeParse(raw);
  if (v2.success) return v2.data;
  const v1 = v1CooldownStateSchema.safeParse(raw);
  if (v1.success) {
    return {
      version: 2,
      last_survey_shown_time: v1.data.last_shown_time,
      nps_activities: {},
    };
  }
  return undefined;
}

function buildSharedSurveyStateStore(
  readParsed: () => SharedSurveyState | undefined,
  persist: (next: SharedSurveyState) => void,
): SharedSurveyStateStore {
  const readState = (): SharedSurveyState => readParsed() ?? EMPTY_SHARED_STATE;
  const updateState = (
    mutator: (current: SharedSurveyState) => SharedSurveyState,
  ): SharedSurveyState => {
    const next = mutator(readState());
    persist(next);
    return next;
  };
  return {
    read: () => readParsed()?.last_survey_shown_time,
    write: (lastShownTime) => {
      updateState((current) => ({
        ...current,
        last_survey_shown_time: lastShownTime,
      }));
    },
    readState,
    updateState,
    writeSurveyShown: (shownAt) =>
      updateState((current) => ({
        ...current,
        last_survey_shown_time: Math.max(shownAt, current.last_survey_shown_time ?? 0),
      })),
    writeNpsShown: (shownAt) =>
      updateState((current) => ({
        ...current,
        last_nps_shown_time: Math.max(shownAt, current.last_nps_shown_time ?? 0),
      })),
    recordValidUserTurn: () => {
      const current = readParsed();
      if (current === undefined) return undefined;
      const entries = Object.entries(current.nps_activities);
      const hasActiveCooldown = entries.some(
        ([, act]) => !act.submitted && act.cooldown_started_at !== undefined,
      );
      if (!hasActiveCooldown) return current;
      return updateState((latest) => {
        let changed = false;
        const nextActivities: Record<string, NpsActivityState> = { ...latest.nps_activities };
        for (const [activityId, act] of Object.entries(latest.nps_activities)) {
          if (!act.submitted && act.cooldown_started_at !== undefined) {
            nextActivities[activityId] = {
              ...act,
              valid_turns_since_cooldown: act.valid_turns_since_cooldown + 1,
            };
            changed = true;
          }
        }
        return changed ? { ...latest, nps_activities: nextActivities } : latest;
      });
    },
    markNpsSubmitted: (activityId) =>
      updateState((current) => {
        const previous = current.nps_activities[activityId];
        return {
          ...current,
          nps_activities: {
            ...current.nps_activities,
            [activityId]: {
              submitted: true,
              valid_turns_since_cooldown: 0,
              consecutive_cooldowns: previous?.consecutive_cooldowns ?? 0,
            },
          },
        };
      }),
    enterNpsCooldown: (activityId, cooldownStartedAt) =>
      updateState((current) => {
        const previous = current.nps_activities[activityId];
        if (previous?.submitted === true) return current;
        return {
          ...current,
          nps_activities: {
            ...current.nps_activities,
            [activityId]: {
              submitted: false,
              cooldown_started_at: cooldownStartedAt,
              valid_turns_since_cooldown: 0,
              consecutive_cooldowns: (previous?.consecutive_cooldowns ?? 0) + 1,
            },
          },
        };
      }),
  };
}

export function sharedSurveyStateFile(dataDir: string): SharedSurveyStateStore {
  const filePath = join(dataDir, RATING_COOLDOWN_FILE_NAME);
  return buildSharedSurveyStateStore(
    () => {
      try {
        return parseRawSurveyState(JSON.parse(readFileSync(filePath, 'utf-8')) as unknown);
      } catch {
        return undefined;
      }
    },
    (next) => {
      writeJsonFileSync(filePath, v2SharedStateSchema, next);
    },
  );
}

export function memorySharedSurveyStateStore(
  initial?: Partial<Omit<SharedSurveyState, 'version'>>,
): SharedSurveyStateStore {
  let state: SharedSurveyState | undefined =
    initial === undefined
      ? undefined
      : {
          version: 2,
          ...(initial.last_survey_shown_time === undefined
            ? {}
            : { last_survey_shown_time: initial.last_survey_shown_time }),
          ...(initial.last_nps_shown_time === undefined
            ? {}
            : { last_nps_shown_time: initial.last_nps_shown_time }),
          nps_activities: initial.nps_activities ?? {},
        };
  return buildSharedSurveyStateStore(
    () => state,
    (next) => {
      state = v2SharedStateSchema.parse(next);
    },
  );
}

export function ratingCooldownFile(dataDir: string): RatingCooldownStore {
  return sharedSurveyStateFile(dataDir);
}
