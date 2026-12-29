// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import { initClientApi, resetClientApi, resetKimiClientDeps, setKimiClientDeps, startKimiClient } from '../../src/renderer/client/client';
import { useInlineSlashTrigger } from '../../src/renderer/client/composables';
import { clientPinia, configStore } from '../../src/renderer/client/stores';
import { createFakeKimiWebApi } from '../../src/renderer/client/testing';
import { KimiI18nKey } from '../../src/renderer/i18n';
import { i18n } from '../../src/renderer/locale';
import SettingsDialog from '../../src/renderer/components/settings/SettingsDialog.vue';
import { IconResolverKey } from '../../src/renderer/ui';

const KEY = 'kimi-web.inline-slash-trigger';
let app: App | null = null;
let stopClient: () => void = () => {};

afterEach(() => {
  stopClient();
  app?.unmount();
  app = null;
  document.body.innerHTML = '';
  useInlineSlashTrigger().setInlineSlashTrigger(true);
  localStorage.clear();
  configStore().resetConfig();
  resetClientApi();
  resetKimiClientDeps();
});

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await nextTick();
}

async function mountSettings() {
  vi.stubGlobal('kimiDesktop', undefined);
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
        onFetchUsage: async () => ({ kind: 'error' }) as never,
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
});
