import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { PromptOrigin } from '@moonshot-ai/agent-core-v2';
import { createKimiServices, type KimiServices } from '@moonshot-ai/testkit/services';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ClientConfigClient } from '#/client-configs/node/index';
import {
  buildNpsSurveyUrl,
  DEFAULT_NPS_COOLDOWN_MS,
  npsSurveyConfigSchema,
  SHARED_CROSS_SURVEY_COOLDOWN_MS,
  type EnabledNpsSurveyConfig,
} from '#/session-rating/common/index';
import {
  CloudNpsConfigSource,
  DEFAULT_SURVEY_POPUP_PAYLOAD,
  memorySharedSurveyStateStore,
  mountSessionRating,
  NpsAppearanceLedger,
  NpsSessionMount,
  NpsSubmissionStatusClient,
  SessionRatingLedger,
  SurveyPopupConfigFeed,
  TailSurveyCoordinator,
  type RatingEnvironment,
} from '#/session-rating/node/index';

const USER_ORIGIN: PromptOrigin = { kind: 'user' };
const ACCESS_TOKEN = 'nps-test-token';

const VALID_NPS_CONFIG: EnabledNpsSurveyConfig = {
  enable: true,
  activity_id: 'nps_2027_q1',
  survey_url: 'https://survey.example.com/nps-2027-q1?utm_medium=product',
  min_user_turns: 5,
  cooldown_ms: DEFAULT_NPS_COOLDOWN_MS,
  link_text: {
    zh: '花 3 分钟给 Kimi Code 打个分',
    en: 'Rate Kimi Code in 3 minutes',
  },
  sub_text: {
    zh: '有机会获得月度会员',
    en: 'for a chance at a 1-month membership',
  },
};

describe('npsSurveyConfigSchema and buildNpsSurveyUrl', () => {
  it('fills default turn and cooldown thresholds and rejects invalid URL schemes', () => {
    const parsed = npsSurveyConfigSchema.safeParse({
      enable: true,
      activity_id: 'nps_2027_q1',
      survey_url: 'https://survey.example.com/nps-2027-q1',
      link_text: VALID_NPS_CONFIG.link_text,
      sub_text: VALID_NPS_CONFIG.sub_text,
    });
    expect(parsed).toEqual({
      success: true,
      data: {
        enable: true,
        activity_id: 'nps_2027_q1',
        survey_url: 'https://survey.example.com/nps-2027-q1',
        min_user_turns: 5,
        cooldown_ms: DEFAULT_NPS_COOLDOWN_MS,
        link_text: VALID_NPS_CONFIG.link_text,
        sub_text: VALID_NPS_CONFIG.sub_text,
      },
    });
    expect(npsSurveyConfigSchema.safeParse({ enable: false })).toEqual({
      success: true,
      data: { enable: false },
    });
    expect(
      npsSurveyConfigSchema.safeParse({
        ...VALID_NPS_CONFIG,
        survey_url: 'javascript:alert(1)',
      }).success,
    ).toBe(false);
  });

  it('appends source, session_id, and turn_id while preserving existing query parameters', () => {
    expect(
      buildNpsSurveyUrl(VALID_NPS_CONFIG.survey_url, {
        source: 'desktop_card',
        sessionId: 'sess-42',
        turnId: '7',
      }),
    ).toBe(
      'https://survey.example.com/nps-2027-q1?utm_medium=product&source=desktop_card&session_id=sess-42&turn_id=7',
    );
  });
});

describe('TailSurveyCoordinator and NPS lifecycle', () => {
  let cacheDir: string;
  let services: KimiServices;
  let clock: { mono: number; wall: number };

  beforeEach(async () => {
    cacheDir = await mkdtemp(join(tmpdir(), 'nps-cache-'));
    services = createKimiServices({ accessToken: ACCESS_TOKEN });
    clock = { mono: 1_000, wall: 1_800_000_000_000 };
  });

  afterEach(async () => {
    await services.close();
    await rm(cacheDir, { recursive: true, force: true });
  });

  function createHarness(options: {
    token?: () => Promise<string | undefined>;
    historyTurns?: number;
  } = {}) {
    const stateStore = memorySharedSurveyStateStore();
    const env: { -readonly [K in keyof RatingEnvironment]: RatingEnvironment[K] } = {
      sessionId: 'sess-1',
      currentModel: 'k3',
      model: { modelId: 'k3', baseUrl: services.baseUrl },
      cumulativeTokens: 1_000,
      contextTokens: 500,
      permissionMode: 'manual',
      thinkingEffort: 'high',
      busy: false,
      telemetryDisabled: false,
      ratingDisabled: false,
      historyUserTurnCount: options.historyTurns ?? 0,
      resumedAgents: undefined,
    };

    const configClient = new ClientConfigClient({
      region: () => 'mainland-cn',
      baseUrlFor: () => services.baseUrl,
      cacheDir: () => cacheDir,
    });
    const npsConfig = new CloudNpsConfigSource(configClient, {
      fetchImpl: services.fetch,
      now: () => clock.wall,
    });
    const submissionStatus = new NpsSubmissionStatusClient({
      baseUrl: () => services.baseUrl,
      fetchImpl: services.fetch,
      now: () => clock.wall,
    });
    const npsEvents: Array<Record<string, unknown>> = [];
    const surveyEvents: Array<Record<string, unknown>> = [];
    const accessToken = options.token ?? (async () => ACCESS_TOKEN);

    const npsLedger = new NpsAppearanceLedger({
      stateStore,
      config: npsConfig,
      submissionStatus,
      accessToken,
      telemetryDisabled: () => env.telemetryDisabled,
      track: (_event, props) => {
        npsEvents.push({ ...props });
      },
      wallNow: () => clock.wall,
    });

    const surveyLedger = new SessionRatingLedger({
      telemetryDisabled: () => env.telemetryDisabled,
      now: () => clock.mono,
    });

    const surveyConfigFeed = new SurveyPopupConfigFeed({
      peek: () => ({
        ...DEFAULT_SURVEY_POPUP_PAYLOAD,
        probability: 1,
        min_time_before_feedback_ms: 0,
        min_user_turns_before_feedback: 1,
      }),
      isFresh: () => true,
      region: () => 'mainland-cn',
      now: () => clock.mono,
    });

    let npsSeq = 0;
    let surveySeq = 0;

    const createSessionCoordinator = (sessionId = env.sessionId, historyTurns = env.historyUserTurnCount) => {
      env.sessionId = sessionId;
      env.historyUserTurnCount = historyTurns;
      const survey = mountSessionRating({
        environment: () => ({ ...env }),
        config: surveyConfigFeed,
        cooldown: stateStore,
        ledger: surveyLedger,
        track: (_event, props) => {
          surveyEvents.push({ ...props });
        },
        now: () => clock.mono,
        wallNow: () => clock.wall,
        random: () => 0,
        appearanceId: () => `survey-${String(++surveySeq)}`,
      });
      const nps = new NpsSessionMount({
        environment: () => ({ ...env }),
        stateStore,
        config: npsConfig,
        submissionStatus,
        accessToken,
        ledger: npsLedger,
        now: () => clock.mono,
        wallNow: () => clock.wall,
        appearanceId: () => `nps-${String(++npsSeq)}`,
      });
      return new TailSurveyCoordinator({
        survey,
        nps,
        stateStore,
        wallNow: () => clock.wall,
      });
    };

    const runTurns = (
      coordinator: TailSurveyCoordinator,
      count: number,
      completed = true,
    ): void => {
      for (let i = 1; i <= count; i++) {
        coordinator.observe({ kind: 'turn-started', origin: USER_ORIGIN });
        coordinator.observe({
          kind: 'turn-ended',
          completed,
          turnId: `turn-${String(i)}`,
          requestId: `req-${String(i)}`,
        });
      }
    };

    return {
      env,
      stateStore,
      configClient,
      npsConfig,
      submissionStatus,
      npsLedger,
      surveyLedger,
      npsEvents,
      surveyEvents,
      createSessionCoordinator,
      runTurns,
    };
  }

  it('prioritizes NPS over session survey after 5 completed user turns and blocks survey for 24h', async () => {
    services.clientConfig('nps_survey', VALID_NPS_CONFIG);
    services.npsSubmissionStatus('nps_2027_q1', { submitted: false });

    const h = createHarness();
    const coord = h.createSessionCoordinator();
    h.runTurns(coord, 4, true);
    expect((await coord.evaluate())?.survey).toBe('session');
    // Reset survey cooldown effect to focus on NPS 5th-turn threshold
    h.stateStore.write(0);
    clock.wall += SHARED_CROSS_SURVEY_COOLDOWN_MS + 1_000;

    // An interrupted turn neither increments valid turn count nor arms evaluation
    h.runTurns(coord, 1, false);
    expect(await coord.evaluate()).toBeUndefined();

    // Completing the 5th valid turn triggers NPS
    h.runTurns(coord, 1, true);
    const offer = await coord.evaluate();
    expect(offer).toEqual({
      appearanceId: 'nps-1',
      survey: 'nps',
      activityId: 'nps_2027_q1',
      surveyUrl: VALID_NPS_CONFIG.survey_url,
      turnId: 'turn-1',
      linkText: VALID_NPS_CONFIG.link_text,
      subText: VALID_NPS_CONFIG.sub_text,
    });

    h.npsLedger.report('sess-1', { type: 'nps_shown', appearanceId: 'nps-1' });
    h.npsLedger.report('sess-1', { type: 'nps_dismiss', appearanceId: 'nps-1' });

    // Within 24h of NPS being shown, a new session does not show the regular survey either
    clock.wall += 3_600_000;
    const coord2 = h.createSessionCoordinator('sess-2', 0);
    h.runTurns(coord2, 6, true);
    expect(await coord2.evaluate()).toBeUndefined();

    // After 24h (still inside 7-day NPS cooldown), regular survey becomes eligible
    clock.wall += SHARED_CROSS_SURVEY_COOLDOWN_MS;
    const coord3 = h.createSessionCoordinator('sess-3', 0);
    h.runTurns(coord3, 5, true);
    const fallbackOffer = await coord3.evaluate();
    expect(fallbackOffer).toEqual({ appearanceId: 'survey-2', survey: 'session' });
    services.verify();
  });

  it('enforces cooldown time + cross-session turns, stops after 2 unsubmitted cooldowns, and resets for a new activity', async () => {
    services.clientConfig('nps_survey', VALID_NPS_CONFIG);
    services.npsSubmissionStatus('nps_2027_q1', { submitted: false });

    const h = createHarness();
    // 1st appearance & dismiss -> cooldown #1
    const c1 = h.createSessionCoordinator('s1', 0);
    h.runTurns(c1, 5, true);
    const first = await c1.evaluate();
    expect(first?.survey).toBe('nps');
    h.npsLedger.report('s1', { type: 'nps_shown', appearanceId: first!.appearanceId });
    h.npsLedger.report('s1', { type: 'nps_dismiss', appearanceId: first!.appearanceId });

    // 7 days pass, but cross-session valid turns since cooldown is only 3 (< 5) -> even in a resumed session with 10 history turns, NPS waits and falls back to survey
    clock.wall += DEFAULT_NPS_COOLDOWN_MS + 1_000;
    const c2 = h.createSessionCoordinator('s2', 10);
    h.runTurns(c2, 3, true);
    expect((await c2.evaluate())?.survey).toBe('session');
    // Clear the survey cooldown effect (100_000_000ms default global cooldown)
    clock.wall += 100_000_000 + 1_000;

    // Complete 2 more turns (total 5 valid turns since cooldown) -> 2nd NPS appearance!
    services.npsSubmissionStatus('nps_2027_q1', { submitted: false });
    const c3 = h.createSessionCoordinator('s3', 4);
    h.runTurns(c3, 2, true);
    const second = await c3.evaluate();
    expect(second?.survey).toBe('nps');
    h.npsLedger.report('s3', { type: 'nps_shown', appearanceId: second!.appearanceId });
    h.npsLedger.report('s3', { type: 'nps_abandon', appearanceId: second!.appearanceId });

    // After 2 consecutive cooldowns, nps_2027_q1 never appears again
    clock.wall += DEFAULT_NPS_COOLDOWN_MS + SHARED_CROSS_SURVEY_COOLDOWN_MS;
    const c4 = h.createSessionCoordinator('s4', 0);
    h.runTurns(c4, 6, true);
    expect((await c4.evaluate())?.survey).toBe('session');

    // A new campaign activity_id starts with a clean slate
    clock.wall += 100_000_000;
    services.clientConfig('nps_survey', {
      ...VALID_NPS_CONFIG,
      activity_id: 'nps_2027_q2',
    });
    services.npsSubmissionStatus('nps_2027_q2', { submitted: false });
    const c5 = h.createSessionCoordinator('s5', 0);
    h.runTurns(c5, 5, true);
    const nextCampaign = await c5.evaluate();
    expect(nextCampaign).toMatchObject({ survey: 'nps', activityId: 'nps_2027_q2' });
    services.verify();
  });

  it('throttles status checks, transitions to submitted, and reconciles clicked abandon as submitted', async () => {
    services.clientConfig('nps_survey', VALID_NPS_CONFIG);
    services.npsSubmissionStatus('nps_2027_q1', { submitted: false });

    const h = createHarness();
    const c1 = h.createSessionCoordinator('s1', 0);
    h.runTurns(c1, 5, true);
    const offer = await c1.evaluate();
    expect(offer?.survey).toBe('nps');
    h.npsLedger.report('s1', { type: 'nps_shown', appearanceId: offer!.appearanceId });
    h.npsLedger.report('s1', { type: 'nps_clicked', appearanceId: offer!.appearanceId });

    // Within 3s of the evaluation status check, checkStatus reuses the cached false result without a new HTTP call
    clock.wall += 1_000;
    expect(await h.npsLedger.checkStatus('s1', offer!.appearanceId)).toEqual({ status: 'open' });
    expect(services.requests('nps-submission-status')).toHaveLength(1);

    // User immediately sends a new message (nps_abandon) after completing the form in browser -> reconcile check marks submitted instead of cooldown
    services.npsSubmissionStatus('nps_2027_q1', { submitted: true });
    h.npsLedger.report('s1', { type: 'nps_abandon', appearanceId: offer!.appearanceId });
    await vi.waitFor(() => {
      expect(h.stateStore.readState().nps_activities['nps_2027_q1']).toEqual({
        submitted: true,
        valid_turns_since_cooldown: 0,
        consecutive_cooldowns: 0,
      });
    });
    services.verify();
  });

  it('withdraws an open unsubmitted NPS prompt when refreshed config disables the activity', async () => {
    services.clientConfig('nps_survey', VALID_NPS_CONFIG);
    services.npsSubmissionStatus('nps_2027_q1', { submitted: false });

    const h = createHarness();
    const c1 = h.createSessionCoordinator('s1', 0);
    h.runTurns(c1, 5, true);
    const offer = await c1.evaluate();
    expect(offer?.survey).toBe('nps');
    h.npsLedger.report('s1', { type: 'nps_shown', appearanceId: offer!.appearanceId });

    // Simulate config refresh turning enable -> false
    services.clientConfig('nps_survey', { enable: false });
    await h.npsConfig.refresh(ACCESS_TOKEN);

    expect(await h.npsLedger.checkStatus('s1', offer!.appearanceId)).toEqual({
      status: 'withdrawn',
    });
    expect(h.stateStore.readState().nps_activities['nps_2027_q1']).toBeUndefined();
    services.verify();
  });
});
