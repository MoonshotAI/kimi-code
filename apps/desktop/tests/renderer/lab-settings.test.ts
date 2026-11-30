// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import { STORAGE_KEYS } from '@moonshot-ai/app-core/lib';
import type { ServerExperimentalBeta, ServerExperimentalFeature } from '@moonshot-ai/app-core/api';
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
  vi.unstubAllGlobals();
  const { configStore } = await import('@moonshot-ai/app-client/stores');
  configStore().resetConfig();
  const { resetClientApi, resetKimiClientDeps } = await import('@moonshot-ai/app-client/client');
  resetClientApi();
  resetKimiClientDeps();
});

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await nextTick();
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

    initClientApi({ setConfig, getMeta } as never);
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
    ];
    configStore().experimentalFlags = {
      context_inspector: false,
      prompt_prediction: false,
      notify_user: false,
      wait_for: false,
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
    expect(bodyText).toContain('即将推出的新功能，可能不稳定，建议了解后按需开启');
    expect(bodyText).toContain('实验性功能');
    expect(bodyText).toContain('Agent 体验与形态探索，尚未定型，可能不稳定，建议了解后按需开启');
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
    expect(labSections[1]!.querySelectorAll('.settings-group .row')).toHaveLength(5);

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
    expect(sessionMentionsSwitch.getAttribute('aria-checked')).toBe('false');
    expect(sidebarTabsSwitch.getAttribute('aria-checked')).toBe('false');
    expect(towerSwitch.getAttribute('aria-checked')).toBe('true');

    betaMasterSwitch.click();
    await flush();

    expect(setConfig).not.toHaveBeenCalled();
    expect(betaMasterSwitch.getAttribute('aria-checked')).toBe('false');
    const confirmDialog = document.querySelector<HTMLElement>('.confirm-dialog__message');
    expect(confirmDialog?.textContent).toContain('后续新增的 Beta 功能也会默认开启');
    expect(confirmDialog?.textContent).toContain('Beta 功能可能不稳定');
    document.querySelector<HTMLButtonElement>('.confirm-dialog__confirm')!.click();
    await vi.waitFor(() =>
      expect(betaMasterSwitch.getAttribute('aria-checked')).toBe('true'),
    );
    await flush();

    expect(setConfig).toHaveBeenCalledWith({ experimental: { desktop: { beta: true } } });
    expect(contextSwitch.getAttribute('aria-checked')).toBe('true');
    expect(contextSwitch.disabled).toBe(false);
    expect(promptPredictionSwitch.getAttribute('aria-checked')).toBe('true');
    expect(promptPredictionSwitch.disabled).toBe(false);
    expect(document.body.textContent).not.toContain('已随「开启全部 Beta 功能」开启');
    expect(notifySwitch.getAttribute('aria-checked')).toBe('false');
    expect(notifySwitch.disabled).toBe(false);
    expect(waitForSwitch.getAttribute('aria-checked')).toBe('false');
    expect(waitForSwitch.disabled).toBe(false);
    expect(sessionMentionsSwitch.getAttribute('aria-checked')).toBe('false');
    expect(sessionMentionsSwitch.disabled).toBe(false);
    expect(sidebarTabsSwitch.getAttribute('aria-checked')).toBe('false');
    expect(sidebarTabsSwitch.disabled).toBe(false);
    expect(localStorage.getItem(STORAGE_KEYS.contextInspector)).toBeNull();

    betaMasterSwitch.click();
    await flush();

    expect(document.querySelector('.confirm-dialog__message')).toBeNull();

    expect(contextSwitch.getAttribute('aria-checked')).toBe('false');
    expect(contextSwitch.disabled).toBe(false);
    expect(promptPredictionSwitch.getAttribute('aria-checked')).toBe('false');
    expect(promptPredictionSwitch.disabled).toBe(false);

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

    configStore().experimentalBeta = null;
    await flush();
    expect(
      document.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="开启全部 Beta 功能"]'),
    ).toBeNull();
    expect(contextSwitch.disabled).toBe(true);
    expect(notifySwitch.disabled).toBe(true);
    expect(waitForSwitch.disabled).toBe(true);
    expect(sessionMentionsSwitch.disabled).toBe(true);
    expect(sidebarTabsSwitch.disabled).toBe(true);
    expect(towerSwitch.disabled).toBe(true);
  }, 60_000);
});

function betaFeature(
  id: string,
  overrides: Partial<ServerExperimentalFeature> = {},
): ServerExperimentalFeature {
  return {
    id,
    title: id,
    description: id,
    env: `KIMI_CODE_EXPERIMENTAL_${id.toUpperCase()}`,
    stage: 'beta',
    effectTiming: 'immediate',
    enabled: false,
    active: false,
    source: 'default',
    ...overrides,
  };
}

async function mountBetaLab(options: {
  locale?: 'zh' | 'en';
  betaMaster?: Partial<ServerExperimentalBeta>;
  features?: ServerExperimentalFeature[];
} = {}) {
  vi.stubGlobal('kimiDesktop', {});
  const setConfig = vi.fn().mockResolvedValue({ providers: {} });
  const getMeta = vi.fn().mockResolvedValue(null);

  const { IconResolverKey } = await import('@moonshot-ai/app-ui');
  const { KimiI18nKey } = await import('@moonshot-ai/app-i18n');
  const { initClientApi, setKimiClientDeps } = await import('@moonshot-ai/app-client/client');
  const { useContextInspector } = await import('@moonshot-ai/app-core/composables');
  const { clientPinia, configStore } = await import('@moonshot-ai/app-client/stores');
  const { default: i18n } = await import('../../src/renderer/i18n');
  const { default: SettingsDialog } = await import(
    '../../src/renderer/components/settings/SettingsDialog.vue'
  );

  i18n.global.locale.value = options.locale ?? 'zh';
  useContextInspector().setContextInspectorEnabled(false);
  initClientApi({ setConfig, getMeta } as never);
  setKimiClientDeps({
    t: (key: string) => key,
  });

  configStore().experimentalBeta = {
    profile: 'desktop',
    enabled: false,
    source: 'default',
    env: 'KIMI_CODE_EXPERIMENTAL_FLAG',
    ...options.betaMaster,
  };
  const features = options.features ?? [
    betaFeature('context_inspector'),
    betaFeature('prompt_prediction'),
  ];
  configStore().experimentalFeatures = features;
  configStore().experimentalFlags = Object.fromEntries(
    features.map((feature) => [feature.id, feature.enabled]),
  );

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

  const labels =
    i18n.global.locale.value === 'zh'
      ? {
          lab: '实验室',
          master: '开启全部 Beta 功能',
          context: '上下文用量',
          prompt: '提示词预测',
          confirm: '全部开启',
          cancel: '取消',
        }
      : {
          lab: 'Lab',
          master: 'Enable all Beta features',
          context: 'Context usage',
          prompt: 'Prompt prediction',
          confirm: 'Enable all',
          cancel: 'Cancel',
        };
  [...document.querySelectorAll<HTMLButtonElement>('button.tab')]
    .find((btn) => btn.textContent?.includes(labels.lab))!
    .click();
  await flush();

  const byLabel = (label: string) =>
    document.querySelector<HTMLButtonElement>(`button[role="switch"][aria-label="${label}"]`)!;
  const dialogButton = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (btn) => btn.textContent?.trim() === label,
    )!;

  return {
    setConfig,
    masterSwitch: () => byLabel(labels.master),
    contextSwitch: () => byLabel(labels.context),
    promptSwitch: () => byLabel(labels.prompt),
    confirmButton: () => dialogButton(labels.confirm),
    cancelButton: () => dialogButton(labels.cancel),
  };
}

describe('SettingsDialog Lab Beta master switch', () => {
  it('keeps All and every Beta child off when the confirmation is cancelled', async () => {
    const { setConfig, masterSwitch, contextSwitch, promptSwitch, cancelButton } =
      await mountBetaLab();

    masterSwitch().click();
    await flush();
    expect(document.querySelector('.confirm-dialog__message')).not.toBeNull();

    cancelButton().click();
    await flush();

    expect(setConfig).not.toHaveBeenCalled();
    expect(document.querySelector('.confirm-dialog__message')).toBeNull();
    expect(masterSwitch().getAttribute('aria-checked')).toBe('false');
    expect(contextSwitch().getAttribute('aria-checked')).toBe('false');
    expect(promptSwitch().getAttribute('aria-checked')).toBe('false');
  });

  it('turns All off and keeps the other Beta children on when one Beta child is turned off', async () => {
    const { setConfig, masterSwitch, contextSwitch, promptSwitch } = await mountBetaLab({
      betaMaster: { enabled: true, source: 'config', configValue: true },
      features: [
        betaFeature('context_inspector', { enabled: true, active: true, source: 'beta-config' }),
        betaFeature('prompt_prediction', { enabled: true, active: true, source: 'beta-config' }),
        betaFeature('notify_user', { stage: 'experimental' }),
      ],
    });

    expect(masterSwitch().getAttribute('aria-checked')).toBe('true');
    expect(contextSwitch().disabled).toBe(false);
    expect(promptSwitch().disabled).toBe(false);

    contextSwitch().click();
    await flush();

    expect(setConfig).toHaveBeenCalledExactlyOnceWith({
      experimental: {
        desktop: { beta: false, context_inspector: false, prompt_prediction: true },
      },
    });
    expect(document.querySelector('.confirm-dialog__message')).toBeNull();
    expect(masterSwitch().getAttribute('aria-checked')).toBe('false');
    expect(contextSwitch().getAttribute('aria-checked')).toBe('false');
    expect(promptSwitch().getAttribute('aria-checked')).toBe('true');
    expect(promptSwitch().disabled).toBe(false);
  });

  it('keeps All off when every Beta child is enabled manually until future opt-in is confirmed', async () => {
    const { setConfig, masterSwitch, contextSwitch, promptSwitch, confirmButton } =
      await mountBetaLab();

    contextSwitch().click();
    await flush();
    promptSwitch().click();
    await flush();

    expect(setConfig).toHaveBeenNthCalledWith(1, {
      experimental: { desktop: { context_inspector: true } },
    });
    expect(setConfig).toHaveBeenNthCalledWith(2, {
      experimental: { desktop: { prompt_prediction: true } },
    });
    expect(contextSwitch().getAttribute('aria-checked')).toBe('true');
    expect(promptSwitch().getAttribute('aria-checked')).toBe('true');
    expect(masterSwitch().getAttribute('aria-checked')).toBe('false');

    masterSwitch().click();
    await flush();
    expect(document.querySelector('.confirm-dialog__message')).not.toBeNull();
    confirmButton().click();
    await vi.waitFor(() => expect(masterSwitch().getAttribute('aria-checked')).toBe('true'));
    await flush();

    expect(setConfig).toHaveBeenNthCalledWith(3, { experimental: { desktop: { beta: true } } });
  });

  it('keeps Beta children locked with the master env hint when KIMI_CODE_EXPERIMENTAL_FLAG forces All on', async () => {
    const { masterSwitch, contextSwitch, promptSwitch } = await mountBetaLab({
      betaMaster: { enabled: true, source: 'env' },
      features: [
        betaFeature('context_inspector', { enabled: true, active: true, source: 'master-env' }),
        betaFeature('prompt_prediction', { enabled: true, active: true, source: 'env' }),
      ],
    });

    expect(masterSwitch().disabled).toBe(true);
    expect(contextSwitch().disabled).toBe(true);
    expect(promptSwitch().disabled).toBe(true);
    expect(document.body.textContent).toContain('由环境变量 KIMI_CODE_EXPERIMENTAL_FLAG 控制');
    expect(document.body.textContent).toContain(
      '由环境变量 KIMI_CODE_EXPERIMENTAL_PROMPT_PREDICTION 控制',
    );
  });

  it('renders English risk hints and confirmation copy', async () => {
    const { masterSwitch } = await mountBetaLab({ locale: 'en' });

    expect(document.body.textContent).toContain(
      'Upcoming features that may be unstable — review and enable as needed',
    );
    expect(document.body.textContent).toContain(
      'Agent explorations — still evolving and may be unstable, review and enable as needed',
    );

    masterSwitch().click();
    await flush();

    const message = document.querySelector('.confirm-dialog__message')?.textContent ?? '';
    expect(message).toContain('new Beta features added later will also be on by default');
    expect(message).toContain('Beta features may be unstable');
  });
});
