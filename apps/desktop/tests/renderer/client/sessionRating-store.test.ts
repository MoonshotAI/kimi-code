import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DaemonKimiWebApi,
  type AppNpsSurveyOffer,
  type AppSession,
  type AppSessionRatingOffer,
  type KimiWebApi,
} from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { approvalsStore } from '../../../src/renderer/client/stores/approvals';
import { connectionStore } from '../../../src/renderer/client/stores/connection';
import { promptStore } from '../../../src/renderer/client/stores/prompt';
import { sessionRatingStore } from '../../../src/renderer/client/stores/sessionRating';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';

const SESSION = 'session_a';
const OFFER: AppSessionRatingOffer = { appearanceId: 'appearance_1', survey: 'session' };
const OPEN = { phase: 'open', ...OFFER };
const evaluate = vi.fn<KimiWebApi['evaluateSessionRating']>();
const report = vi.fn<KimiWebApi['reportSessionRating']>();
const checkNpsStatus = vi.fn<KimiWebApi['checkSessionNpsStatus']>();
let blocked = false;

function watching(): boolean {
  return sessionsStore().activeSessionId === SESSION;
}

function finishTurn(turnId = 't1', isUserWatching = watching): void {
  const store = sessionRatingStore();
  store.observeTurn(SESSION, turnId, false);
  store.noteMainTurnEnded(SESSION, turnId, isUserWatching);
}

async function open(): Promise<void> {
  finishTurn();
  await vi.advanceTimersByTimeAsync(2000);
  sessionRatingStore().shown(SESSION, OFFER.appearanceId);
  expect(sessionRatingStore().viewOf(SESSION)).toEqual(OPEN);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  sessionRatingStore().$reset();
  evaluate.mockReset().mockResolvedValue(OFFER);
  report.mockReset().mockResolvedValue(undefined);
  checkNpsStatus.mockReset().mockResolvedValue('open');
  const api = new DaemonKimiWebApi({
    origin: 'http://example.test',
    identity: { clientId: 'test', clientName: 'test', clientVersion: '0.0.0', clientUiMode: 'test' },
  });
  vi.spyOn(api, 'evaluateSessionRating').mockImplementation(evaluate);
  vi.spyOn(api, 'reportSessionRating').mockImplementation(report);
  vi.spyOn(api, 'checkSessionNpsStatus').mockImplementation(checkNpsStatus);
  initClientApi(createFakeKimiWebApi(api as never));
  setKimiClientDeps({ t: (key) => key });
  promptStore().inFlightBySession = {};
  promptStore().queuedBySession = {};
  approvalsStore().approvalsBySession = {};
  approvalsStore().questionsBySession = {};
  sessionsStore().setActiveSessionId(SESSION);
  connectionStore().markConnected();
  blocked = false;
  sessionRatingStore().enable({ canPrompt: () => !blocked });
});

afterEach(() => {
  sessionRatingStore().$reset();
  resetClientApi();
  resetKimiClientDeps();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const vetoes: [string, () => void][] = [
  ['approval', () => {
    approvalsStore().approvalsBySession[SESSION] = [{
      approvalId: 'approval-1', sessionId: SESSION, toolCallId: 'call-1', toolName: 'Shell',
      action: 'run', display: null,
    }];
  }],
  ['question', () => {
    approvalsStore().questionsBySession[SESSION] = [{
      questionId: 'question-1', sessionId: SESSION, questions: [],
    }];
  }],
  ['popup', () => { blocked = true; }],
  ['sending', () => { promptStore().inFlightBySession[SESSION] = true; }],
  ['queued prompt', () => {
    promptStore().queuedBySession[SESSION] = [{ text: 'next', attachments: [], skills: [], permissionMode: undefined }];
  }],
  ['disconnected', () => { connectionStore().markDisconnected(); }],
  ['another session', () => { sessionsStore().setActiveSessionId('session_b'); }],
];

describe('session rating evaluation', () => {
  it('evaluates the completed turn after two seconds and reports only after mounting', async () => {
    finishTurn();
    await vi.advanceTimersByTimeAsync(1999);
    expect(evaluate.mock.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(evaluate.mock.calls).toEqual([[SESSION, 't1']]);
    expect(sessionRatingStore().viewOf(SESSION)).toEqual(OPEN);
    expect(report.mock.calls).toEqual([]);
    sessionRatingStore().shown(SESSION, OFFER.appearanceId);
    sessionRatingStore().shown(SESSION, OFFER.appearanceId);
    expect(report.mock.calls).toEqual([[SESSION, { op: 'shown', appearanceId: 'appearance_1' }]]);
  });

  it.each(vetoes)('does not evaluate while blocked by %s', async (_name, veto) => {
    veto();
    finishTurn();
    await vi.advanceTimersByTimeAsync(2000);
    expect(evaluate.mock.calls).toEqual([]);
    expect(sessionRatingStore().viewOf(SESSION)).toEqual({ phase: 'closed' });
  });

  it.each(vetoes)('rechecks %s when the evaluation finishes', async (_name, veto) => {
    const pending = Promise.withResolvers<AppSessionRatingOffer | null>();
    evaluate.mockReturnValueOnce(pending.promise);
    finishTurn();
    await vi.advanceTimersByTimeAsync(2000);
    veto();
    pending.resolve(OFFER);
    await vi.advanceTimersByTimeAsync(0);
    expect(evaluate.mock.calls).toEqual([[SESSION, 't1']]);
    expect(sessionRatingStore().viewOf(SESSION)).toEqual({ phase: 'closed' });
    expect(report.mock.calls).toEqual([]);
  });

  it('ignores an evaluation that takes 100 seconds without inventing abandonment', async () => {
    const pending = Promise.withResolvers<AppSessionRatingOffer | null>();
    evaluate.mockReturnValueOnce(pending.promise);
    finishTurn();
    await vi.advanceTimersByTimeAsync(102_000);
    pending.resolve(OFFER);
    await vi.advanceTimersByTimeAsync(0);
    expect(sessionRatingStore().viewOf(SESSION)).toEqual({ phase: 'closed' });
    expect(report.mock.calls).toEqual([]);
    finishTurn('t2');
    await vi.advanceTimersByTimeAsync(2000);
    expect(sessionRatingStore().viewOf(SESSION)).toEqual(OPEN);
  });

  it.each([
    ['switch away and back', () => {
      sessionsStore().setActiveSessionId('session_b');
      sessionsStore().setActiveSessionId(SESSION);
    }],
    ['session reload', () => sessionRatingStore().endSession(SESSION)],
    ['reset and re-enable', () => {
      sessionRatingStore().$reset();
      sessionRatingStore().enable();
    }],
    ['turn that starts and ends before the response', () => {
      const row = { id: SESSION, mainTurnActive: true } as AppSession;
      sessionsStore().setSessions([row]);
      sessionsStore().setSessions([{ ...row, mainTurnActive: false }]);
    }],
    ['disconnect and reconnect', () => {
      connectionStore().markDisconnected();
      connectionStore().markConnected();
    }],
  ] satisfies [string, () => void][])('does not reuse a request after %s', async (_name, invalidate) => {
    const old = Promise.withResolvers<AppSessionRatingOffer | null>();
    const current = Promise.withResolvers<AppSessionRatingOffer | null>();
    evaluate.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    finishTurn();
    await vi.advanceTimersByTimeAsync(2000);
    invalidate();
    finishTurn('t2');
    await vi.advanceTimersByTimeAsync(2000);
    current.resolve({ appearanceId: 'new', survey: 'long_context' });
    await vi.advanceTimersByTimeAsync(0);
    old.resolve(OFFER);
    await vi.advanceTimersByTimeAsync(0);
    expect(sessionRatingStore().viewOf(SESSION)).toEqual({ phase: 'open', appearanceId: 'new', survey: 'long_context' });
  });

  it('cancels an evaluation when the window loses focus', async () => {
    const pending = Promise.withResolvers<AppSessionRatingOffer | null>();
    evaluate.mockReturnValueOnce(pending.promise);
    finishTurn();
    await vi.advanceTimersByTimeAsync(2000);
    window.dispatchEvent(new Event('blur'));
    pending.resolve(OFFER);
    await vi.advanceTimersByTimeAsync(0);
    expect(sessionRatingStore().viewOf(SESSION)).toEqual({ phase: 'closed' });
    expect(report.mock.calls).toEqual([]);
  });

  it('keeps a displayed rating across session switches without another request', async () => {
    await open();
    sessionsStore().setActiveSessionId('session_b');
    sessionsStore().setActiveSessionId(SESSION);
    sessionRatingStore().shown(SESSION, OFFER.appearanceId);
    expect(sessionRatingStore().viewOf(SESSION)).toEqual(OPEN);
    expect(evaluate.mock.calls).toEqual([[SESSION, 't1']]);
    expect(report.mock.calls).toEqual([[SESSION, { op: 'shown', appearanceId: 'appearance_1' }]]);
  });
});

describe('local session rating interaction', () => {
  beforeEach(open);

  it('does not send a selection or undo, then reports only the final answer', async () => {
    const store = sessionRatingStore();
    store.select(SESSION, OFFER.appearanceId, 'bad');
    await vi.advanceTimersByTimeAsync(2999);
    store.undo(SESSION, OFFER.appearanceId);
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.viewOf(SESSION)).toEqual(OPEN);
    expect(report.mock.calls).toEqual([[SESSION, { op: 'shown', appearanceId: 'appearance_1' }]]);
    report.mockReturnValue(new Promise(() => {}));
    store.select(SESSION, OFFER.appearanceId, 'good');
    await vi.advanceTimersByTimeAsync(3000);
    expect(store.viewOf(SESSION)).toEqual({ phase: 'thanks', ...OFFER, response: 'good' });
    store.undo(SESSION, OFFER.appearanceId);
    await vi.advanceTimersByTimeAsync(1600);
    expect(store.viewOf(SESSION)).toEqual({ phase: 'closed' });
    expect(report.mock.calls).toEqual([
      [SESSION, { op: 'shown', appearanceId: 'appearance_1' }],
      [SESSION, { op: 'respond', appearanceId: 'appearance_1', response: 'good' }],
    ]);
  });

  it.each(['turn', 'send', 'close'] as const)('settles the selected answer locally on %s', async (kind) => {
    const store = sessionRatingStore();
    store.select(SESSION, OFFER.appearanceId, 'fine');
    report.mockRejectedValue(new Error('network unavailable'));
    if (kind === 'turn') store.observeTurn(SESSION, 't2', true);
    else if (kind === 'send') promptStore().inFlightBySession[SESSION] = true;
    else store.endSession(SESSION);
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.viewOf(SESSION)).toEqual({ phase: 'closed' });
    expect(report.mock.calls).toEqual([
      [SESSION, { op: 'shown', appearanceId: 'appearance_1' }],
      [SESSION, { op: 'respond', appearanceId: 'appearance_1', response: 'fine' }],
    ]);
  });

  it('reports abandonment once, but not for a reset or stale evaluation', async () => {
    const store = sessionRatingStore();
    store.observeTurn(SESSION, 't2', true);
    store.endSession(SESSION);
    store.$reset();
    await vi.advanceTimersByTimeAsync(5000);
    expect(report.mock.calls).toEqual([
      [SESSION, { op: 'shown', appearanceId: 'appearance_1' }],
      [SESSION, { op: 'abandon', appearanceId: 'appearance_1' }],
    ]);
  });

  it('does not restore a rating or report an unfinished answer after reset', async () => {
    const store = sessionRatingStore();
    store.select(SESSION, OFFER.appearanceId, 'fine');
    store.$reset();
    store.enable();
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.viewOf(SESSION)).toEqual({ phase: 'closed' });
    expect(report.mock.calls).toEqual([[SESSION, { op: 'shown', appearanceId: 'appearance_1' }]]);
  });
});

describe('NPS survey store flow', () => {
  const NPS_OFFER: AppNpsSurveyOffer = {
    appearanceId: 'nps_app_1',
    survey: 'nps',
    activityId: 'nps_2027_q1',
    surveyUrl: 'https://survey.example.com/nps',
    turnId: 't1',
    linkText: { zh: '花 3 分钟给 Kimi Code 打个分', en: 'Rate Kimi Code in 3 minutes' },
    subText: { zh: '有机会获得月度会员', en: 'for a chance at a 1-month membership' },
  };

  it('allows NPS when composer popup blocks regular survey, opens external browser with params, and transitions to persistent thanks on focus', async () => {
    const openedUrls: string[] = [];
    blocked = true;
    sessionRatingStore().enable({
      canPrompt: () => !blocked,
      canPromptNps: () => true,
      openExternal: (url) => {
        openedUrls.push(url);
      },
    });
    evaluate.mockResolvedValueOnce(NPS_OFFER);

    finishTurn('t1');
    await vi.advanceTimersByTimeAsync(2000);
    expect(evaluate.mock.calls).toEqual([
      [SESSION, 't1', { allowNps: true, allowSurvey: false }],
    ]);
    expect(sessionRatingStore().viewOf(SESSION)).toEqual({ phase: 'open', ...NPS_OFFER });

    sessionRatingStore().shown(SESSION, NPS_OFFER.appearanceId);
    sessionRatingStore().openNpsLink(SESSION, NPS_OFFER.appearanceId);
    expect(openedUrls).toEqual([
      'https://survey.example.com/nps?source=desktop_card&session_id=session_a&turn_id=t1',
    ]);
    expect(sessionRatingStore().viewOf(SESSION)).toEqual({ phase: 'open', ...NPS_OFFER });

    // Returning to window checks submission status with 3s throttle
    checkNpsStatus.mockResolvedValueOnce('open');
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);
    expect(checkNpsStatus.mock.calls).toEqual([[SESSION, NPS_OFFER.appearanceId]]);

    // After 3s throttle, focus check receives submitted -> persistent thanks state
    await vi.advanceTimersByTimeAsync(3100);
    checkNpsStatus.mockResolvedValueOnce('submitted');
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);
    expect(sessionRatingStore().viewOf(SESSION)).toEqual({ phase: 'thanks', ...NPS_OFFER });

    // Thanks state stays visible across long idle time until session switches or next turn starts
    await vi.advanceTimersByTimeAsync(30_000);
    expect(sessionRatingStore().viewOf(SESSION)).toEqual({ phase: 'thanks', ...NPS_OFFER });

    sessionsStore().setActiveSessionId('session_b');
    sessionsStore().setActiveSessionId(SESSION);
    expect(sessionRatingStore().viewOf(SESSION)).toEqual({ phase: 'closed' });
    expect(report.mock.calls).toEqual([
      [SESSION, { op: 'nps_shown', appearanceId: 'nps_app_1' }],
      [SESSION, { op: 'nps_clicked', appearanceId: 'nps_app_1' }],
    ]);
  });

  it('passes allowNps: false when last turn was disliked and reports nps_dismiss on manual close', async () => {
    let disliked = true;
    sessionRatingStore().enable({
      canPrompt: () => true,
      canPromptNps: () => !disliked,
    });
    evaluate.mockResolvedValueOnce(OFFER);

    finishTurn('t1');
    await vi.advanceTimersByTimeAsync(2000);
    expect(evaluate.mock.calls).toEqual([
      [SESSION, 't1', { allowNps: false, allowSurvey: true }],
    ]);
    sessionRatingStore().endSession(SESSION);

    disliked = false;
    evaluate.mockResolvedValueOnce(NPS_OFFER);
    finishTurn('t2');
    await vi.advanceTimersByTimeAsync(2000);
    sessionRatingStore().shown(SESSION, NPS_OFFER.appearanceId);
    sessionRatingStore().dismissNps(SESSION, NPS_OFFER.appearanceId);
    expect(sessionRatingStore().viewOf(SESSION)).toEqual({ phase: 'closed' });
    expect(report.mock.calls.at(-1)).toEqual([
      SESSION,
      { op: 'nps_dismiss', appearanceId: 'nps_app_1' },
    ]);
  });

  it('still evaluates when the sidebar session row lags with mainTurnActive: true at turn end, and displaces once a new turn starts', async () => {
    sessionsStore().setSessions([{ id: SESSION, mainTurnActive: true } as AppSession]);
    sessionRatingStore().observeTurn(SESSION, 't1', true);
    // Turn settles in the transcript while the sidebar summary row has not yet refreshed to false
    sessionRatingStore().observeTurn(SESSION, 't1', false);
    sessionRatingStore().noteMainTurnEnded(SESSION, 't1', watching);
    evaluate.mockResolvedValueOnce(NPS_OFFER);

    await vi.advanceTimersByTimeAsync(2000);
    expect(sessionRatingStore().viewOf(SESSION)).toEqual({ phase: 'open', ...NPS_OFFER });

    // Reconcile updates row to false, then a fresh turn flips mainTurnActive back to true -> displaces
    sessionsStore().setSessions([{ id: SESSION, mainTurnActive: false } as AppSession]);
    sessionRatingStore().shown(SESSION, NPS_OFFER.appearanceId);
    sessionsStore().setSessions([{ id: SESSION, mainTurnActive: true } as AppSession]);
    expect(sessionRatingStore().viewOf(SESSION)).toEqual({ phase: 'closed' });
  });
});
