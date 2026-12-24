import { effectScope, nextTick, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useContextUsage } from '../../../src/renderer/client/composables';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import type { KimiWebApi, SessionContextSummary } from '../../../src/renderer/core/api';

function summary(sessionId: string, used: number): SessionContextSummary {
  return { session_id: sessionId, agent_id: 'main', captured_at: 0, tokens: { used, max: 1000 }, groups: [] } as unknown as SessionContextSummary;
}

const flush = async () => {
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

describe('context usage card data', () => {
  const load = vi.fn<(sessionId: string) => Promise<SessionContextSummary>>();
  let scope: ReturnType<typeof effectScope>;

  beforeEach(() => {
    load.mockReset();
    load.mockImplementation(async (sessionId) => summary(sessionId, 10));
    initClientApi({ ...createFakeKimiWebApi(), getSessionContextSummary: load } as unknown as KimiWebApi);
    scope = effectScope();
  });
  afterEach(() => {
    scope.stop();
    resetClientApi();
  });

  function setup() {
    const open = ref(false);
    const sessionId = ref<string | undefined>('one');
    const used = ref(10);
    const running = ref(false);
    const compacting = ref(false);
    const turns = ref<unknown[]>([{}]);
    const onSessionChange = vi.fn(() => { open.value = false; });
    const onRefreshed = vi.fn();
    const usage = scope.run(() => useContextUsage({ open, sessionId, used: () => used.value, running, compacting, turns, onSessionChange, onRefreshed }))!;
    return { open, sessionId, used, running, compacting, turns, onSessionChange, onRefreshed, ...usage };
  }

  it('loads only while the card is open, and again when the usage changes', async () => {
    const card = setup();
    card.used.value = 11;
    await flush();
    expect(load).not.toHaveBeenCalled();

    card.open.value = true;
    await flush();
    expect(card.snapshot.value?.session_id).toBe('one');
    expect(card.loading.value).toBe(false);
    expect(card.onRefreshed).toHaveBeenCalledTimes(1);

    card.used.value = 12;
    await flush();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('keeps the numbers on screen when compaction starts and reloads when it ends', async () => {
    const card = setup();
    card.open.value = true;
    await flush();
    card.compacting.value = true;
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
    card.compacting.value = false;
    await flush();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('shows why loading failed', async () => {
    load.mockRejectedValueOnce(new Error('server is away'));
    const card = setup();
    card.open.value = true;
    await flush();
    expect(card.error.value).toBe('server is away');
    expect(card.loading.value).toBe(false);
  });

  it('drops a late answer for the session the user already left', async () => {
    let answer: (value: SessionContextSummary) => void = () => {};
    load.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const card = setup();
    card.open.value = true;
    await flush();
    expect(card.loading.value).toBe(true);
    card.sessionId.value = 'two';
    await flush();
    expect(card.onSessionChange).toHaveBeenCalledTimes(1);
    answer(summary('one', 99));
    await flush();
    expect(card.snapshot.value).toBeNull();
    expect(card.loading.value).toBe(false);
  });

  it('offers to compact only when there is something to compact', () => {
    const card = setup();
    expect(card.canCompact.value).toBe(false);
    card.open.value = true;
    expect(card.canCompact.value).toBe(true);
    card.turns.value = [];
    expect(card.canCompact.value).toBe(false);
    card.running.value = true;
    expect(card.canCompact.value).toBe(true);
  });
});
