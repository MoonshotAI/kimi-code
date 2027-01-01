import { SHARED_CROSS_SURVEY_COOLDOWN_MS, type TailSurveyOffer } from '../common/nps';
import type { RatingOffer } from '../common/types';
import type { SharedSurveyStateStore } from './cooldown-store';
import type { SessionFact, SessionRatingMount } from './engine';
import type { NpsSessionMount } from './nps-engine';
import type { SurveyTurnRecovery } from './survey-turns';

export interface TailSurveyEvaluateOptions {
  readonly allowNps?: boolean;
  readonly allowSurvey?: boolean;
}

export interface TailSurveyCoordinatorDeps {
  readonly survey: SessionRatingMount;
  readonly nps?: NpsSessionMount;
  readonly stateStore: SharedSurveyStateStore;
  readonly wallNow?: () => number;
}

export class TailSurveyCoordinator {
  private evaluating = false;

  constructor(private readonly deps: TailSurveyCoordinatorDeps) {}

  observe(fact: SessionFact): void {
    this.deps.nps?.observe(fact);
    this.deps.survey.observe(fact);
  }

  recover(recovery: SurveyTurnRecovery): void {
    this.deps.nps?.recover(recovery);
    this.deps.survey.recover(recovery);
  }

  evaluateSurveySync(): RatingOffer | undefined {
    const state = this.deps.stateStore.readState();
    if (
      state.last_nps_shown_time !== undefined &&
      this.wallNow() - state.last_nps_shown_time < SHARED_CROSS_SURVEY_COOLDOWN_MS
    ) {
      this.deps.survey.consumePendingEvaluation();
      return undefined;
    }
    return this.deps.survey.evaluate();
  }

  async evaluate(options: TailSurveyEvaluateOptions = {}): Promise<TailSurveyOffer | undefined> {
    if (this.evaluating) return undefined;
    this.evaluating = true;
    try {
      const allowNps = options.allowNps !== false;
      const allowSurvey = options.allowSurvey !== false;
      if (this.deps.nps !== undefined) {
        if (allowNps) {
          const npsOffer = await this.deps.nps.evaluate();
          if (npsOffer !== undefined) {
            this.deps.survey.consumePendingEvaluation();
            return npsOffer;
          }
        } else {
          this.deps.nps.consumePendingEvaluation();
        }
      }
      if (!allowSurvey) {
        this.deps.survey.consumePendingEvaluation();
        return undefined;
      }
      return this.evaluateSurveySync();
    } finally {
      this.evaluating = false;
    }
  }

  end(): void {
    this.deps.nps?.end();
    this.deps.survey.end();
  }

  private wallNow(): number {
    return (this.deps.wallNow ?? Date.now)();
  }
}
