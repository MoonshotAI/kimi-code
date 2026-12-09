// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFakeKimiWebApi } from '@moonshot-ai/app-client/testing';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import { STORAGE_KEYS } from '@moonshot-ai/app-core/lib';
import { useConfirmDialog } from '@moonshot-ai/app-client/composables';
import { ConfirmDialogHost } from '@moonshot-ai/app-components';

vi.mock('@moonshot-ai/app-markdown', () => ({
  Markdown: defineComponent({ render: () => h('div') }),
  HistoryImageCacheKey: Symbol('HistoryImageCache'),
  createHistoryImageCache: () => ({}),
}));

let app: App | null = null;

afterEach(async () => {
  useConfirmDialog().settle(false);
  app?.unmount();
  app = null;
  document.body.innerHTML = '';
  localStorage.clear();
  const { configStore } = await import('@moonshot-ai/app-client/stores');
  configStore().resetConfig();
  const { resetClientApi, resetKimiClientDeps } = await import('@moonshot-ai/app-client/client');
  resetClientApi();
  resetKimiClientDeps();
});

async function flush(): Promise<void> {
  for (let i = 0; i < 16; i++) {
    await Promise.resolve();
    await nextTick();
  }
}

describe('SettingsDialog Lab two-tier layout', () => {
  it('renders Beta (context_inspector, prompt_prediction) and Experimental (notify_user, wait_for, session_mentions, sidebar_multi_tab, tower)', async () => {
    vi.stubGlobal('kimiDesktop', undefined);
    const setConfig = vi.fn().mockResolvedValue({ providers: {} });
    const getMeta = vi.fn().mockResolvedValue(null);

    const { IconResolverKey } = await import('@moonshot-ai/app-ui');
    const { KimiI18nKey } = await import('@moonshot-ai/app-i18n');
    const { initClientApi, setKimiClientDeps } = await import('@moonshot-ai/app-client/client');
    const { useContextInspector, useSidebarTabs } = await import('@moonshot-ai/app-core/composables');
    const { clientPinia, configStore } = await import('@moonshot-ai/app-client/stores');
    const { default: i18n } = await import('../../src/renderer/i18n');
    const { default: SettingsDialog } = await import(
      '../../src/renderer/components/settings/SettingsDialog.vue'
    );

    i18n.global.locale.value = 'zh';
    useSidebarTabs().setSidebarTabs(false);
    useContextInspector().setContextInspectorEnabled(false);

    initClientApi(createFakeKimiWebApi({ setConfig, getMeta } as never));
    setKimiClientDeps({
      t: (key: string) => key,
    });

    configStore().experimentalBeta = {
      profile: 'desktop',
      enabled: false,
      source: 'default',
      env: 'KIMI_CODE_EXPERIMENTAL_FLAG',
    };
    configStore().experimentalFeatures = [
      {
        id: 'context_inspector',
        title: 'Context usage',
        description: 'Context inspector',
        env: 'KIMI_CODE_EXPERIMENTAL_CONTEXT_INSPECTOR',
        stage: 'beta',
        effectTiming: 'immediate',
        enabled: false,
        active: false,
        source: 'config',
        configValue: false,
      },
      {
        id: 'prompt_prediction',
        title: 'Prompt prediction',
        description: 'Next prompt placeholder',
        env: 'KIMI_CODE_EXPERIMENTAL_PROMPT_PREDICTION',
        stage: 'beta',
        effectTiming: 'immediate',
        enabled: false,
        active: false,
        source: 'default',
      },
      {
        id: 'notify_user',
        title: 'Progress updates',
        description: 'Progress updates',
        env: 'KIMI_CODE_EXPERIMENTAL_NOTIFY_USER',
        stage: 'experimental',
        effectTiming: 'next-session',
        enabled: false,
        active: false,
        source: 'config',
        configValue: false,
      },
      {
        id: 'wait_for',
        title: 'WaitFor tool',
        description: 'Wait for background tasks',
        env: 'KIMI_CODE_EXPERIMENTAL_WAIT_FOR',
        stage: 'experimental',
        effectTiming: 'immediate',
        enabled: false,
        active: false,
        source: 'default',
      },
      {
        id: 'session_mentions',
        title: 'Session mentions',
        description: 'Reference sessions',
        env: 'KIMI_CODE_EXPERIMENTAL_SESSION_MENTIONS',
        stage: 'experimental',
        effectTiming: 'immediate',
        enabled: false,
        active: false,
        source: 'default',
      },
      {
        id: 'sidebar_multi_tab',
        title: 'Tabbed session list',
        description: 'Open / Done / Projects tabs',
        env: 'KIMI_CODE_EXPERIMENTAL_SIDEBAR_MULTI_TAB',
        stage: 'experimental',
        effectTiming: 'immediate',
        enabled: false,
        active: false,
        source: 'default',
      },
      {
        id: 'tower',
        title: 'Tower mode',
        description: 'Multi-agent mode',
        env: 'KIMI_CODE_EXPERIMENTAL_TOWER',
        stage: 'experimental',
        effectTiming: 'restart',
        enabled: true,
        active: false,
        source: 'config',
        configValue: true,
      },
      {
        id: 'read_media_merged',
        title: 'Merged Read tool',
        description: 'Merged Read tool',
        env: 'KIMI_CODE_EXPERIMENTAL_READ_MEDIA_MERGED',
        stage: 'experimental',
        effectTiming: 'immediate',
        enabled: false,
        active: false,
        source: 'default',
      },
    ];
    configStore().experimentalFlags = {
      context_inspector: false,
      prompt_prediction: false,
      notify_user: false,
      wait_for: false,
      read_media_merged: false,
      session_mentions: false,
      sidebar_multi_tab: false,
      tower: false,
    };

    const host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () =>
        h('div', [
          h(SettingsDialog, {
            colorScheme: 'light',
            fontScale: 'medium',
            notify: false,
            notifySound: false,
            onFetchUsage: async () => ({ kind: 'error' }) as never,
          }),
          h(ConfirmDialogHost),
        ]),
    });
    app.use(i18n);
    app.use(clientPinia);
    app.provide(KimiI18nKey, { t: (key: string) => key });
    app.provide(IconResolverKey, () => defineComponent({ render: () => h('svg') }));
    app.mount(host);
    await flush();

    const generalPanel = document.querySelectorAll('section.panel')[0]!;
    expect(
      generalPanel.querySelector('button[role="switch"][aria-label="多标签页的会话列表"]'),
    ).toBeNull();

    const labTabButton = [...document.querySelectorAll<HTMLButtonElement>('button.tab')].find((btn) =>
      btn.textContent?.includes('实验室'),
    );
    expect(labTabButton).not.toBeUndefined();
    labTabButton!.click();
    await flush();

    const bodyText = document.body.textContent ?? '';
    expect(bodyText).toContain('Beta 功能');
    expect(bodyText).toContain('即将推出的新功能，可能不稳定');
    expect(bodyText).toContain('实验性功能');
    expect(bodyText).toContain('Agent 体验与形态探索，尚未定型，可能不稳定');
    expect(bodyText).not.toContain('抢先体验');
    expect(bodyText).not.toContain('先锋探索');
    expect(bodyText).toContain('重启 Kimi Code 后生效');

    const labPanel = [...document.querySelectorAll<HTMLElement>('section.panel')].find(
      (el) => el.style.display !== 'none',
    )!;
    const labSections = labPanel.querySelectorAll('section.sec');
    expect(labSections).toHaveLength(2);
    expect(
      labSections[0]!.querySelector('.lab-beta-toggle-label')?.textContent,
    ).toBe('全部');
    expect(
      labSections[0]!.querySelector('.lab-sec-head button[role="switch"][aria-label="开启全部 Beta 功能"]'),
    ).not.toBeNull();
    expect(
      labSections[0]!.querySelector('.settings-group button[role="switch"][aria-label="开启全部 Beta 功能"]'),
    ).toBeNull();
    expect(labSections[0]!.querySelectorAll('.settings-group .row')).toHaveLength(2);
    expect(labSections[1]!.querySelectorAll('.settings-group .row')).toHaveLength(6);

    const betaMasterSwitch = document.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="开启全部 Beta 功能"]',
    )!;
    const contextSwitch = document.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="上下文用量"]',
    )!;
    const promptPredictionSwitch = document.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="提示词预测"]',
    )!;
    const notifySwitch = document.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="进展更新"]',
    )!;
    const waitForSwitch = document.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="等待后台任务"]',
    )!;
    const readMediaMergedSwitch = document.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="统一读取图片和视频"]',
    )!;
    const sessionMentionsSwitch = document.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="引用会话"]',
    )!;
    const sidebarTabsSwitch = document.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="多标签页的会话列表"]',
    )!;
    const towerSwitch = document.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Tower 多 Agent 协作模式"]',
    )!;

    expect(contextSwitch.getAttribute('aria-checked')).toBe('false');
    expect(promptPredictionSwitch.getAttribute('aria-checked')).toBe('false');
    expect(notifySwitch.getAttribute('aria-checked')).toBe('false');
    expect(waitForSwitch.getAttribute('aria-checked')).toBe('false');
    expect(readMediaMergedSwitch.getAttribute('aria-checked')).toBe('false');
    expect(sessionMentionsSwitch.getAttribute('aria-checked')).toBe('false');
    expect(sidebarTabsSwitch.getAttribute('aria-checked')).toBe('false');
    expect(towerSwitch.getAttribute('aria-checked')).toBe('true');

    betaMasterSwitch.click();
    await flush();
    document.querySelector<HTMLButtonElement>('.confirm-dialog__cancel')!.click();
    await flush();
    expect(setConfig).not.toHaveBeenCalled();
    expect(betaMasterSwitch.getAttribute('aria-checked')).toBe('false');

    const enableAllBeta = async (): Promise<void> => {
      betaMasterSwitch.click();
      await flush();
      const confirmDialog = document.querySelector<HTMLElement>('.confirm-dialog__message');
      expect(confirmDialog?.textContent).toContain('后续新增的 Beta 功能也会默认开启');
      expect(confirmDialog?.textContent).toContain('Beta 功能可能不稳定');
      document.querySelector<HTMLButtonElement>('.confirm-dialog__confirm')!.click();
      await vi.waitFor(() => expect(betaMasterSwitch.getAttribute('aria-checked')).toBe('true'));
      await flush();
    };
    await enableAllBeta();

    expect(setConfig).toHaveBeenLastCalledWith({ experimental: { desktop: { beta: true } } });
    expect(contextSwitch.getAttribute('aria-checked')).toBe('true');
    expect(contextSwitch.disabled).toBe(false);
    expect(promptPredictionSwitch.getAttribute('aria-checked')).toBe('true');
    expect(promptPredictionSwitch.disabled).toBe(false);
    expect(notifySwitch.getAttribute('aria-checked')).toBe('false');
    expect(notifySwitch.disabled).toBe(false);
    expect(localStorage.getItem(STORAGE_KEYS.contextInspector)).toBeNull();

    contextSwitch.click();
    await vi.waitFor(() => expect(contextSwitch.getAttribute('aria-checked')).toBe('false'));
    expect(setConfig).toHaveBeenLastCalledWith({
      experimental: { desktop: { beta: false, context_inspector: false, prompt_prediction: true } },
    });
    expect(betaMasterSwitch.getAttribute('aria-checked')).toBe('false');
    expect(promptPredictionSwitch.getAttribute('aria-checked')).toBe('true');

    contextSwitch.click();
    await vi.waitFor(() => expect(contextSwitch.getAttribute('aria-checked')).toBe('true'));
    expect(betaMasterSwitch.getAttribute('aria-checked')).toBe('false');

    await enableAllBeta();
    contextSwitch.click();
    promptPredictionSwitch.click();
    await vi.waitFor(() => expect(promptPredictionSwitch.getAttribute('aria-checked')).toBe('false'));
    expect(setConfig).toHaveBeenLastCalledWith({
      experimental: { desktop: { prompt_prediction: false } },
    });
    expect(contextSwitch.getAttribute('aria-checked')).toBe('false');
    expect(betaMasterSwitch.getAttribute('aria-checked')).toBe('false');

    contextSwitch.click();
    await flush();
    expect(setConfig).toHaveBeenCalledWith({
      experimental: { desktop: { context_inspector: true } },
    });
    expect(contextSwitch.getAttribute('aria-checked')).toBe('true');
    expect(localStorage.getItem(STORAGE_KEYS.contextInspector)).toBeNull();

    notifySwitch.click();
    await flush();
    expect(setConfig).toHaveBeenCalledWith({ experimental: { desktop: { notify_user: true } } });
    expect(notifySwitch.getAttribute('aria-checked')).toBe('true');

    waitForSwitch.click();
    await flush();
    expect(setConfig).toHaveBeenCalledWith({ experimental: { desktop: { wait_for: true } } });
    expect(waitForSwitch.getAttribute('aria-checked')).toBe('true');

    readMediaMergedSwitch.click();
    await flush();
    expect(setConfig).toHaveBeenCalledWith({ experimental: { desktop: { read_media_merged: true } } });
    expect(readMediaMergedSwitch.getAttribute('aria-checked')).toBe('true');

    sessionMentionsSwitch.click();
    await flush();
    expect(setConfig).toHaveBeenCalledWith({
      experimental: { desktop: { session_mentions: true } },
    });
    expect(sessionMentionsSwitch.getAttribute('aria-checked')).toBe('true');
    expect(localStorage.getItem(STORAGE_KEYS.sessionMentions)).toBeNull();

    sidebarTabsSwitch.click();
    await flush();
    expect(setConfig).toHaveBeenCalledWith({
      experimental: { desktop: { sidebar_multi_tab: true } },
    });
    expect(sidebarTabsSwitch.getAttribute('aria-checked')).toBe('true');
    expect(useSidebarTabs().sidebarTabs.value).toBe(true);
    expect(localStorage.getItem(STORAGE_KEYS.sidebarMultiTab)).toBeNull();

    promptPredictionSwitch.click();
    await flush();

    expect(setConfig).toHaveBeenCalledWith({
      experimental: { desktop: { prompt_prediction: true } },
    });
    expect(promptPredictionSwitch.getAttribute('aria-checked')).toBe('true');

    configStore().experimentalFeatures = configStore().experimentalFeatures.map((feature) =>
      feature.id === 'prompt_prediction' || feature.id === 'wait_for'
        ? { ...feature, enabled: true, active: true, source: 'env' }
        : feature,
    );
    await flush();

    expect(promptPredictionSwitch.disabled).toBe(true);
    expect(waitForSwitch.disabled).toBe(true);
    expect(document.body.textContent).toContain('KIMI_CODE_EXPERIMENTAL_PROMPT_PREDICTION');
    expect(document.body.textContent).toContain('KIMI_CODE_EXPERIMENTAL_WAIT_FOR');

    configStore().experimentalBeta = { ...configStore().experimentalBeta!, enabled: true, source: 'env' };
    await flush();
    expect(betaMasterSwitch.disabled).toBe(true);
    expect(contextSwitch.disabled).toBe(true);

    configStore().experimentalBeta = null;
    await flush();
    expect(
      document.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="开启全部 Beta 功能"]'),
    ).toBeNull();
    expect(contextSwitch.disabled).toBe(true);
    expect(notifySwitch.disabled).toBe(true);
    expect(waitForSwitch.disabled).toBe(true);
    expect(readMediaMergedSwitch.disabled).toBe(true);
    expect(sessionMentionsSwitch.disabled).toBe(true);
    expect(sidebarTabsSwitch.disabled).toBe(true);
    expect(towerSwitch.disabled).toBe(true);
  }, 60_000);

  it('keeps Lab option hints unchanged when toggling tower or other options', async () => {
    vi.stubGlobal('kimiDesktop', undefined);
    const setConfig = vi.fn().mockResolvedValue({ providers: {} });
    const getMeta = vi.fn().mockResolvedValue(null);

    const { IconResolverKey } = await import('@moonshot-ai/app-ui');
    const { KimiI18nKey } = await import('@moonshot-ai/app-i18n');
    const { initClientApi, setKimiClientDeps } = await import('@moonshot-ai/app-client/client');
    const { useContextInspector, useSidebarTabs } = await import('@moonshot-ai/app-core/composables');
    const { clientPinia, configStore } = await import('@moonshot-ai/app-client/stores');
    const { default: i18n } = await import('../../src/renderer/i18n');
    const { default: SettingsDialog } = await import(
      '../../src/renderer/components/settings/SettingsDialog.vue'
    );

    i18n.global.locale.value = 'zh';
    useSidebarTabs().setSidebarTabs(false);
    useContextInspector().setContextInspectorEnabled(false);

    initClientApi(createFakeKimiWebApi({ setConfig, getMeta } as never));
    setKimiClientDeps({
      t: (key: string) => key,
    });

    configStore().experimentalBeta = {
      profile: 'desktop',
      enabled: false,
      source: 'default',
      env: 'KIMI_CODE_EXPERIMENTAL_FLAG',
    };
    configStore().experimentalFeatures = [
      {
        id: 'context_inspector',
        title: 'Context usage',
        description: 'Context inspector',
        env: 'KIMI_CODE_EXPERIMENTAL_CONTEXT_INSPECTOR',
        stage: 'beta',
        effectTiming: 'immediate',
        enabled: false,
        active: false,
        source: 'default',
      },
      {
        id: 'prompt_prediction',
        title: 'Prompt prediction',
        description: 'Next prompt placeholder',
        env: 'KIMI_CODE_EXPERIMENTAL_PROMPT_PREDICTION',
        stage: 'beta',
        effectTiming: 'immediate',
        enabled: false,
        active: false,
        source: 'default',
      },
      {
        id: 'notify_user',
        title: 'Progress updates',
        description: 'Progress updates',
        env: 'KIMI_CODE_EXPERIMENTAL_NOTIFY_USER',
        stage: 'experimental',
        effectTiming: 'next-session',
        enabled: false,
        active: false,
        source: 'default',
      },
      {
        id: 'wait_for',
        title: 'WaitFor tool',
        description: 'Wait for background tasks',
        env: 'KIMI_CODE_EXPERIMENTAL_WAIT_FOR',
        stage: 'experimental',
        effectTiming: 'immediate',
        enabled: false,
        active: false,
        source: 'default',
      },
      {
        id: 'read_media_merged',
        title: 'Merged Read tool',
        description: 'Merged Read tool',
        env: 'KIMI_CODE_EXPERIMENTAL_READ_MEDIA_MERGED',
        stage: 'experimental',
        effectTiming: 'next-session',
        enabled: false,
        active: false,
        source: 'default',
      },
      {
        id: 'session_mentions',
        title: 'Session mentions',
        description: 'Reference sessions',
        env: 'KIMI_CODE_EXPERIMENTAL_SESSION_MENTIONS',
        stage: 'experimental',
        effectTiming: 'immediate',
        enabled: false,
        active: false,
        source: 'default',
      },
      {
        id: 'sidebar_multi_tab',
        title: 'Tabbed session list',
        description: 'Open / Done / Projects tabs',
        env: 'KIMI_CODE_EXPERIMENTAL_SIDEBAR_MULTI_TAB',
        stage: 'experimental',
        effectTiming: 'immediate',
        enabled: false,
        active: false,
        source: 'default',
      },
      {
        id: 'tower',
        title: 'Tower mode',
        description: 'Multi-agent mode',
        env: 'KIMI_CODE_EXPERIMENTAL_TOWER',
        stage: 'experimental',
        effectTiming: 'restart',
        enabled: false,
        active: false,
        source: 'default',
      },
    ];
    configStore().experimentalFlags = {
      context_inspector: false,
      prompt_prediction: false,
      notify_user: false,
      wait_for: false,
      read_media_merged: false,
      session_mentions: false,
      sidebar_multi_tab: false,
      tower: false,
    };

    const host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () =>
        h('div', [
          h(SettingsDialog, {
            colorScheme: 'light',
            fontScale: 'medium',
            notify: false,
            notifySound: false,
            onFetchUsage: async () => ({ kind: 'error' }) as never,
          }),
          h(ConfirmDialogHost),
        ]),
    });
    app.use(i18n);
    app.use(clientPinia);
    app.provide(KimiI18nKey, { t: (key: string) => key });
    app.provide(IconResolverKey, () => defineComponent({ render: () => h('svg') }));
    app.mount(host);
    await flush();

    const labTabButton = [...document.querySelectorAll<HTMLButtonElement>('button.tab')].find((btn) =>
      btn.textContent?.includes('实验室'),
    );
    expect(labTabButton).not.toBeUndefined();
    labTabButton!.click();
    await flush();

    const labPanel = [...document.querySelectorAll<HTMLElement>('section.panel')].find(
      (el) => el.style.display !== 'none',
    )!;
    const readRowHints = (): string[][] =>
      [...labPanel.querySelectorAll<HTMLElement>('.settings-group .row')].map((row) =>
        [...row.querySelectorAll<HTMLElement>('.hint')].map((el) => el.textContent?.trim() ?? ''),
      );

    const initialHints = readRowHints();
    expect(initialHints).toHaveLength(8);
    for (const hints of initialHints) {
      expect(hints).toHaveLength(1);
    }

    const towerSwitch = labPanel.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Tower 多 Agent 协作模式"]',
    )!;
    const towerRow = towerSwitch.closest<HTMLElement>('.row')!;
    const readTowerHints = (): string[] =>
      [...towerRow.querySelectorAll<HTMLElement>('.hint')].map((el) => el.textContent?.trim() ?? '');

    expect(readTowerHints()).toEqual([
      '通过 /tower 协调多个 agent 共同推进同一目标，重启 Kimi Code 后生效',
    ]);

    towerSwitch.click();
    await vi.waitFor(() => expect(towerSwitch.getAttribute('aria-checked')).toBe('true'));
    await flush();

    expect(readTowerHints()).toEqual([
      '通过 /tower 协调多个 agent 共同推进同一目标，重启 Kimi Code 后生效',
    ]);
    expect(readRowHints()).toEqual(initialHints);

    towerSwitch.click();
    await vi.waitFor(() => expect(towerSwitch.getAttribute('aria-checked')).toBe('false'));
    await flush();
    expect(readRowHints()).toEqual(initialHints);

    const otherLabels = [
      '上下文用量',
      '提示词预测',
      '进展更新',
      '等待后台任务',
      '统一读取图片和视频',
      '引用会话',
      '多标签页的会话列表',
    ];
    for (const label of otherLabels) {
      const toggle = labPanel.querySelector<HTMLButtonElement>(
        `button[role="switch"][aria-label="${label}"]`,
      )!;
      toggle.click();
      await vi.waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
      await flush();
      expect(readRowHints()).toEqual(initialHints);
    }

    configStore().experimentalFeatures = configStore().experimentalFeatures.map((feature) =>
      feature.id === 'tower'
        ? { ...feature, enabled: true, active: false, source: 'env' }
        : feature,
    );
    await flush();

    expect(towerSwitch.disabled).toBe(true);
    expect(readTowerHints()).toEqual([
      '通过 /tower 协调多个 agent 共同推进同一目标，重启 Kimi Code 后生效',
      '由环境变量 KIMI_CODE_EXPERIMENTAL_TOWER 控制',
    ]);
  }, 60_000);
});

