// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AppQuestionRequest } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { useInteractionNotifications } from '../../../src/renderer/client/composables/useInteractionNotifications';
import { approvalsStore } from '../../../src/renderer/client/stores/approvals';
import { goalStore } from '../../../src/renderer/client/stores/goal';
import { notificationsStore } from '../../../src/renderer/client/stores/notifications';
import { projectsStore } from '../../../src/renderer/client/stores/projects';
import { sessionShellStore } from '../../../src/renderer/client/stores/sessionShell';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { sessionViewsStore } from '../../../src/renderer/client/stores/sessionViews';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';

const SID = 's1';

function setWatching(visible: boolean, focused: boolean): void {
  Object.defineProperty(document, 'visibilityState', { value: visible ? 'visible' : 'hidden', configurable: true });
  vi.spyOn(document, 'hasFocus').mockReturnValue(focused);
}

beforeEach(() => {
  initClientApi(createFakeKimiWebApi());
  sessionsStore().setSessions([appSession({ id: SID, title: 'Fix the build' })]);
  approvalsStore().approvalsBySession = {};
  approvalsStore().questionsBySession = {};
});

afterEach(() => {
  const { forgetInteractionNotifications } = useInteractionNotifications();
  forgetInteractionNotifications(SID);
  goalStore().$resetSession(SID);
  sessionViewsStore().clearUnread(SID);
  sessionsStore().setSessions([]);
  sessionsStore().setActiveSessionId(undefined);
  approvalsStore().approvalsBySession = {};
  approvalsStore().questionsBySession = {};
  resetClientApi();
  vi.restoreAllMocks();
});

describe('useInteractionNotifications', () => {
  it('marks a Tower Project main session unread when its chat is covered, without changing its notification', () => {
    const notify = vi.spyOn(notificationsStore(), 'maybeNotifyCompletion').mockImplementation(() => undefined);
    const { onMainTurnEnd } = useInteractionNotifications();
    setWatching(true, true);
    sessionsStore().setActiveSessionId(SID);
    projectsStore().projects = [{ id: 'atlas', name: 'Atlas Reader', coordinatorSessionId: SID }] as never;
    try {
      onMainTurnEnd(SID, 'idle', { firstTurn: false });
      expect(sessionViewsStore().unreadBySession[SID]).toBeUndefined();
      sessionShellStore().mainChatOnScreen = false;
      onMainTurnEnd(SID, 'idle', { firstTurn: false });
      expect(sessionViewsStore().unreadBySession[SID]).toBe(true);
      expect(notify).not.toHaveBeenCalled();
      sessionViewsStore().clearUnread(SID);
      projectsStore().projects = [];
      onMainTurnEnd(SID, 'idle', { firstTurn: false });
      expect(sessionViewsStore().unreadBySession[SID]).toBeUndefined();
    } finally {
      sessionShellStore().mainChatOnScreen = true;
      projectsStore().projects = [];
    }
  });

  it('notifies each approval or question once until it ends or the session is forgotten', () => {
    const { markInteractionNotified, clearInteractionNotified, forgetInteractionNotifications } = useInteractionNotifications();

    expect(markInteractionNotified(SID, 'q1')).toBe(true);
    expect(markInteractionNotified(SID, 'q1')).toBe(false);
    clearInteractionNotified(SID, 'q1');
    expect(markInteractionNotified(SID, 'q1')).toBe(true);
    forgetInteractionNotifications(SID);
    expect(markInteractionNotified(SID, 'q1')).toBe(true);
  });

  it('describes a question with its header, text and session title', () => {
    const notify = vi.spyOn(notificationsStore(), 'maybeNotifyQuestion').mockImplementation(() => undefined);
    const { onQuestionRequested } = useInteractionNotifications();
    const question = {
      questionId: 'q1',
      sessionId: SID,
      questions: [{ id: 'a', header: 'Deploy', question: 'Ship it now?', options: [] }],
    } as unknown as AppQuestionRequest;
    approvalsStore().questionsBySession = { [SID]: [question] };

    onQuestionRequested(SID, question);

    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      isUserWatching: false,
      sessionTitle: 'Fix the build',
      questionPreview: 'Deploy: Ship it now?',
      questionId: 'q1',
    }));
  });

  it('suppresses a question notification when a higher-priority approval already owns the session status', () => {
    const notify = vi.spyOn(notificationsStore(), 'maybeNotifyQuestion').mockImplementation(() => undefined);
    const { onQuestionRequested } = useInteractionNotifications();
    const question = {
      questionId: 'q1',
      sessionId: SID,
      questions: [{ id: 'a', header: 'Deploy', question: 'Ship it now?', options: [] }],
    } as unknown as AppQuestionRequest;
    approvalsStore().questionsBySession = { [SID]: [question] };
    approvalsStore().approvalsBySession = {
      [SID]: [{ approvalId: 'a1', sessionId: SID, toolName: 'Bash' } as never],
    };

    onQuestionRequested(SID, question);

    expect(notify).not.toHaveBeenCalled();
  });

  it('marks a background session unread after an idle turn end unless its goal is still active', () => {
    const { onMainTurnEnd } = useInteractionNotifications();

    onMainTurnEnd(SID, 'idle', { firstTurn: false });
    expect(sessionViewsStore().unreadBySession[SID]).toBe(true);

    sessionViewsStore().clearUnread(SID);
    goalStore().applyGoalFrame(SID, { status: 'active' } as never);
    onMainTurnEnd(SID, 'idle', { firstTurn: false });
    expect(sessionViewsStore().unreadBySession[SID]).toBeUndefined();
  });

  it('marks the active session unread and notifies completion together when visible but unfocused', () => {
    setWatching(true, false);
    sessionsStore().setActiveSessionId(SID);
    const notify = vi.spyOn(notificationsStore(), 'maybeNotifyCompletion').mockImplementation(() => undefined);
    const { onMainTurnEnd } = useInteractionNotifications();

    onMainTurnEnd(SID, 'idle', { firstTurn: false, promptId: 'p1' });

    expect(sessionViewsStore().unreadBySession[SID]).toBe(true);
    expect(notify).toHaveBeenCalledExactlyOnceWith(SID, expect.objectContaining({
      isUserWatching: false,
      sessionTitle: 'Fix the build',
      promptId: 'p1',
    }));
  });

  it('does neither when the active session finishes while visible and focused', () => {
    setWatching(true, true);
    sessionsStore().setActiveSessionId(SID);
    const notify = vi.spyOn(notificationsStore(), 'maybeNotifyCompletion').mockImplementation(() => undefined);
    const { onMainTurnEnd } = useInteractionNotifications();

    onMainTurnEnd(SID, 'idle', { firstTurn: false });

    expect(sessionViewsStore().unreadBySession[SID]).toBeUndefined();
    expect(notify).not.toHaveBeenCalled();
  });

  it('lets a pending approval outrank unread and completion notification on turn end', () => {
    setWatching(true, false);
    sessionsStore().setActiveSessionId(SID);
    const notify = vi.spyOn(notificationsStore(), 'maybeNotifyCompletion').mockImplementation(() => undefined);
    approvalsStore().approvalsBySession = {
      [SID]: [{ approvalId: 'a1', sessionId: SID, toolName: 'Bash' } as never],
    };
    const { onMainTurnEnd } = useInteractionNotifications();

    onMainTurnEnd(SID, 'idle', { firstTurn: false });

    expect(sessionViewsStore().unreadBySession[SID]).toBeUndefined();
    expect(notify).not.toHaveBeenCalled();
  });

  it('does neither for aborted turns or intermediate segments of a follow-up turn chain', () => {
    setWatching(true, false);
    sessionsStore().setActiveSessionId(SID);
    const notify = vi.spyOn(notificationsStore(), 'maybeNotifyCompletion').mockImplementation(() => undefined);
    const { onMainTurnEnd } = useInteractionNotifications();

    onMainTurnEnd(SID, 'aborted', { firstTurn: false });
    onMainTurnEnd(SID, 'idle', { firstTurn: false, continuation: 'turn' });

    expect(sessionViewsStore().unreadBySession[SID]).toBeUndefined();
    expect(notify).not.toHaveBeenCalled();
  });
});
