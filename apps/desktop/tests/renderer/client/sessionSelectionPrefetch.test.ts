import { deferred } from '@moonshot-ai/testkit/fixtures';
import { watch } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { createSessionSelection } from '../../../src/renderer/client/client/sessionSelection';
import { setConversationHooks, useConversations } from '../../../src/renderer/client/composables/useConversations';
import { useMainConversation } from '../../../src/renderer/client/composables/useMainConversation';
import { useMainTranscript } from '../../../src/renderer/client/composables/useMainTranscript';
import { useModelProvider } from '../../../src/renderer/client/composables/useModelProvider';
import { useSessionSelection } from '../../../src/renderer/client/composables/useSessionSelection';
import { useWorkspaceNavigation } from '../../../src/renderer/client/composables/useWorkspaceNavigation';
import { noopProductTracker, setProductTracker } from '../../../src/renderer/client/contracts';
import { promptStore } from '../../../src/renderer/client/stores/prompt';
import { sessionShellStore } from '../../../src/renderer/client/stores/sessionShell';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { warningsStore } from '../../../src/renderer/client/stores/warnings';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';

function receiveTranscript(sessionId: string, text: string): void {
  const at = '2026-01-01T00:00:00.000Z';
  useConversations().mainConversations.handleFrame(sessionId, 'main', {
    type: 'turns',
    has_more: false,
    turns: [{
      turn_id: 't1', ordinal: 0, turn_number: 1, kind: 'agent', status: 'ended', outcome: 'completed', started_at: at, steps: [],
      items: [{
        type: 'user_message', item_id: 'm1', status: 'ended', outcome: 'completed', created_at: at,
        placement: 'opener', prompt_ids: ['p1'], origin: { kind: 'user' }, text, attachments: [], skills: [],
      }],
    }],
  });
}

describe('session selection transcript prefetch', () => {
  const subscribe = vi.fn<(sessionId: string, agentId: string) => void>();
  const track = vi.fn();

  beforeEach(() => {
    const api = createFakeKimiWebApi({ getGitStatus: vi.fn().mockRejectedValue(new Error('not needed')) });
    const connection = {
      ...api.connectEvents({ onEvent: vi.fn(), onError: vi.fn(), onConnectionChange: vi.fn() }),
      subscribeConversation: subscribe,
    };
    subscribe.mockReset();
    track.mockClear();
    setConversationHooks({ connection: () => connection });
    initClientApi(api);
    setKimiClientDeps({ t: key => key });
    setProductTracker({ track });
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => callback(0));
    sessionsStore().setSessions(['a', 'b'].map(id => appSession({ id, title: id, messageCount: 1 })));
    sessionsStore().setActiveSessionId('a');
    sessionShellStore().sessionLoading = false;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    const { mainConversations } = useConversations();
    mainConversations.forget('a');
    mainConversations.forget('b');
    setConversationHooks(null);
    sessionsStore().setActiveSessionId(undefined);
    sessionsStore().setSessions([]);
    sessionShellStore().sessionLoading = false;
    resetClientApi();
    resetKimiClientDeps();
    setProductTracker(noopProductTracker);
  });

  it('subscribes the conversation before the active session flips', async () => {
    const order: string[] = [];
    const prefetch = vi.spyOn(useConversations().mainConversations, 'prefetch');
    const activate = vi.spyOn(sessionsStore(), 'setActiveSessionId');
    subscribe.mockImplementation(id => {
      order.push(`prefetch:${id}`);
    });
    const stopLoading = watch(
      () => sessionShellStore().sessionLoading,
      loading => order.push(`loading:${loading}`),
      { flush: 'sync' },
    );
    const stopActive = watch(
      () => sessionsStore().activeSessionId,
      id => order.push(`activate:${id}`),
      { flush: 'sync' },
    );
    try {
      await useSessionSelection().selectSession('b', { urlMode: 'none' });
    } finally {
      stopActive();
      stopLoading();
    }

    expect(prefetch).toHaveBeenCalledOnce();
    expect(activate).toHaveBeenCalledOnce();
    expect(subscribe).toHaveBeenCalledExactlyOnceWith('b', 'main');
    expect(order[0]).toBe('prefetch:b');
    expect(order).toEqual(['prefetch:b', 'loading:true', 'activate:b']);
  });

  it.each(['resolve', 'reject'] as const)('clears loading when opening a draft before the old transcript %ss', async (outcome) => {
    const { mainConversations } = useConversations();
    const { selectSession } = useSessionSelection();
    const { openWorkspaceDraft } = useWorkspaceNavigation();
    const oldBaseline = deferred();
    if (outcome === 'reject') {
      vi.spyOn(mainConversations, 'whenLoaded').mockReturnValueOnce(oldBaseline.promise);
    }
    const { turns } = useMainTranscript();
    promptStore().setDraftEntry('workspace');

    await selectSession('a', { urlMode: 'none' });
    expect(subscribe).toHaveBeenCalledExactlyOnceWith('a', 'main');
    expect(sessionShellStore().sessionLoading).toBe(true);

    openWorkspaceDraft('workspace', { entry: 'newChat' });
    expect(sessionsStore().activeSessionId).toBeUndefined();
    expect(sessionShellStore().sessionLoading).toBe(false);
    expect(promptStore().draftEntry).toBe('newChat');

    await selectSession('b', { urlMode: 'none' });
    expect(subscribe.mock.calls).toEqual([['a', 'main'], ['b', 'main']]);
    expect(sessionShellStore().sessionLoading).toBe(true);
    if (outcome === 'resolve') receiveTranscript('a', 'old conversation');
    else oldBaseline.reject(new Error('old transcript failed'));
    await Promise.resolve();
    expect(sessionsStore().activeSessionId).toBe('b');
    expect(sessionShellStore().sessionLoading).toBe(true);
    expect(turns.value).toEqual([]);

    receiveTranscript('b', 'current conversation');
    await Promise.resolve();
    expect(sessionShellStore().sessionLoading).toBe(false);
    expect(sessionsStore().activeSessionId).toBe('b');
    expect(turns.value.map(turn => turn.text)).toEqual(['current conversation']);
  });

  it('ends loading without retrying when the conversation fails', async () => {
    const { mainConversations } = useConversations();
    const { hasLoadedMessages, whenMainConversationLoaded } = useMainConversation();
    const waitForTranscript = vi.fn(whenMainConversationLoaded);
    const selection = createSessionSelection({
      modelProvider: useModelProvider(),
      appendSession: sessionsStore().appendSession,
      setActiveSessionId: sessionsStore().setActiveSessionId,
      hasLoadedMessages,
      whenMainConversationLoaded: waitForTranscript,
      prefetchMainConversation: id => {
        mainConversations.prefetch(id, 'main');
      },
      markSessionStatusSettled: vi.fn(),
      writeSessionUrl: vi.fn(),
    });
    vi.spyOn(warningsStore(), 'pushOperationFailure').mockImplementation(() => {});
    vi.spyOn(performance, 'now').mockReturnValue(0);

    await selection.selectSession('b', { urlMode: 'none' });
    expect(sessionShellStore().sessionLoading).toBe(true);
    mainConversations.failSession('b', { code: 40932, msg: 'session stale' });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(waitForTranscript).toHaveBeenCalledExactlyOnceWith('b');
    expect(subscribe).toHaveBeenCalledExactlyOnceWith('b', 'main');
    expect(sessionShellStore().sessionLoading).toBe(false);
    expect(track.mock.calls.filter(([event]) => event === 'session_open_timing')).toEqual([]);
  });
});
