// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import { STORAGE_KEYS } from '@moonshot-ai/app-core/lib';

vi.mock('@moonshot-ai/app-markdown', () => ({
  Markdown: defineComponent({ render: () => h('div') }),
  HistoryImageCacheKey: Symbol('HistoryImageCache'),
  createHistoryImageCache: () => ({}),
  selectEntireTable: () => false,
  tableSelectionContextText: () => null,
  tableSelectionText: () => null,
}));

let app: App | null = null;

afterEach(async () => {
  app?.unmount();
  app = null;
  document.body.innerHTML = '';
  localStorage.clear();
  const { configStore } = await import('@moonshot-ai/app-client/stores');
  configStore().resetConfig();
  const { resetKimiClientDeps } = await import('@moonshot-ai/app-client/client');
  resetKimiClientDeps();
  const { useContextInspector } = await import('@moonshot-ai/app-core');
  useContextInspector().setContextInspectorEnabled(false);
});

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await nextTick();
}

const DESKTOP_BETA = {
  profile: 'desktop' as const,
  enabled: false,
  source: 'default' as const,
  env: 'KIMI_CODE_EXPERIMENTAL_FLAG',
};

function contextInspectorFeature(enabled: boolean): Record<string, unknown> {
  return {
    id: 'context_inspector',
    title: 'Context usage',
    description: 'Context usage',
    stage: 'beta',
    effectTiming: 'immediate',
    env: 'KIMI_CODE_EXPERIMENTAL_CONTEXT_INSPECTOR',
    enabled,
    active: enabled,
    source: enabled ? 'config' : 'default',
    ...(enabled ? { configValue: true } : {}),
  };
}

function metaWith(contextEnabled: boolean): Record<string, unknown> {
  return {
    serverVersion: '1.0.0',
    serverId: 'srv_t',
    startedAt: '2026-01-01T00:00:00Z',
    homeDir: '/home',
    capabilities: {},
    openInApps: [],
    dangerousBypassAuth: false,
    experimentalFlags: { context_inspector: contextEnabled },
    experimentalBeta: DESKTOP_BETA,
    experimentalFeatures: [contextInspectorFeature(contextEnabled)],
    backend: 'v2',
    webTitle: '',
  };
}

interface ExperimentalPatch {
  readonly experimental?: { readonly desktop?: Readonly<Record<string, boolean>> };
}

it('renders the context usage switch in Lab and writes the profile bucket when toggled', async () => {
  let contextEnabled = false;
  const setConfig = vi.fn<(patch: ExperimentalPatch) => Promise<Record<string, unknown>>>(
    (patch) => {
      contextEnabled = patch.experimental?.desktop?.['context_inspector'] === true;
      return Promise.resolve({ providers: {} });
    },
  );
  const getConfig = vi.fn<() => Promise<unknown>>().mockResolvedValue({ providers: {} });
  const getMeta = vi.fn<() => Promise<unknown>>(() => Promise.resolve(metaWith(contextEnabled)));

  const { IconResolverKey } = await import('@moonshot-ai/app-ui');
  const { KimiI18nKey } = await import('@moonshot-ai/app-i18n');
  const { setKimiClientDeps } = await import('@moonshot-ai/app-client/client');
  const { clientPinia } = await import('@moonshot-ai/app-client/stores');
  const { useContextInspector } = await import('@moonshot-ai/app-core');
  const { default: i18n } = await import('../../src/renderer/i18n');
  const { default: SettingsDialog } = await import(
    '../../src/renderer/components/settings/SettingsDialog.vue'
  );

  i18n.global.locale.value = 'zh';
  useContextInspector().setContextInspectorEnabled(false);
  setKimiClientDeps({
    api: () => ({ setConfig, getConfig, getMeta }) as never,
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

  const { configStore } = await import('@moonshot-ai/app-client/stores');
  const store = configStore();
  store.experimentalBeta = DESKTOP_BETA;
  store.experimentalFeatures = [contextInspectorFeature(false)] as never;
  await flush();

  const labTabButton = [...document.querySelectorAll<HTMLButtonElement>('button.tab')].find((btn) =>
    btn.textContent?.includes('实验室'),
  );
  expect(labTabButton).not.toBeUndefined();
  labTabButton!.click();
  await flush();

  const contextSwitch = document.querySelector<HTMLButtonElement>(
    'button[role="switch"][aria-label="上下文用量"]',
  )!;
  expect(contextSwitch).not.toBeNull();
  expect(contextSwitch.getAttribute('aria-checked')).toBe('false');
  expect(useContextInspector().contextInspectorEnabled.value).toBe(false);

  contextSwitch.click();
  await vi.waitFor(() => {
    expect(setConfig).toHaveBeenCalledWith({
      experimental: { desktop: { context_inspector: true } },
    });
  });
  await flush();

  expect(contextSwitch.getAttribute('aria-checked')).toBe('true');
  expect(useContextInspector().contextInspectorEnabled.value).toBe(true);
  expect(localStorage.getItem(STORAGE_KEYS.contextInspector)).toBeNull();

  contextSwitch.click();
  await vi.waitFor(() => {
    expect(setConfig).toHaveBeenCalledWith({
      experimental: { desktop: { context_inspector: false } },
    });
  });
  await flush();

  expect(contextSwitch.getAttribute('aria-checked')).toBe('false');
  expect(useContextInspector().contextInspectorEnabled.value).toBe(false);
  expect(localStorage.getItem(STORAGE_KEYS.contextInspector)).toBeNull();
}, 60_000);
