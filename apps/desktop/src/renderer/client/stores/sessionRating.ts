import { buildNpsSurveyUrl } from '@moonshot-ai/kimi-code-product/session-rating';
import { ref, watch } from 'vue';
import { defineStore } from 'pinia';
import { getClientApi } from '../client/api';
import { createNpsReturnStatusSync } from '../composables/useSessionRatingNps';
import type {
  AppNpsStatusValue,
  AppSessionRatingEvaluateOptions,
  AppSessionRatingReport,
  AppSessionRatingResponse,
  AppSessionRatingView,
} from '../../core/api';
import type { SessionRatingBinding } from '../contracts';
import { approvalsStore } from './approvals';
import { connectionStore } from './connection';
import { clientPinia } from './pinia';
import { promptStore } from './prompt';
import { sessionsStore } from './sessions';

export const SESSION_RATING_EVALUATION_DELAY_MS = 2000;
export const SESSION_RATING_EVALUATION_TIMEOUT_MS = 10_000;
export const SESSION_RATING_UNDO_WINDOW_MS = 3000;
export const SESSION_RATING_THANKS_VISIBLE_MS = 1600;

const CLOSED_VIEW: AppSessionRatingView = { phase: 'closed' };

export interface SessionRatingOptions {
  readonly canPrompt?: (sessionId: string) => boolean;
  readonly canPromptNps?: (sessionId: string, turnId: string) => boolean;
  readonly openExternal?: (url: string) => void;
}

interface Evaluation {
  readonly turnId: string;
  readonly isUserWatching: () => boolean;
  timer: ReturnType<typeof setTimeout>;
  deadline: number;
}

interface Display {
  view: Exclude<AppSessionRatingView, { phase: 'closed' }>;
  readonly turnId: string;
  readonly isUserWatching: () => boolean;
  shown: boolean;
  clicked?: boolean;
}

export const useSessionRatingStore = defineStore('kimi.sessionRating', () => {
  const enabled = ref(false);
  const displays = ref<Record<string, Display>>({});
  const evaluations = new Map<string, Evaluation>();
  const latestTurnBySession = new Map<string, string>();
  const settledWhileRowActive = new Set<string>();
  const phaseTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let canPrompt: (sessionId: string) => boolean = () => true;
  let canPromptNps: ((sessionId: string, turnId: string) => boolean) | undefined;
  let openExternal: (url: string) => void = (url) => {
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      window.open(url, '_blank', 'noopener');
    }
  };
  let removeWindowListeners: (() => void) | undefined;

  const npsStatusSync = createNpsReturnStatusSync({
    activeTargets: () => {
      if (!enabled.value || !connectionStore().connected) return [];
      const targets: Array<{ sessionId: string; appearanceId: string }> = [];
      for (const [sessionId, display] of Object.entries(displays.value)) {
        if (
          display.view.survey === 'nps' &&
          display.view.phase === 'open' &&
          display.shown &&
          display.clicked === true
        ) {
          targets.push({ sessionId, appearanceId: display.view.appearanceId });
        }
      }
      return targets;
    },
    applyStatus: applyNpsStatus,
  });

  watch(
    () => enabled.value ? sessionsStore().sessions.map((s) => `${s.id}:${String(s.mainTurnActive === true)}`).join(',') : '',
    () => {
      for (const sessionId of settledWhileRowActive) {
        if (sessionsStore().sessions.find((s) => s.id === sessionId)?.mainTurnActive !== true) {
          settledWhileRowActive.delete(sessionId);
        }
      }
    },
    { flush: 'sync' },
  );

  watch(
    () => enabled.value ? [...new Set([
      ...sessionsStore().sessions.flatMap((session) => (session.mainTurnActive === true ? [session.id] : [])),
      ...Object.keys(promptStore().inFlightBySession),
      ...Object.keys(promptStore().queuedBySession),
    ])].filter(sessionBusy) : [],
    (sessionIds) => {
      for (const sessionId of sessionIds) displace(sessionId);
    },
    { flush: 'sync' },
  );

  watch(
    () => enabled.value ? sessionsStore().activeSessionId : undefined,
    (_current, previous) => {
      if (previous === undefined) return;
      cancelEvaluation(previous);
      const prevDisplay = displays.value[previous];
      if (prevDisplay === undefined) return;
      if (!prevDisplay.shown) {
        drop(previous);
      } else if (prevDisplay.view.survey === 'nps') {
        displace(previous);
      }
    },
    { flush: 'sync' },
  );

  watch(
    () => enabled.value && connectionStore().connected,
    (connected) => {
      if (!connected) cancelAllEvaluations();
    },
    { flush: 'sync' },
  );

  function enable(options: SessionRatingOptions = {}): void {
    canPrompt = options.canPrompt ?? (() => true);
    canPromptNps = options.canPromptNps;
    if (options.openExternal !== undefined) openExternal = options.openExternal;
    enabled.value = true;
    if (removeWindowListeners !== undefined || typeof window === 'undefined') return;
    const onFocus = () => {
      npsStatusSync.sync();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') {
        cancelAllEvaluations();
      } else {
        npsStatusSync.sync();
      }
    };
    window.addEventListener('blur', cancelAllEvaluations);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    removeWindowListeners = () => {
      window.removeEventListener('blur', cancelAllEvaluations);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }

  function viewOf(sessionId: string): AppSessionRatingView {
    if (sessionBusy(sessionId)) return CLOSED_VIEW;
    return displays.value[sessionId]?.view ?? CLOSED_VIEW;
  }

  function observeTurn(sessionId: string, turnId: string | undefined, running: boolean): void {
    if (!enabled.value) return;
    if (running) {
      settledWhileRowActive.delete(sessionId);
    } else if (
      turnId !== undefined &&
      sessionsStore().sessions.find((session) => session.id === sessionId)?.mainTurnActive === true
    ) {
      settledWhileRowActive.add(sessionId);
    }
    if (running || latestTurnBySession.get(sessionId) !== turnId) displace(sessionId);
    if (turnId === undefined) latestTurnBySession.delete(sessionId);
    else latestTurnBySession.set(sessionId, turnId);
  }

  function noteMainTurnEnded(sessionId: string, turnId: string, isUserWatching: () => boolean): void {
    if (!enabled.value || latestTurnBySession.get(sessionId) !== turnId) return;
    if (evaluations.get(sessionId)?.turnId === turnId) return;
    cancelEvaluation(sessionId);
    const evaluation: Evaluation = {
      turnId,
      isUserWatching,
      deadline: Infinity,
      timer: setTimeout(() => {
        if (evaluations.get(sessionId) !== evaluation) return;
        const allow = allowedSurveys(sessionId, evaluation);
        if (allow === undefined || viewOf(sessionId).phase !== 'closed') {
          cancelEvaluation(sessionId);
          return;
        }
        evaluation.deadline = Date.now() + SESSION_RATING_EVALUATION_TIMEOUT_MS;
        evaluation.timer = setTimeout(() => {
          if (evaluations.get(sessionId) === evaluation) cancelEvaluation(sessionId);
        }, SESSION_RATING_EVALUATION_TIMEOUT_MS);
        void evaluate(sessionId, evaluation, allow);
      }, SESSION_RATING_EVALUATION_DELAY_MS),
    };
    evaluations.set(sessionId, evaluation);
  }

  async function evaluate(
    sessionId: string,
    evaluation: Evaluation,
    initialAllow: Required<AppSessionRatingEvaluateOptions>,
  ): Promise<void> {
    try {
      const api = getClientApi();
      const options =
        initialAllow.allowNps && initialAllow.allowSurvey ? undefined : initialAllow;
      const offer =
        options === undefined
          ? await api.evaluateSessionRating(sessionId, evaluation.turnId)
          : await api.evaluateSessionRating(sessionId, evaluation.turnId, options);
      if (evaluations.get(sessionId) !== evaluation) return;
      if (offer === null || Date.now() >= evaluation.deadline) return;
      const currentAllow = allowedSurveys(sessionId, evaluation);
      if (currentAllow === undefined) return;
      if (offer.survey === 'nps' ? !currentAllow.allowNps : !currentAllow.allowSurvey) return;
      if (viewOf(sessionId).phase !== 'closed') return;
      displays.value[sessionId] = {
        turnId: evaluation.turnId,
        isUserWatching: evaluation.isUserWatching,
        shown: false,
        view: { phase: 'open', ...offer },
      };
    } catch {
      return;
    } finally {
      if (evaluations.get(sessionId) === evaluation) cancelEvaluation(sessionId);
    }
  }

  function shown(sessionId: string, appearanceId: string): void {
    const display = displays.value[sessionId];
    if (display === undefined || display.shown || display.view.appearanceId !== appearanceId) return;
    const allow = allowedSurveys(sessionId, display);
    const permitted =
      allow !== undefined &&
      (display.view.survey === 'nps' ? allow.allowNps : allow.allowSurvey);
    if (!permitted) {
      drop(sessionId);
      return;
    }
    display.shown = true;
    report(sessionId, {
      op: display.view.survey === 'nps' ? 'nps_shown' : 'shown',
      appearanceId,
    });
  }

  function select(sessionId: string, appearanceId: string, response: AppSessionRatingResponse): void {
    const display = displays.value[sessionId];
    if (
      display === undefined ||
      display.view.survey === 'nps' ||
      display.view.phase !== 'open' ||
      display.view.appearanceId !== appearanceId
    ) {
      return;
    }
    const view = display.view;
    display.shown = true;
    display.view = { ...view, phase: 'pending', response };
    schedulePhase(sessionId, SESSION_RATING_UNDO_WINDOW_MS, () => {
      display.view = { ...view, phase: 'thanks', response };
      report(sessionId, { op: 'respond', appearanceId, response });
      schedulePhase(sessionId, SESSION_RATING_THANKS_VISIBLE_MS, () => drop(sessionId));
    });
  }

  function undo(sessionId: string, appearanceId: string): void {
    const display = displays.value[sessionId];
    if (
      display === undefined ||
      display.view.survey === 'nps' ||
      display.view.phase !== 'pending' ||
      display.view.appearanceId !== appearanceId
    ) {
      return;
    }
    clearPhaseTimer(sessionId);
    display.view = { phase: 'open', appearanceId, survey: display.view.survey };
  }

  function openNpsLink(sessionId: string, appearanceId: string): void {
    const display = displays.value[sessionId];
    if (
      display === undefined ||
      display.view.survey !== 'nps' ||
      display.view.phase !== 'open' ||
      display.view.appearanceId !== appearanceId
    ) {
      return;
    }
    const targetUrl = buildNpsSurveyUrl(display.view.surveyUrl, {
      source: 'desktop_card',
      sessionId,
      turnId: display.view.turnId ?? display.turnId,
    });
    if (targetUrl === undefined) return;
    display.shown = true;
    display.clicked = true;
    openExternal(targetUrl);
    report(sessionId, { op: 'nps_clicked', appearanceId });
  }

  function dismissNps(sessionId: string, appearanceId: string): void {
    const display = displays.value[sessionId];
    if (
      display === undefined ||
      display.view.survey !== 'nps' ||
      display.view.appearanceId !== appearanceId
    ) {
      return;
    }
    const wasOpenAndShown = display.view.phase === 'open' && display.shown;
    drop(sessionId);
    if (wasOpenAndShown) {
      report(sessionId, { op: 'nps_dismiss', appearanceId });
    }
  }

  function applyNpsStatus(
    sessionId: string,
    appearanceId: string,
    status: AppNpsStatusValue,
  ): void {
    const current = displays.value[sessionId];
    if (
      current === undefined ||
      current.view.survey !== 'nps' ||
      current.view.appearanceId !== appearanceId ||
      current.view.phase !== 'open'
    ) {
      return;
    }
    if (status === 'submitted') {
      current.view = { ...current.view, phase: 'thanks' };
    } else if (status === 'withdrawn') {
      drop(sessionId);
    }
  }

  function displace(sessionId: string): void {
    cancelEvaluation(sessionId);
    const display = displays.value[sessionId];
    const view = display?.view;
    drop(sessionId);
    if (view === undefined) return;
    if (view.survey === 'nps') {
      if (view.phase === 'open' && display?.shown === true) {
        report(sessionId, { op: 'nps_abandon', appearanceId: view.appearanceId });
      }
      return;
    }
    if (view.phase === 'pending') {
      report(sessionId, { op: 'respond', appearanceId: view.appearanceId, response: view.response });
    } else if (view.phase === 'open' && display?.shown === true) {
      report(sessionId, { op: 'abandon', appearanceId: view.appearanceId });
    }
  }

  function endSession(sessionId: string): void {
    displace(sessionId);
    latestTurnBySession.delete(sessionId);
  }

  function report(sessionId: string, action: AppSessionRatingReport): void {
    void getClientApi().reportSessionRating(sessionId, action).catch(() => undefined);
  }

  function baseCanDisplay(sessionId: string, context: Pick<Evaluation, 'turnId' | 'isUserWatching'>): boolean {
    return (
      enabled.value &&
      connectionStore().connected &&
      latestTurnBySession.get(sessionId) === context.turnId &&
      context.isUserWatching() &&
      !sessionBusy(sessionId) &&
      !awaitingUser(sessionId)
    );
  }

  function allowedSurveys(
    sessionId: string,
    context: Pick<Evaluation, 'turnId' | 'isUserWatching'>,
  ): Required<AppSessionRatingEvaluateOptions> | undefined {
    if (!baseCanDisplay(sessionId, context)) return undefined;
    const allowSurvey = canPrompt(sessionId);
    const allowNps =
      canPromptNps === undefined ? allowSurvey : canPromptNps(sessionId, context.turnId);
    if (!allowNps && !allowSurvey) return undefined;
    return { allowNps, allowSurvey };
  }

  function drop(sessionId: string): void {
    clearPhaseTimer(sessionId);
    delete displays.value[sessionId];
  }

  function sessionBusy(sessionId: string): boolean {
    const prompts = promptStore();
    const rowActive =
      sessionsStore().sessions.find((session) => session.id === sessionId)?.mainTurnActive === true &&
      !settledWhileRowActive.has(sessionId);
    return rowActive ||
      prompts.inFlightBySession[sessionId] === true ||
      (prompts.queuedBySession[sessionId]?.length ?? 0) > 0;
  }

  function awaitingUser(sessionId: string): boolean {
    const interactions = approvalsStore();
    return (interactions.approvalsBySession[sessionId]?.length ?? 0) > 0 ||
      (interactions.questionsBySession[sessionId]?.length ?? 0) > 0;
  }

  function schedulePhase(sessionId: string, ms: number, fn: () => void): void {
    clearPhaseTimer(sessionId);
    phaseTimers.set(sessionId, setTimeout(() => {
      phaseTimers.delete(sessionId);
      fn();
    }, ms));
  }

  function clearPhaseTimer(sessionId: string): void {
    const timer = phaseTimers.get(sessionId);
    if (timer !== undefined) clearTimeout(timer);
    phaseTimers.delete(sessionId);
  }

  function cancelEvaluation(sessionId: string): void {
    const evaluation = evaluations.get(sessionId);
    if (evaluation !== undefined) clearTimeout(evaluation.timer);
    evaluations.delete(sessionId);
  }

  function cancelAllEvaluations(): void {
    for (const sessionId of evaluations.keys()) cancelEvaluation(sessionId);
    for (const [sessionId, display] of Object.entries(displays.value)) {
      if (!display.shown) drop(sessionId);
    }
  }

  function $reset(): void {
    cancelAllEvaluations();
    npsStatusSync.reset();
    for (const timer of phaseTimers.values()) clearTimeout(timer);
    phaseTimers.clear();
    displays.value = {};
    latestTurnBySession.clear();
    settledWhileRowActive.clear();
    enabled.value = false;
    canPrompt = () => true;
    canPromptNps = undefined;
    openExternal = (url) => {
      if (typeof window !== 'undefined' && typeof window.open === 'function') {
        window.open(url, '_blank', 'noopener');
      }
    };
    removeWindowListeners?.();
    removeWindowListeners = undefined;
  }

  return {
    enabled,
    displays,
    enable,
    viewOf,
    observeTurn,
    noteMainTurnEnded,
    shown,
    select,
    undo,
    openNpsLink,
    dismissNps,
    applyNpsStatus,
    endSession,
    $reset,
  };
});

export function sessionRatingStore() {
  return useSessionRatingStore(clientPinia);
}

export function enableSessionRating(options: SessionRatingOptions = {}): SessionRatingBinding {
  const store = sessionRatingStore();
  store.enable(options);
  return {
    view: (sessionId) => store.viewOf(sessionId),
    shown: (sessionId, appearanceId) => store.shown(sessionId, appearanceId),
    select: (sessionId, appearanceId, response) => store.select(sessionId, appearanceId, response),
    undo: (sessionId, appearanceId) => store.undo(sessionId, appearanceId),
    openNpsLink: (sessionId, appearanceId) => store.openNpsLink(sessionId, appearanceId),
    dismissNps: (sessionId, appearanceId) => store.dismissNps(sessionId, appearanceId),
  };
}
