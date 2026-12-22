import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AppQuestionRequest } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { useInteractionNotifications } from '../../../src/renderer/client/composables/useInteractionNotifications';
import { goalStore } from '../../../src/renderer/client/stores/goal';
import { notificationsStore } from '../../../src/renderer/client/stores/notifications';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { sessionViewsStore } from '../../../src/renderer/client/stores/sessionViews';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';

const SID = 's1';

beforeEach(() => {
  initClientApi(createFakeKimiWebApi());
  sessionsStore().setSessions([appSession({ id: SID, title: 'Fix the build' })]);
});

afterEach(() => {
  const { forgetInteractionNotifications } = useInteractionNotifications();
  forgetInteractionNotifications(SID);
  goalStore().$resetSession(SID);
  sessionViewsStore().clearUnread(SID);
  sessionsStore().setSessions([]);
  resetClientApi();
  vi.restoreAllMocks();
});

describe('useInteractionNotifications', () => {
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

    onQuestionRequested(SID, {
      questionId: 'q1',
      sessionId: SID,
      questions: [{ id: 'a', header: 'Deploy', question: 'Ship it now?', options: [] }],
    } as unknown as AppQuestionRequest);

    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      isUserWatching: false,
      sessionTitle: 'Fix the build',
      questionPreview: 'Deploy: Ship it now?',
      questionId: 'q1',
    }));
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
});
