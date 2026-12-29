import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

const KEY_MODE = 'kimi-web.running-send-mode';
const KEY_TIP = 'kimi-web.running-send-steer-tip-seen';

function stubStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
    clear: () => map.clear(),
  });
  return map;
}

afterEach(() => {
  vi.resetModules();
});

describe('useRunningSendMode', () => {
  it('defaults to steer when storage is empty', async () => {
    stubStorage();
    const { useRunningSendMode } = await import('../../../src/renderer/client/composables/useRunningSendMode');
    const state = useRunningSendMode();
    expect(state.runningSendMode.value).toBe('steer');
    expect(state.runningSendTipVisible.value).toBe(false);
  });

  it('reads stored queue and steer values and falls back to steer for invalid values', async () => {
    stubStorage({ [KEY_MODE]: 'queue' });
    const queued = await import('../../../src/renderer/client/composables/useRunningSendMode');
    expect(queued.useRunningSendMode().runningSendMode.value).toBe('queue');

    vi.resetModules();
    stubStorage({ [KEY_MODE]: 'steer' });
    const steered = await import('../../../src/renderer/client/composables/useRunningSendMode');
    expect(steered.useRunningSendMode().runningSendMode.value).toBe('steer');

    for (const invalid of ['', 'auto', '1', '0', 'STEER']) {
      vi.resetModules();
      stubStorage({ [KEY_MODE]: invalid });
      const fallback = await import('../../../src/renderer/client/composables/useRunningSendMode');
      expect(fallback.useRunningSendMode().runningSendMode.value).toBe('steer');
    }
  });

  it('shows the composer tip only on the first default-steer trigger and persists dismissal across reloads', async () => {
    const map = stubStorage();
    const first = await import('../../../src/renderer/client/composables/useRunningSendMode');
    const state = first.useRunningSendMode();

    state.noteDefaultRunningSteerTriggered();
    expect(state.runningSendTipVisible.value).toBe(true);
    expect(map.get(KEY_TIP)).toBe('1');

    state.dismissRunningSendTip();
    expect(state.runningSendTipVisible.value).toBe(false);

    state.noteDefaultRunningSteerTriggered();
    expect(state.runningSendTipVisible.value).toBe(false);

    vi.resetModules();
    const reloaded = await import('../../../src/renderer/client/composables/useRunningSendMode');
    const afterReload = reloaded.useRunningSendMode();
    expect(afterReload.runningSendTipVisible.value).toBe(false);
    afterReload.noteDefaultRunningSteerTriggered();
    expect(afterReload.runningSendTipVisible.value).toBe(false);
  });

  it('skips the tip if the user already explicitly saved a mode', async () => {
    stubStorage({ [KEY_MODE]: 'steer' });
    const { useRunningSendMode } = await import('../../../src/renderer/client/composables/useRunningSendMode');
    const state = useRunningSendMode();
    state.noteDefaultRunningSteerTriggered();
    expect(state.runningSendTipVisible.value).toBe(false);
  });

  it('changing the setting dismisses an open tip and persists the mode', async () => {
    const map = stubStorage();
    const { useRunningSendMode } = await import('../../../src/renderer/client/composables/useRunningSendMode');
    const state = useRunningSendMode();
    state.noteDefaultRunningSteerTriggered();
    expect(state.runningSendTipVisible.value).toBe(true);

    state.setRunningSendMode('queue');
    expect(state.runningSendMode.value).toBe('queue');
    expect(state.runningSendTipVisible.value).toBe(false);
    expect(map.get(KEY_MODE)).toBe('queue');
    expect(map.get(KEY_TIP)).toBe('1');

    vi.resetModules();
    const reloaded = await import('../../../src/renderer/client/composables/useRunningSendMode');
    expect(reloaded.useRunningSendMode().runningSendMode.value).toBe('queue');
  });

  it('degrades gracefully when localStorage throws and still only shows the tip once in memory', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    });
    const { useRunningSendMode } = await import('../../../src/renderer/client/composables/useRunningSendMode');
    const state = useRunningSendMode();
    expect(state.runningSendMode.value).toBe('steer');
    expect(() => state.noteDefaultRunningSteerTriggered()).not.toThrow();
    expect(state.runningSendTipVisible.value).toBe(true);
    state.dismissRunningSendTip();
    state.noteDefaultRunningSteerTriggered();
    expect(state.runningSendTipVisible.value).toBe(false);
  });

  it('waits for server preference sync and stays hidden when the server already dismissed the tip', async () => {
    stubStorage();
    const [{ uiPreferences, UI_PREFERENCE_KEYS }, { initClientApi, resetClientApi }, { createFakeKimiWebApi }, { uiPreferencesStore }] = await Promise.all([
      import('../../../src/renderer/core/lib'),
      import('../../../src/renderer/client/client/api'),
      import('../../../src/renderer/client/testing/fakeKimiWebApi'),
      import('../../../src/renderer/client/stores/uiPreferences'),
    ]);
    try {
      let resolveSnapshot!: (value: { revision: number; values: Record<string, unknown> }) => void;
      const snapshot = new Promise<{ revision: number; values: Record<string, unknown> }>((resolve) => {
        resolveSnapshot = resolve;
      });
      initClientApi(createFakeKimiWebApi({ getUiPreferences: () => snapshot }));
      uiPreferences.bind('http://127.0.0.1:59992');
      uiPreferencesStore().synced = false;
      uiPreferencesStore().liveSynced = false;

      const { useRunningSendMode } = await import('../../../src/renderer/client/composables/useRunningSendMode');
      const state = useRunningSendMode();
      state.noteDefaultRunningSteerTriggered();
      expect(state.runningSendTipVisible.value).toBe(false);
      expect(uiPreferences.hasQueued()).toBe(false);

      resolveSnapshot({
        revision: 2,
        values: {
          [UI_PREFERENCE_KEYS.runningSendSteerTipDismissed]: true,
          [UI_PREFERENCE_KEYS.composerRunningSendMode]: 'queue',
        },
      });
      await uiPreferencesStore().refresh();
      await nextTick();

      expect(state.runningSendTipVisible.value).toBe(false);
      expect(state.runningSendMode.value).toBe('queue');
      state.noteDefaultRunningSteerTriggered();
      expect(state.runningSendTipVisible.value).toBe(false);
    } finally {
      resetClientApi();
    }
  });

  it('shows the tip once server sync confirms it is unseen and persists dismissal to uiPreferences', async () => {
    const map = stubStorage();
    const [{ uiPreferences, UI_PREFERENCE_KEYS }, { initClientApi, resetClientApi }, { createFakeKimiWebApi }, { uiPreferencesStore }] = await Promise.all([
      import('../../../src/renderer/core/lib'),
      import('../../../src/renderer/client/client/api'),
      import('../../../src/renderer/client/testing/fakeKimiWebApi'),
      import('../../../src/renderer/client/stores/uiPreferences'),
    ]);
    try {
      initClientApi(createFakeKimiWebApi());
      uiPreferences.bind('http://127.0.0.1:59993');
      uiPreferences.applySnapshot({ revision: 1, values: {} });
      uiPreferencesStore().synced = false;
      uiPreferencesStore().liveSynced = false;

      const { useRunningSendMode } = await import('../../../src/renderer/client/composables/useRunningSendMode');
      const state = useRunningSendMode();
      state.noteDefaultRunningSteerTriggered();
      expect(state.runningSendTipVisible.value).toBe(false);

      uiPreferencesStore().synced = true;
      uiPreferencesStore().liveSynced = true;
      await nextTick();

      expect(state.runningSendTipVisible.value).toBe(true);
      expect(uiPreferences.value(UI_PREFERENCE_KEYS.runningSendSteerTipDismissed)).toBe(true);
      expect(map.get(KEY_TIP)).toBe('1');

      state.dismissRunningSendTip();
      expect(state.runningSendTipVisible.value).toBe(false);
    } finally {
      resetClientApi();
    }
  });

  it('waits for the first live snapshot even when cached preferences are present', async () => {
    const server = 'http://127.0.0.1:59996';
    const map = stubStorage({
      [`kimi-web.ui-preferences:${server}`]: JSON.stringify({ values: {} }),
      [`kimi-web.ui-preferences-imported:${server}`]: '2',
    });
    const [{ uiPreferences, UI_PREFERENCE_KEYS }, { initClientApi, resetClientApi }, { createFakeKimiWebApi }, { uiPreferencesStore }] = await Promise.all([
      import('../../../src/renderer/core/lib'),
      import('../../../src/renderer/client/client/api'),
      import('../../../src/renderer/client/testing/fakeKimiWebApi'),
      import('../../../src/renderer/client/stores/uiPreferences'),
    ]);
    try {
      let resolveSnapshot!: (value: { revision: number; values: Record<string, unknown> }) => void;
      const snapshot = new Promise<{ revision: number; values: Record<string, unknown> }>((resolve) => {
        resolveSnapshot = resolve;
      });
      initClientApi(createFakeKimiWebApi({ getUiPreferences: () => snapshot }));
      uiPreferences.bind(server);
      expect(uiPreferencesStore().synced).toBe(true);
      void uiPreferencesStore().refresh();

      const { useRunningSendMode } = await import('../../../src/renderer/client/composables/useRunningSendMode');
      const state = useRunningSendMode();
      state.noteDefaultRunningSteerTriggered();
      expect(state.runningSendTipVisible.value).toBe(false);

      resolveSnapshot({
        revision: 4,
        values: { [UI_PREFERENCE_KEYS.runningSendSteerTipDismissed]: true },
      });
      await vi.waitFor(() => {
        expect(uiPreferences.value(UI_PREFERENCE_KEYS.runningSendSteerTipDismissed)).toBe(true);
      });
      await nextTick();

      expect(state.runningSendTipVisible.value).toBe(false);
      expect(map.get(KEY_TIP)).toBe('1');
    } finally {
      resetClientApi();
    }
  });
});
