import { afterEach, describe, expect, it, vi } from 'vitest';

import { DaemonApiError } from '../../../src/renderer/core/api';
import { setSessionMentions } from '../../../src/renderer/core/composables';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { useSessionMentionSearch } from '../../../src/renderer/client/composables/useSessionMentionSearch';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { showOnlyWorkspace } from '../../../src/renderer/client/testing/workspaceViews';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';

afterEach(() => {
  resetClientApi();
  setSessionMentions(false);
  showOnlyWorkspace(null);
});

describe('useSessionMentionSearch', () => {
  it('turns session mentions off for a remote project for every caller without asking the server', async () => {
    const listSessions = vi.fn(async () => ({
      items: [appSession({ id: 'found', lastPrompt: 'hi' })],
      hasMore: false,
      nextPageToken: null,
      total: 1,
    }));
    initClientApi(createFakeKimiWebApi({ listSessions }));
    setSessionMentions(true);
    showOnlyWorkspace('ws', { hostId: 'remote' });
    const { sessionMentionsAvailable } = useSessionMentionSearch();
    const { searchSessionMentions } = useSessionMentionSearch();
    const { signal } = new AbortController();

    expect(sessionMentionsAvailable.value).toBe(false);
    expect(await searchSessionMentions('found', { signal })).toEqual([]);
    expect(listSessions).not.toHaveBeenCalled();

    showOnlyWorkspace('ws');

    expect(sessionMentionsAvailable.value).toBe(true);
    expect((await searchSessionMentions('found', { signal })).map((candidate) => candidate.id)).toEqual(['found']);
  });

  it('gives no link title when the session can no longer be read', async () => {
    initClientApi(createFakeKimiWebApi({
      getSession: vi.fn(async () => {
        throw new DaemonApiError({ code: 40401, msg: 'not found', requestId: '' });
      }),
    }));
    const { loadSessionLinkTitle } = useSessionMentionSearch();

    expect(await loadSessionLinkTitle('gone')).toBeUndefined();
  });
});
