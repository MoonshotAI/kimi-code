import { beforeEach, describe, expect, it, vi } from 'vitest';

const fakes = vi.hoisted(() => ({
  activeSessionId: undefined as string | undefined,
  whenMainConversationLoaded: vi.fn<(sessionId: string) => Promise<void>>(),
}));

vi.mock('../../../src/renderer/client/stores/sessions', () => ({
  sessionsStore: () => ({ activeSessionId: fakes.activeSessionId }),
}));
vi.mock('../../../src/renderer/client/composables/useMainConversation', () => ({
  useMainConversation: () => ({ whenMainConversationLoaded: fakes.whenMainConversationLoaded }),
}));

import { whenActiveSessionShown } from '../../../src/renderer/client/composables/whenActiveSessionShown';

describe('whenActiveSessionShown', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    fakes.activeSessionId = 'session-1';
    return () => vi.useRealTimers();
  });

  function track(): () => boolean {
    let done = false;
    void whenActiveSessionShown().then(() => {
      done = true;
    });
    return () => done;
  }

  it('waits for the conversation of the active session', async () => {
    let load = (): void => {};
    fakes.whenMainConversationLoaded.mockReturnValue(new Promise((resolve) => {
      load = resolve;
    }));
    const shown = track();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(shown()).toBe(false);

    load();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(shown()).toBe(true);
  });

  it('stops waiting when the conversation never loads', async () => {
    fakes.whenMainConversationLoaded.mockReturnValue(new Promise(() => {}));
    const shown = track();

    await vi.advanceTimersByTimeAsync(10_000);

    expect(shown()).toBe(true);
  });

  it('does not wait for a conversation when no session is active', async () => {
    fakes.activeSessionId = undefined;
    const shown = track();

    await vi.advanceTimersByTimeAsync(1_000);

    expect(shown()).toBe(true);
  });
});
