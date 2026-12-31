import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { toAppEvent, type AppApprovalRequest } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { hasPendingSessionResume, registerPendingSessionResume, resetSessionOccupancyState } from '../../../src/renderer/client/client/sessionOccupancy';
import { useKimiEvents } from '../../../src/renderer/client/composables/useKimiEvents';
import { approvalsStore } from '../../../src/renderer/client/stores/approvals';
import { authStore } from '../../../src/renderer/client/stores/auth';
import { connectionStore, type SessionWorkBaselineRun } from '../../../src/renderer/client/stores/connection';
import { hostsStore } from '../../../src/renderer/client/stores/hosts';
import { notificationsStore } from '../../../src/renderer/client/stores/notifications';
import { sessionAccessStore } from '../../../src/renderer/client/stores/sessionAccess';
import { sessionViewsStore } from '../../../src/renderer/client/stores/sessionViews';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { warningsStore } from '../../../src/renderer/client/stores/warnings';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';

const SID = 's1';

function approval(approvalId: string): AppApprovalRequest {
  return { approvalId, sessionId: SID, agentId: 'main', toolCallId: `call-${approvalId}`, toolName: 'Bash', action: 'run', display: null } as AppApprovalRequest;
}

function sessionUpdated(over: {
  id?: string;
  lastPrompt?: string;
  activity?: 'idle' | 'turn' | 'background';
  lastTurnOutcome?: 'completed' | 'failed' | 'interrupted';
} = {}) {
  return toAppEvent({
    type: 'session',
    change: 'updated',
    event_created_at: '2026-01-01T00:01:00.000Z',
    session: {
      id: over.id ?? SID,
      workspace_id: 'ws',
      cwd: '/repo',
      title: 'Session',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:01:00.000Z',
      activity: over.activity ?? 'idle',
      archived: false,
      ...(over.lastPrompt === undefined ? {} : { last_prompt: over.lastPrompt }),
      ...(over.lastTurnOutcome === undefined ? {} : { last_turn_outcome: over.lastTurnOutcome }),
    },
  });
}

beforeEach(() => {
  initClientApi(createFakeKimiWebApi());
  sessionsStore().setSessions([appSession({ id: SID })]);
});

afterEach(() => {
  connectionStore().clearSessionWorkBaseline();
  approvalsStore().$resetSession(SID);
  resetSessionOccupancyState();
  sessionViewsStore().clearUnread(SID);
  warningsStore().resetWarnings();
  sessionsStore().setSessions([]);
  resetKimiClientDeps();
  resetClientApi();
  vi.restoreAllMocks();
});

describe('useKimiEvents', () => {
  it('returns one shared instance', () => {
    expect(useKimiEvents()).toBe(useKimiEvents());
  });

  it('records an approval request and notifies about it once', () => {
    const notify = vi.spyOn(notificationsStore(), 'maybeNotifyApproval').mockImplementation(() => undefined);
    const { createOnEventHandler } = useKimiEvents();
    const onEvent = createOnEventHandler();

    onEvent({ type: 'approvalRequested', sessionId: SID, approval: approval('a1') }, { sessionId: SID });
    onEvent({ type: 'approvalRequested', sessionId: SID, approval: approval('a1') }, { sessionId: SID });

    expect(approvalsStore().approvalsBySession[SID]?.map((request) => request.approvalId)).toEqual(['a1']);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('marks sessions that report work while a reconnect baseline is loading', () => {
    const run: SessionWorkBaselineRun = { workEventSessions: new Set(), titleEventSessions: new Set(), pendingEventSourceBySession: new Map() };
    connectionStore().beginSessionWorkBaseline(run);
    const { createOnEventHandler } = useKimiEvents();

    createOnEventHandler()({ type: 'sessionWorkChanged', sessionId: SID, busy: false, mainTurnActive: false }, { sessionId: SID });

    expect(run.workEventSessions.has(SID)).toBe(true);
    expect(run.pendingEventSourceBySession.get(SID)).toBe('work');
  });

  it('treats a model catalog change from an SSH host as a host account update', () => {
    const loadAccount = vi.spyOn(hostsStore(), 'loadAccount').mockResolvedValue(undefined as never);
    const checkAuth = vi.spyOn(authStore(), 'checkAuth').mockResolvedValue(undefined as never);
    const { createOnEventHandler } = useKimiEvents();

    createOnEventHandler()({ type: 'modelCatalogChanged', changed: [], unchanged: [], failed: [] }, { sessionId: '', hostId: 'h1' });

    expect(loadAccount).toHaveBeenCalledWith('h1');
    expect(checkAuth).not.toHaveBeenCalled();
  });

  it('tracks session access changes into read-only state with a single toast and clears on writable', () => {
    sessionAccessStore().reset();
    warningsStore().resetWarnings();
    sessionsStore().setActiveSessionId(SID);
    setKimiClientDeps({ t: (key, params) => (params === undefined ? key : `${key}:${JSON.stringify(params)}`) });
    const { createOnEventHandler } = useKimiEvents();
    const onEvent = createOnEventHandler();
    const holder = {
      pid: 42,
      hostname: 'example-host',
      clientIdentity: 'kimi_code_cli',
      clientDisplayName: 'Kimi Code CLI',
      startedAt: 1,
    };

    onEvent(
      { type: 'sessionAccessChanged', sessionId: SID, writable: false, reason: 'takeover', holder },
      { sessionId: SID },
    );
    expect(sessionAccessStore().isReadOnly(SID)).toBe(true);
    expect(sessionAccessStore().readOnlyBySession[SID]?.reason).toBe('takeover');
    expect(warningsStore().warnings).toHaveLength(1);
    expect(warningsStore().warnings[0]?.title).toBe('warnings.sessionOccupied.takenOverTitle');

    onEvent({ type: 'sessionAccessChanged', sessionId: SID, writable: false, reason: 'takeover' }, { sessionId: SID });
    expect(warningsStore().warnings).toHaveLength(1);

    onEvent({ type: 'sessionAccessChanged', sessionId: SID, writable: true }, { sessionId: SID });
    expect(sessionAccessStore().isReadOnly(SID)).toBe(false);
  });

  it('marks another client acquired lock as in-use and restores writable on released without auto-resuming', async () => {
    resetSessionOccupancyState();
    warningsStore().resetWarnings();
    sessionsStore().setActiveSessionId(SID);
    const reloadSession = vi.fn(async () => ({ ...appSession({ id: SID }), sessionAccess: { writable: true } }));
    const takeoverSessionLock = vi.fn(async () => ({
      takenOver: false,
      status: 'inspected' as const,
      available: true,
      activity: 'busy' as const,
      backgroundTasks: [],
    }));
    initClientApi(createFakeKimiWebApi({ reloadSession, takeoverSessionLock } as never));
    const resume = vi.fn();
    registerPendingSessionResume(SID, resume);
    const onEvent = useKimiEvents().createOnEventHandler();
    const holder = { pid: 7, hostname: 'h', clientIdentity: 'kimi_code_cli', startedAt: 1 };

    onEvent({ type: 'sessionAccessChanged', sessionId: SID, writable: false, reason: 'acquired', holder }, { sessionId: SID });
    expect(sessionAccessStore().readOnlyBySession[SID]?.reason).toBe('in-use');
    expect(warningsStore().warnings).toEqual([]);

    onEvent({ type: 'sessionAccessChanged', sessionId: SID, writable: true, reason: 'released' }, { sessionId: SID });
    expect(sessionAccessStore().isReadOnly(SID)).toBe(false);
    expect(hasPendingSessionResume(SID)).toBe(false);
    await vi.waitFor(() => expect(reloadSession).toHaveBeenCalledExactlyOnceWith(SID));
    expect(resume).not.toHaveBeenCalled();
  });

  it('clears automatic and manual unread when a session.updated frame brings a new non-empty lastPrompt', () => {
    sessionsStore().setSessions([appSession({ id: SID, lastPrompt: 'old prompt' })]);
    sessionViewsStore().markUnread(SID);
    sessionViewsStore().markManualUnread(SID);
    const onEvent = useKimiEvents().createOnEventHandler();

    onEvent(sessionUpdated({ lastPrompt: 'new user prompt', activity: 'turn' }), { sessionId: SID });

    expect(sessionViewsStore().unreadBySession[SID]).toBeUndefined();
  });

  it.each([
    { name: 'the same lastPrompt', lastPrompt: 'old prompt' },
    { name: 'an empty lastPrompt', lastPrompt: '' },
    { name: 'whitespace only', lastPrompt: '   ' },
    { name: 'no lastPrompt field', lastPrompt: undefined },
  ])('keeps unread when a session.updated frame carries $name', ({ lastPrompt }) => {
    sessionsStore().setSessions([appSession({ id: SID, lastPrompt: 'old prompt' })]);
    sessionViewsStore().markUnread(SID);
    const onEvent = useKimiEvents().createOnEventHandler();

    onEvent(sessionUpdated({ lastPrompt, activity: 'turn' }), { sessionId: SID });

    expect(sessionViewsStore().unreadBySession[SID]).toBe(true);
  });

  it('keeps unread when a session.updated snapshot with a historical lastPrompt arrives before the session is loaded', () => {
    sessionsStore().setSessions([]);
    sessionViewsStore().markUnread(SID);
    const onEvent = useKimiEvents().createOnEventHandler();

    onEvent(sessionUpdated({ lastPrompt: 'historical user prompt', activity: 'turn' }), { sessionId: SID });

    expect(sessionViewsStore().unreadBySession[SID]).toBe(true);
  });

  it('keeps unread after interruption when an unparked background session is resent with identical prompt text (known snapshot boundary)', () => {
    sessionsStore().setSessions([appSession({ id: SID, lastPrompt: 'same prompt' })]);
    sessionViewsStore().markManualUnread(SID);
    const onEvent = useKimiEvents().createOnEventHandler();

    onEvent(sessionUpdated({ lastPrompt: 'same prompt', activity: 'turn' }), { sessionId: SID });
    expect(sessionViewsStore().unreadBySession[SID]).toBe(true);

    onEvent(
      sessionUpdated({ lastPrompt: 'same prompt', activity: 'idle', lastTurnOutcome: 'interrupted' }),
      { sessionId: SID },
    );
    expect(sessionViewsStore().unreadBySession[SID]).toBe(true);
  });
});
