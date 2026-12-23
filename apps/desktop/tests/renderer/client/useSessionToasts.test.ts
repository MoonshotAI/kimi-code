import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { onToast, type ToastEvent } from '../../../src/renderer/client/client/toast';
import { useSessionToasts } from '../../../src/renderer/client/composables/useSessionToasts';
import { sessionListStore } from '../../../src/renderer/client/stores/sessionList';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { showOnlyWorkspace } from '../../../src/renderer/client/testing/workspaceViews';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';

const events: ToastEvent[] = [];
let off: (() => void) | undefined;

beforeEach(() => {
  initClientApi(createFakeKimiWebApi());
  off = onToast((event) => events.push(event));
});

afterEach(() => {
  off?.();
  events.length = 0;
  sessionsStore().setSessions([]);
  showOnlyWorkspace(null);
  resetClientApi();
  vi.restoreAllMocks();
});

describe('useSessionToasts', () => {
  it('returns one shared instance', () => {
    expect(useSessionToasts()).toBe(useSessionToasts());
  });

  it('offers to undo a reopen after a session is restored', async () => {
    vi.spyOn(sessionListStore(), 'restoreSession').mockResolvedValue(true);
    const { restoreSessionWithToast } = useSessionToasts();

    await restoreSessionWithToast('s1');

    expect(events).toEqual([expect.objectContaining({ type: 'show', options: expect.objectContaining({ layout: 'bar', mode: 'replace' }) })]);
  });

  it('shows no toast when the archived session stays in the visible list', async () => {
    showOnlyWorkspace('ws');
    sessionsStore().setSessions([appSession({ id: 's1', workspaceId: 'ws' })]);
    vi.spyOn(sessionListStore(), 'archiveSession').mockResolvedValue(undefined as never);
    const { archiveSessionWithToast } = useSessionToasts();

    await archiveSessionWithToast('s1');

    expect(events).toEqual([]);
  });
});
