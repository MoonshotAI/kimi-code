// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFakeKimiWebApi } from '../../src/renderer/client/testing';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';

vi.mock('../../src/renderer/markdown', () => ({
  Markdown: defineComponent({ render: () => h('div') }),
  HistoryImageCacheKey: Symbol('HistoryImageCache'),
  createHistoryImageCache: () => ({}),
}));

const KEY = 'kimi-web.inline-slash-trigger';
let app: App | null = null;
let stopClient: () => void = () => {};

afterEach(async () => {
  stopClient();
  app?.unmount();
  app = null;
  document.body.innerHTML = '';
  const { useInlineSlashTrigger } = await import('../../src/renderer/client/composables');
  useInlineSlashTrigger().setInlineSlashTrigger(true);
  localStorage.clear();
  const { configStore } = await import('../../src/renderer/client/stores');
  configStore().resetConfig();
  const { resetClientApi, resetKimiClientDeps } = await import('../../src/renderer/client/client');
  resetClientApi();
  resetKimiClientDeps();
});

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await nextTick();
}

async function mountSettings(options?: { config?: import('../../src/renderer/core/api/types').AppConfig | null; onUpdateConfig?: (patch: unknown) => void }) {
  vi.stubGlobal('kimiDesktop', undefined);
  const { IconResolverKey } = await import('../../src/renderer/ui');
  const { KimiI18nKey } = await import('../../src/renderer/i18n');
  const { initClientApi, setKimiClientDeps, startKimiClient } = await import('../../src/renderer/client/client');
  const { clientPinia } = await import('../../src/renderer/client/stores');
  const { default: i18n } = await import('../../src/renderer/locale');
  const { default: SettingsDialog } = await import(
    '../../src/renderer/components/settings/SettingsDialog.vue'
  );
  i18n.global.locale.value = 'zh';
  initClientApi(createFakeKimiWebApi({ setConfig: vi.fn().mockResolvedValue({ providers: {} }), getMeta: vi.fn().mockResolvedValue(null) } as never));
  setKimiClientDeps({ t: (key: string) => key } as never);
  stopClient = startKimiClient();

  const host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () =>
      h(SettingsDialog, {
        colorScheme: 'light',
        fontScale: 'medium',
        notify: false,
        notifySound: false,
        config: options?.config ?? null,
        onFetchUsage: async () => ({ kind: 'error' }) as never,
        ...(options?.onUpdateConfig === undefined ? {} : { onUpdateConfig: options.onUpdateConfig }),
      }),
  });
  app.use(i18n);
  app.use(clientPinia);
  app.provide(KimiI18nKey, { t: (key: string) => key });
  app.provide(IconResolverKey, () => defineComponent({ render: () => h('svg') }));
  app.mount(host);
  await flush();
}

describe('SettingsDialog Composer inline slash switch', () => {
  async function openComposerSection(): Promise<HTMLElement> {
    const { default: i18n } = await import('../../src/renderer/locale');
    const agentLabel = i18n.global.t('settings.tabs.agent');
    const agentTab = [...document.querySelectorAll<HTMLButtonElement>('button.tab')].find((btn) =>
      btn.textContent?.includes(agentLabel),
    )!;
    agentTab.click();
    await flush();
    const panel = [...document.querySelectorAll<HTMLElement>('section.panel')].find(
      (el) => el.style.display !== 'none',
    )!;
    const section = [...panel.querySelectorAll<HTMLElement>('section')].find((sec) =>
      [...sec.querySelectorAll('h3')].some((heading) => heading.textContent?.includes('输入框')),
    )!;
    expect(section).toBeDefined();
    return section;
  }

  it('renders ON by default under Agent -> Composer and persists toggles across remounts', async () => {
    await mountSettings();
    const composerSection = await openComposerSection();
    expect(composerSection.textContent).toContain('在正文中输入 / 打开技能列表，选中后插入技能标签');

    const toggle = () =>
      composerSection.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="正文中使用 / 唤起技能"]')!;
    expect(toggle().getAttribute('aria-checked')).toBe('true');
    expect(localStorage.getItem(KEY)).toBeNull();

    toggle().click();
    await flush();
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    expect(localStorage.getItem(KEY)).toBe('0');

    app?.unmount();
    app = null;
    await mountSettings();
    const remountedSection = await openComposerSection();
    const remountedSwitch = remountedSection.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="正文中使用 / 唤起技能"]',
    )!;
    expect(remountedSwitch.getAttribute('aria-checked')).toBe('false');

    remountedSwitch.click();
    await flush();
    expect(remountedSwitch.getAttribute('aria-checked')).toBe('true');
    expect(localStorage.getItem(KEY)).toBe('1');
  }, 60_000);

  it('toggles prompt prediction under Agent -> Composer and emits promptPrediction config patches', async () => {
    const onUpdateConfig = vi.fn();
    await mountSettings({ config: { providers: {} }, onUpdateConfig });
    const composerSection = await openComposerSection();
    const switchButton = () => composerSection.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="提示词预测"]',
    )!;
    expect(switchButton().getAttribute('aria-checked')).toBe('true');
    expect(composerSection.textContent).toContain('回合结束且会话空闲时预测下一条提示词');

    switchButton().click();
    await flush();
    expect(onUpdateConfig).toHaveBeenCalledWith({ promptPrediction: { enabled: false } });

    app?.unmount();
    app = null;
    onUpdateConfig.mockClear();
    await mountSettings({ config: { providers: {}, promptPrediction: { enabled: false } }, onUpdateConfig });
    const disabledSection = await openComposerSection();
    const disabledSwitch = disabledSection.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="提示词预测"]',
    )!;
    expect(disabledSwitch.getAttribute('aria-checked')).toBe('false');
    disabledSwitch.click();
    await flush();
    expect(onUpdateConfig).toHaveBeenCalledWith({ promptPrediction: { enabled: true } });
  });
});
