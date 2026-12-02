// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';

vi.mock('@moonshot-ai/app-markdown', () => ({
  Markdown: defineComponent({ render: () => h('div') }),
  HistoryImageCacheKey: Symbol('HistoryImageCache'),
  createHistoryImageCache: () => ({}),
  selectEntireTable: () => false,
  tableSelectionContextText: () => null,
  tableSelectionText: () => null,
}));

let app: App | null = null;

afterEach(() => {
  app?.unmount();
  app = null;
  document.body.innerHTML = '';
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await nextTick();
}

function serverFeature(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    title: id,
    description: id,
    stage: 'experimental',
    effectTiming: 'immediate',
    env: `KIMI_CODE_EXPERIMENTAL_${id.toUpperCase()}`,
    enabled: false,
    active: false,
    source: 'default',
    ...overrides,
  };
}

const DESKTOP_BETA = {
  profile: 'desktop' as const,
  enabled: false,
  source: 'default' as const,
  env: 'KIMI_CODE_EXPERIMENTAL_FLAG',
};

async function mountLab(setConfig: ReturnType<typeof vi.fn>): Promise<void> {
  vi.stubGlobal('kimiDesktop', {
    onUpdateStatus: () => () => {},
    getUpdateStatus: () => Promise.resolve({ state: 'idle' }),
  });
  const { IconResolverKey } = await import('@moonshot-ai/app-ui');
  const { KimiI18nKey } = await import('@moonshot-ai/app-i18n');
  const { setKimiClientDeps } = await import('@moonshot-ai/app-client/client');
  const { clientPinia, configStore } = await import('@moonshot-ai/app-client/stores');
  const { default: i18n } = await import('../../src/renderer/i18n');
  const { default: SettingsDialog } = await import(
    '../../src/renderer/components/settings/SettingsDialog.vue'
  );

  setKimiClientDeps({
    api: () =>
      ({
        setConfig,
        getConfig: () => Promise.resolve({ providers: {} }),
        getMeta: () => Promise.resolve({
          serverVersion: '1.0.0',
          serverId: 'srv_t',
          startedAt: '2026-01-01T00:00:00Z',
          homeDir: '/home',
          capabilities: {},
          openInApps: [],
          dangerousBypassAuth: false,
          experimentalFlags: {},
          experimentalBeta: DESKTOP_BETA,
          experimentalFeatures: [
            serverFeature('notify_user', { effectTiming: 'next-session' }),
            serverFeature('prompt_prediction', { stage: 'beta' }),
            serverFeature('context_inspector', { stage: 'beta' }),
            serverFeature('wait_for', { stage: 'ga', enabled: true, active: true }),
            serverFeature('session_mentions'),
            serverFeature('sidebar_multi_tab'),
            serverFeature('tower', { effectTiming: 'restart' }),
            serverFeature('micro_compaction'),
          ],
          backend: 'v2',
          webTitle: '',
        }),
      }) as never,
    t: (key: string) => key,
  } as never);

  const host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () =>
      h(SettingsDialog, {
        colorScheme: 'light',
        fontScale: 'medium',
        notify: false,
        notifySound: false,
        onFetchUsage: () => Promise.resolve({ kind: 'error' }) as never,
      }),
  });
  app.use(i18n);
  app.use(clientPinia);
  app.provide(KimiI18nKey, { t: (key: string) => key });
  app.provide(IconResolverKey, () => defineComponent({ render: () => h('svg') }));
  app.mount(host);
  await flush();

  const store = configStore();
  store.experimentalBeta = DESKTOP_BETA;
  store.experimentalFeatures = [
    serverFeature('notify_user', { effectTiming: 'next-session' }),
    serverFeature('prompt_prediction', { stage: 'beta' }),
    serverFeature('context_inspector', { stage: 'beta' }),
    serverFeature('wait_for', { stage: 'ga', enabled: true, active: true }),
    serverFeature('session_mentions'),
    serverFeature('sidebar_multi_tab'),
    serverFeature('tower', { effectTiming: 'restart' }),
    serverFeature('micro_compaction'),
  ] as never;
  store.config = { providers: {}, promptOptimizer: { effort: 'low', timeoutMs: 20000 } } as never;
  await flush();

  const tab = [...document.querySelectorAll<HTMLElement>('.settings-tabs button')].find((el) =>
    el.textContent?.includes('Lab'),
  );
  expect(tab, 'Lab tab button').toBeDefined();
  tab!.click();
  await flush();
}

function switchByLabel(label: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('[role="switch"]')].find(
    (el) => el.getAttribute('aria-label') === label,
  );
  expect(found, `switch labelled ${label}`).toBeDefined();
  return found!;
}

describe('SettingsDialog Lab tab', () => {
  it('renders the Beta group with its master switch and every server-driven row', async () => {
    const setConfig = vi.fn<() => Promise<Record<string, unknown>>>(() =>
      Promise.resolve({ providers: {} }),
    );
    await mountLab(setConfig);

    const text = document.body.textContent;
    expect(text).toContain('Beta');
    expect(text).toContain('Experimental');
    expect(text).toContain('Context usage');
    expect(text).toContain('Prompt prediction');
    expect(text).toContain('Progress updates');
    expect(text).toContain('Wait for background tasks');
    expect(text).toContain('Session mentions');
    expect(text).toContain('Tabbed session list');
    expect(text).toContain('Tower multi-agent mode');
    expect(text).toContain('Prompt Optimizer');
  }, 60_000);

  it('writes a Lab toggle into the active profile bucket', async () => {
    const setConfig = vi.fn<() => Promise<Record<string, unknown>>>(() =>
      Promise.resolve({ providers: {} }),
    );
    await mountLab(setConfig);

    switchByLabel('Progress updates').click();
    await flush();

    expect(setConfig).toHaveBeenCalledWith({
      experimental: { desktop: { notify_user: true } },
    });
  }, 60_000);

  it('gives a flag with no dedicated row a working toggle', async () => {
    const setConfig = vi.fn<() => Promise<Record<string, unknown>>>(() =>
      Promise.resolve({ providers: {} }),
    );
    await mountLab(setConfig);

    expect(document.body.textContent).toContain('All experimental features');

    switchByLabel('micro_compaction').click();
    await flush();

    expect(setConfig).toHaveBeenCalledWith({
      experimental: { desktop: { micro_compaction: true } },
    });
  }, 60_000);

  it('asks for confirmation before enabling the Beta master and writes only after it is accepted', async () => {
    const setConfig = vi.fn<() => Promise<Record<string, unknown>>>(() =>
      Promise.resolve({ providers: {} }),
    );
    await mountLab(setConfig);

    const { useConfirmDialog } = await import('@moonshot-ai/app-client/composables');
    const dialog = useConfirmDialog();

    switchByLabel('Enable all Beta features').click();
    await flush();

    expect(dialog.current.value?.title).toBe('Enable all Beta features');
    expect(dialog.current.value?.message).toContain('new Beta features added later');
    expect(dialog.current.value?.confirmLabel).toBe('Enable all');
    expect(dialog.current.value?.variant).toBe('primary');
    expect(setConfig).not.toHaveBeenCalled();

    dialog.settle(true);
    await vi.waitFor(() => {
      expect(setConfig).toHaveBeenCalledWith({ experimental: { desktop: { beta: true } } });
    });
  }, 60_000);

  it('saves the prompt optimizer settings through the store', async () => {
    const setConfig = vi.fn<() => Promise<Record<string, unknown>>>(() =>
      Promise.resolve({ providers: {} }),
    );
    await mountLab(setConfig);

    const save = [...document.querySelectorAll<HTMLElement>('button')].find((el) =>
      el.textContent?.includes('Save optimizer settings'),
    );
    expect(save, 'prompt optimizer save button').toBeDefined();
    save!.click();
    await flush();

    expect(setConfig).toHaveBeenCalledWith({
      promptOptimizer: { effort: 'low', timeoutMs: 20000 },
    });
  }, 60_000);
});
