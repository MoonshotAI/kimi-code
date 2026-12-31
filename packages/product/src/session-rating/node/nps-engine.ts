import { randomUUID } from 'node:crypto';

import {
  NPS_MAX_CONSECUTIVE_COOLDOWNS,
  SHARED_CROSS_SURVEY_COOLDOWN_MS,
  type EnabledNpsSurveyConfig,
  type NpsOffer,
  type NpsReport,
  type NpsStatusCheckResult,
  type NpsSurveyConfig,
} from '../common/nps';
import type { RatingTrackContext } from '../common/types';
import type { SharedSurveyStateStore } from './cooldown-store';
import type { RatingEnvironment, SessionFact } from './engine';
import type { NpsSubmissionStatusClient } from './nps-kfc-client';
import { isSurveyTurnOrigin, type SurveyTurnRecovery } from './survey-turns';

export const NPS_SURVEY_EVENT_NAME = 'nps_survey';

export interface NpsEventProperties {
  readonly event_type: 'appeared' | 'clicked' | 'submitted' | 'dismissed' | 'abandoned';
  readonly appearance_id: string;
  readonly activity_id: string;
  readonly turn_id?: string;
}

export type NpsTracker = (
  event: typeof NPS_SURVEY_EVENT_NAME,
  properties: NpsEventProperties,
  context: RatingTrackContext,
) => void;

export interface NpsConfigSource {
  get(accessToken: string): Promise<NpsSurveyConfig | undefined>;
  peek?(now?: number): NpsSurveyConfig | undefined;
}

interface TrackedNpsAppearance {
  readonly appearanceId: string;
  readonly sessionId: string;
  readonly activityId: string;
  readonly turnId?: string;
  shown: boolean;
  clicked: boolean;
  settled: 'submitted' | 'dismissed' | 'abandoned' | 'withdrawn' | undefined;
}

export interface NpsAppearanceLedgerDeps {
  readonly stateStore: SharedSurveyStateStore;
  readonly config: NpsConfigSource;
  readonly submissionStatus: NpsSubmissionStatusClient;
  readonly accessToken: () => Promise<string | undefined>;
  readonly telemetryDisabled: () => boolean;
  readonly track?: NpsTracker;
  readonly wallNow?: () => number;
}

export class NpsAppearanceLedger {
  private readonly appearances = new Map<string, TrackedNpsAppearance>();

  constructor(private readonly deps: NpsAppearanceLedgerDeps) {}

  register(entry: {
    readonly appearanceId: string;
    readonly sessionId: string;
    readonly activityId: string;
    readonly turnId?: string;
  }): void {
    this.appearances.set(entry.appearanceId, {
      ...entry,
      shown: false,
      clicked: false,
      settled: undefined,
    });
  }

  hasShown(appearanceId: string): boolean {
    return this.appearances.get(appearanceId)?.shown === true;
  }

  report(sessionId: string, report: NpsReport): void {
    const entry = this.appearances.get(report.appearanceId);
    if (entry === undefined || (sessionId.length > 0 && entry.sessionId.length > 0 && entry.sessionId !== sessionId)) {
      return;
    }
    switch (report.type) {
      case 'nps_shown':
        if (entry.shown) return;
        entry.shown = true;
        try {
          this.deps.stateStore.writeNpsShown(this.wallNow());
        } catch {}
        this.emit(entry, 'appeared');
        return;
      case 'nps_clicked':
        if (!entry.shown || entry.settled !== undefined) return;
        if (!entry.clicked) {
          entry.clicked = true;
          this.emit(entry, 'clicked');
        }
        return;
      case 'nps_dismiss':
        this.dismiss(entry);
        return;
      case 'nps_abandon':
        void this.abandon(entry);
        return;
    }
  }

  async checkStatus(sessionId: string, appearanceId: string): Promise<NpsStatusCheckResult> {
    const entry = this.appearances.get(appearanceId);
    if (
      entry === undefined ||
      (sessionId.length > 0 && entry.sessionId.length > 0 && entry.sessionId !== sessionId)
    ) {
      return { status: 'withdrawn' };
    }
    if (entry.settled === 'submitted') return { status: 'submitted' };
    if (entry.settled !== undefined) return { status: 'withdrawn' };

    const persisted = this.deps.stateStore.readState().nps_activities[entry.activityId];
    if (persisted?.submitted === true) {
      entry.settled = 'submitted';
      return { status: 'submitted' };
    }

    const token = await this.deps.accessToken().catch(() => undefined);
    if (token === undefined || token.trim().length === 0) {
      return { status: 'open' };
    }

    const cachedConfig = this.deps.config.peek?.(this.wallNow());
    if (cachedConfig !== undefined) {
      if (!cachedConfig.enable || cachedConfig.activity_id !== entry.activityId) {
        entry.settled = 'withdrawn';
        return { status: 'withdrawn' };
      }
    } else {
      const latestConfig = await this.deps.config.get(token).catch(() => undefined);
      if (latestConfig !== undefined && (!latestConfig.enable || latestConfig.activity_id !== entry.activityId)) {
        entry.settled = 'withdrawn';
        return { status: 'withdrawn' };
      }
    }

    const status = await this.deps.submissionStatus
      .check(entry.activityId, token, { throttle: true })
      .catch(() => undefined);
    if (entry.settled !== undefined && entry.settled !== 'submitted') {
      return { status: 'withdrawn' };
    }
    if (status?.submitted === true) {
      entry.settled = 'submitted';
      try {
        this.deps.stateStore.markNpsSubmitted(entry.activityId);
      } catch {}
      this.emit(entry, 'submitted');
      return { status: 'submitted' };
    }
    return { status: 'open' };
  }

  clear(): void {
    this.appearances.clear();
  }

  private dismiss(entry: TrackedNpsAppearance): void {
    if (!entry.shown || entry.settled !== undefined) return;
    const persisted = this.deps.stateStore.readState().nps_activities[entry.activityId];
    if (persisted?.submitted === true) {
      entry.settled = 'submitted';
      return;
    }
    entry.settled = 'dismissed';
    try {
      this.deps.stateStore.enterNpsCooldown(entry.activityId, this.wallNow());
    } catch {}
    this.emit(entry, 'dismissed');
  }

  private async abandon(entry: TrackedNpsAppearance): Promise<void> {
    if (!entry.shown || entry.settled !== undefined) return;
    const persisted = this.deps.stateStore.readState().nps_activities[entry.activityId];
    if (persisted?.submitted === true) {
      entry.settled = 'submitted';
      return;
    }
    if (entry.clicked) {
      entry.settled = 'abandoned';
      const token = await this.deps.accessToken().catch(() => undefined);
      const status =
        token === undefined
          ? undefined
          : await this.deps.submissionStatus
              .check(entry.activityId, token, { throttle: false })
              .catch(() => undefined);
      if (status?.submitted === true) {
        entry.settled = 'submitted';
        try {
          this.deps.stateStore.markNpsSubmitted(entry.activityId);
        } catch {}
        this.emit(entry, 'submitted');
        return;
      }
      try {
        this.deps.stateStore.enterNpsCooldown(entry.activityId, this.wallNow());
      } catch {}
      this.emit(entry, 'abandoned');
      return;
    }
    entry.settled = 'abandoned';
    try {
      this.deps.stateStore.enterNpsCooldown(entry.activityId, this.wallNow());
    } catch {}
    this.emit(entry, 'abandoned');
  }

  private emit(
    entry: TrackedNpsAppearance,
    eventType: 'appeared' | 'clicked' | 'submitted' | 'dismissed' | 'abandoned',
  ): void {
    if (this.deps.telemetryDisabled() || this.deps.track === undefined) return;
    this.deps.track(
      NPS_SURVEY_EVENT_NAME,
      {
        event_type: eventType,
        appearance_id: entry.appearanceId,
        activity_id: entry.activityId,
        ...(entry.turnId === undefined ? {} : { turn_id: entry.turnId }),
      },
      { sessionId: entry.sessionId },
    );
  }

  private wallNow(): number {
    return (this.deps.wallNow ?? Date.now)();
  }
}

export interface NpsSessionMountDeps {
  readonly environment: () => RatingEnvironment;
  readonly stateStore: SharedSurveyStateStore;
  readonly config: NpsConfigSource;
  readonly submissionStatus: NpsSubmissionStatusClient;
  readonly accessToken: () => Promise<string | undefined>;
  readonly ledger: NpsAppearanceLedger;
  readonly now?: () => number;
  readonly wallNow?: () => number;
  readonly appearanceId?: () => string;
}

const SESSION_NPS_IDLE_MS = 2000;

export class NpsSessionMount {
  private ended = false;
  private currentTurnUserOrigin: boolean | undefined;
  private turnInProgress = false;
  private evaluationPending = false;
  private pendingTurnId: string | undefined;
  private idleSince: number | undefined;
  private userTurnsSinceMount = 0;
  private recoveredUserTurns = 0;
  private readonly offeredAppearanceIds = new Set<string>();

  constructor(private readonly deps: NpsSessionMountDeps) {}

  observe(fact: SessionFact): void {
    if (this.ended) return;
    switch (fact.kind) {
      case 'turn-started': {
        const userOrigin = isSurveyTurnOrigin(fact.origin) === true;
        if (this.slotElapsed()) this.evaluationPending = false;
        this.currentTurnUserOrigin = userOrigin;
        this.turnInProgress = true;
        this.idleSince = undefined;
        if (userOrigin) {
          this.evaluationPending = false;
          this.pendingTurnId = undefined;
        }
        return;
      }
      case 'turn-ended': {
        const userOrigin = this.currentTurnUserOrigin === true;
        this.currentTurnUserOrigin = undefined;
        this.turnInProgress = false;
        if (fact.completed === false) {
          this.evaluationPending = false;
          this.pendingTurnId = undefined;
          this.idleSince = undefined;
          return;
        }
        if (userOrigin) {
          this.userTurnsSinceMount += 1;
          this.evaluationPending = true;
          this.pendingTurnId = fact.turnId;
          try {
            this.deps.stateStore.recordValidUserTurn();
          } catch {}
        }
        if (this.evaluationPending) this.idleSince = this.now();
        return;
      }
      case 'tool-call-started':
      case 'tool-call-ended':
      case 'subagent-spawned':
      case 'compaction-completed':
        return;
    }
  }

  recover(recovery: SurveyTurnRecovery): void {
    if (this.ended || this.turnInProgress || this.evaluationPending || this.userTurnsSinceMount > 0) {
      return;
    }
    this.recoveredUserTurns = recovery.userTurnCount;
    this.userTurnsSinceMount = recovery.userTurnCount;
    if (isSurveyTurnOrigin(recovery.origin) !== true) return;
    this.evaluationPending = true;
    this.idleSince =
      recovery.endedAt === undefined
        ? this.now()
        : this.now() - Math.max(0, this.wallNow() - recovery.endedAt);
  }

  consumePendingEvaluation(): void {
    this.evaluationPending = false;
    this.pendingTurnId = undefined;
  }

  async evaluate(): Promise<NpsOffer | undefined> {
    if (
      this.ended ||
      !this.evaluationPending ||
      this.turnInProgress ||
      this.hasShownThisMount()
    ) {
      return undefined;
    }
    const turnId = this.pendingTurnId;
    this.evaluationPending = false;
    try {
      const env = this.deps.environment();
      if (env.busy || env.ratingDisabled || env.telemetryDisabled) return undefined;

      const token = (await this.deps.accessToken())?.trim();
      if (token === undefined || token.length === 0) return undefined;
      if (this.ended || this.turnInProgress) return undefined;

      const rawConfig = await this.deps.config.get(token);
      if (rawConfig === undefined || !rawConfig.enable) return undefined;
      if (this.ended || this.turnInProgress) return undefined;

      if (!this.passesLocalGates(rawConfig, env)) return undefined;

      const status = await this.deps.submissionStatus.check(rawConfig.activity_id, token, {
        throttle: false,
      });
      if (status === undefined || this.ended || this.turnInProgress) return undefined;
      if (status.submitted) {
        try {
          this.deps.stateStore.markNpsSubmitted(rawConfig.activity_id);
        } catch {}
        return undefined;
      }

      const freshEnv = this.deps.environment();
      if (freshEnv.busy || freshEnv.ratingDisabled || freshEnv.telemetryDisabled) return undefined;
      if (!this.passesLocalGates(rawConfig, freshEnv)) return undefined;

      const appearanceId = (this.deps.appearanceId ?? randomUUID)();
      this.offeredAppearanceIds.add(appearanceId);
      this.pendingTurnId = undefined;
      this.deps.ledger.register({
        appearanceId,
        sessionId: freshEnv.sessionId,
        activityId: rawConfig.activity_id,
        ...(turnId === undefined ? {} : { turnId }),
      });
      return {
        appearanceId,
        survey: 'nps',
        activityId: rawConfig.activity_id,
        surveyUrl: rawConfig.survey_url,
        ...(turnId === undefined ? {} : { turnId }),
        linkText: rawConfig.link_text,
        subText: rawConfig.sub_text,
      };
    } catch {
      return undefined;
    }
  }

  end(): void {
    this.ended = true;
    this.evaluationPending = false;
  }

  private passesLocalGates(config: EnabledNpsSurveyConfig, env: RatingEnvironment): boolean {
    const totalSessionTurns =
      (env.historyUserTurnCount ?? 0) + this.userTurnsSinceMount - this.recoveredUserTurns;
    if (totalSessionTurns < config.min_user_turns) return false;

    const now = this.wallNow();
    const state = this.deps.stateStore.readState();
    if (
      state.last_survey_shown_time !== undefined &&
      now - state.last_survey_shown_time < SHARED_CROSS_SURVEY_COOLDOWN_MS
    ) {
      return false;
    }
    if (
      state.last_nps_shown_time !== undefined &&
      now - state.last_nps_shown_time < SHARED_CROSS_SURVEY_COOLDOWN_MS
    ) {
      return false;
    }

    const activity = state.nps_activities[config.activity_id];
    if (activity === undefined) return true;
    if (activity.submitted) return false;
    if (activity.consecutive_cooldowns >= NPS_MAX_CONSECUTIVE_COOLDOWNS) return false;
    if (activity.cooldown_started_at !== undefined) {
      if (now - activity.cooldown_started_at < config.cooldown_ms) return false;
      if (activity.valid_turns_since_cooldown < config.min_user_turns) return false;
    }
    return true;
  }

  private hasShownThisMount(): boolean {
    for (const id of this.offeredAppearanceIds) {
      if (this.deps.ledger.hasShown(id)) return true;
    }
    return false;
  }

  private slotElapsed(): boolean {
    return (
      this.evaluationPending &&
      this.idleSince !== undefined &&
      this.now() - this.idleSince >= SESSION_NPS_IDLE_MS
    );
  }

  private now(): number {
    return (this.deps.now ?? (() => performance.now()))();
  }

  private wallNow(): number {
    return (this.deps.wallNow ?? Date.now)();
  }
}
