// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, createApp, defineComponent, h, nextTick, ref, type App, type Ref } from 'vue';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import { clientPinia, type SwitchManagedWorkspaceOutcome } from '../../src/renderer/client/stores';
import { BUSINESS_WORKSPACE_DISABLED_ERROR_CODE } from '../../src/renderer/core/api';
import type { ManagedUserInfo, ManagedWorkspace, ManagedWorkspaceTarget } from '../../src/renderer/api/types';
import type { ConversationStatus } from '../../src/renderer/types';

const mockConfig = ref<{ autoSessionTitle?: boolean } | null>({ autoSessionTitle: true });
const mockManagedProviderStatus = ref<string | null>('authenticated');
const mockManagedUserInfo = ref<ManagedUserInfo | null>(null);
const mockManagedWorkspaces = ref<readonly ManagedWorkspace[]>([]);
const mockManagedWorkspacesLoading = ref(false);
const mockManagedWorkspacesError = ref<string | null>(null);
const mockSwitchingWorkspaceKey = ref<string | null>(null);
const mockHasBusinessWorkspace = computed(
  () =>
    mockManagedWorkspaces.value.some((entry) => entry.kind === 'business') ||
    Boolean(mockManagedUserInfo.value?.workspaceName),
);

const mockToast = vi.fn();
const mockProbeManagedMembership = vi.fn().mockResolvedValue(undefined);
const mockReloadManagedWorkspaces = vi.fn().mockResolvedValue(undefined);
const mockSwitchManagedWorkspace = vi.fn<
  (target: ManagedWorkspaceTarget, displayName?: string) => Promise<SwitchManagedWorkspaceOutcome>
>();
const mockGetUsage = vi.fn().mockResolvedValue({ kind: 'ok', quota: { usages: {}, extraUsage: null } });
const mockUpdateConfig = vi.fn().mockResolvedValue(undefined);
const mockNotify = vi.fn();

vi.mock('../../src/renderer/client/stores', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../src/renderer/client/stores')>()),
    configStore: () => vue.reactive({ config: mockConfig, updateConfig: mockUpdateConfig }),
    warningsStore: () => vue.reactive({ pushWarning: mockNotify }),
    authStore: () => vue.reactive({
      managedProviderStatus: mockManagedProviderStatus,
      managedUserInfo: mockManagedUserInfo,
      managedWorkspaces: mockManagedWorkspaces,
      managedWorkspacesLoading: mockManagedWorkspacesLoading,
      managedWorkspacesError: mockManagedWorkspacesError,
      hasBusinessWorkspace: mockHasBusinessWorkspace,
      switchingWorkspaceKey: mockSwitchingWorkspaceKey,
      probeMembership: mockProbeManagedMembership,
      reloadManagedWorkspaces: mockReloadManagedWorkspaces,
    }),
  };
});
vi.mock('../../src/renderer/client/client', () => ({
  toast: (...args: unknown[]) => mockToast(...args),
}));

vi.mock('../../src/renderer/client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/client/composables')>();
  return {
    ...actual,
    useConfirmDialog: () => ({ confirm: vi.fn(), isConfirmOpen: ref(false) }),
    useManagedAccount: () => ({ switchManagedWorkspace: mockSwitchManagedWorkspace, getUsage: mockGetUsage }),
  };
});

vi.mock('../../src/renderer/client/contracts', () => ({
  track: vi.fn(),
}));

import MobileSettingsSheet from '../../src/renderer/components/mobile/MobileSettingsSheet.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;

const baseUserInfo: ManagedUserInfo = {
  userId: 'u_alice',
  nickname: 'Alice',
  status: 'active',
  region: 'mainland-cn',
  userLevel: 30,
  userLevelName: 'Pro',
  domain: 1,
  domainName: 'DOMAIN_EXAMPLE',
  avatar: 'https://example.com/avatar.png',
};

const baseStatus: ConversationStatus = {
  model: 'kimi-k2',
  modelId: 'kimi-k2',
  ctxUsed: 0,
  ctxMax: 128_000,
  permission: 'manual',
  branch: 'main',
  cwd: '/workspace',
  isGitRepo: true,
};

const personalWorkspace: ManagedWorkspace = {
  kind: 'personal',
  key: 'personal',
  name: 'Alice',
  current: true,
  disabled: false,
  switchable: true,
  roles: ['ROLE_OWNER'],
};

const businessWorkspace: ManagedWorkspace = {
  kind: 'business',
  key: 'business:biz_acme_991',
  businessId: 'biz_acme_991',
  name: 'Acme Studio',
  status: 'STATUS_ACTIVE',
  current: false,
  disabled: false,
  switchable: true,
  roles: ['ROLE_MEMBER'],
};

function mountMobileSettingsSheet(locale: 'zh' | 'en' = 'zh', initialOpen = true): {
  el: HTMLDivElement;
  open: Ref<boolean>;
  onUpdateModelValue: ReturnType<typeof vi.fn>;
} {
  host = document.createElement('div');
  document.body.append(host);
  const open = ref(initialOpen);
  const onUpdateModelValue = vi.fn((value: boolean) => {
    open.value = value;
  });
  app = createApp({
    render: () =>
      h(MobileSettingsSheet, {
        modelValue: open.value,
        'onUpdate:modelValue': onUpdateModelValue,
        status: baseStatus,
        managedProviderStatus: mockManagedProviderStatus.value,
        managedUserInfo: mockManagedUserInfo.value,
      }),
  });
  app.use(createKimiI18n({ locale }));
  app.use(clientPinia);
  app.provide(IconResolverKey, (name: string) =>
    defineComponent({
      setup: () => () => h('svg', { 'data-icon': name }),
    }),
  );
  app.mount(host);
  return { el: host, open, onUpdateModelValue };
}

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  mockConfig.value = { autoSessionTitle: true };
  mockManagedProviderStatus.value = 'authenticated';
  mockManagedUserInfo.value = baseUserInfo;
  mockManagedWorkspaces.value = [];
  mockManagedWorkspacesLoading.value = false;
  mockManagedWorkspacesError.value = null;
  mockSwitchingWorkspaceKey.value = null;
  mockToast.mockReset();
  mockProbeManagedMembership.mockClear();
  mockReloadManagedWorkspaces.mockClear();
  mockSwitchManagedWorkspace.mockReset();
  mockGetUsage.mockClear();
  mockUpdateConfig.mockClear();
  mockNotify.mockReset();
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  document.body.innerHTML = '';
});

describe('MobileSettingsSheet enterprise workspace behavior', () => {
  it('renders workspace switching, closes sheet with a success toast on switch, and hides sign out in Remote Control (?rc=1) mode', async () => {
    const previousUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    mockManagedWorkspaces.value = [personalWorkspace, businessWorkspace];
    mockSwitchManagedWorkspace.mockResolvedValueOnce({ ok: true });

    window.history.replaceState({}, '', '/devices/dev-1/?rc=1');
    try {
      const { el, open, onUpdateModelValue } = mountMobileSettingsSheet('zh');
      await nextTick();
      await nextTick();

      const groupTitles = [...el.querySelectorAll<HTMLElement>('.group-title')].map((node) =>
        node.textContent?.trim(),
      );
      expect(groupTitles).toContain('工作空间');
      expect(el.textContent).not.toContain('退出登录');
      expect(el.querySelector('.srow.acct.out')).toBeNull();
      expect(el.textContent).not.toContain('biz_acme_991');

      const workspaceRows = [...el.querySelectorAll<HTMLButtonElement>('.mobile-ws-row')];
      expect(workspaceRows).toHaveLength(2);
      const businessRow = workspaceRows.find((row) => row.textContent?.includes('Acme Studio'));
      if (!businessRow) throw new Error('Expected business workspace row in RC mode');

      businessRow.click();
      await Promise.resolve();
      await nextTick();

      expect(mockSwitchManagedWorkspace).toHaveBeenCalledExactlyOnceWith(
        { kind: 'business', businessId: 'biz_acme_991' },
        'Acme Studio',
      );
      expect(onUpdateModelValue).toHaveBeenCalledExactlyOnceWith(false);
      expect(open.value).toBe(false);
      expect(mockToast).toHaveBeenCalledExactlyOnceWith({
        variant: 'success',
        position: 'bottom-right',
        title: '当前身份已切换为「Acme Studio」，后续用量计入对应空间',
      });
    } finally {
      window.history.replaceState({}, '', previousUrl);
    }
  });

  it.each([
    {
      locale: 'zh' as const,
      fallback: '未设置',
      toastTitle: '当前身份已切换为「未设置」，后续用量计入对应空间',
    },
    {
      locale: 'en' as const,
      fallback: 'Not set',
      toastTitle: 'Switched to Not set. Usage will be billed accordingly.',
    },
  ])(
    'renders $fallback for unnamed business workspaces in $locale',
    async ({ locale, fallback, toastTitle }) => {
      const unnamed: ManagedWorkspace = {
        ...businessWorkspace,
        key: 'business:biz_unnamed',
        businessId: 'biz_unnamed',
        name: '   ',
      };
      mockManagedWorkspaces.value = [personalWorkspace, unnamed];
      mockSwitchManagedWorkspace.mockResolvedValueOnce({ ok: true });

      const { el } = mountMobileSettingsSheet(locale);
      await nextTick();
      await nextTick();

      const rows = [...el.querySelectorAll<HTMLButtonElement>('.mobile-ws-row')];
      expect(rows).toHaveLength(2);
      expect(rows[0]?.querySelector('.srow-label')?.textContent).toBe('Alice');
      expect(rows[1]?.querySelector('.srow-label')?.textContent).toBe(fallback);

      rows[1]!.click();
      await Promise.resolve();
      await nextTick();

      expect(mockSwitchManagedWorkspace).toHaveBeenCalledExactlyOnceWith(
        { kind: 'business', businessId: 'biz_unnamed' },
        '   ',
      );
      expect(mockToast).toHaveBeenCalledExactlyOnceWith({
        variant: 'success',
        position: 'bottom-right',
        title: toastTitle,
      });
    },
  );

  it('does not render the workspace section for a pure personal account', async () => {
    mockManagedWorkspaces.value = [personalWorkspace];

    const { el } = mountMobileSettingsSheet('zh');
    await nextTick();
    await nextTick();

    expect(mockHasBusinessWorkspace.value).toBe(false);
    const groupTitles = [...el.querySelectorAll<HTMLElement>('.group-title')].map((node) =>
      node.textContent?.trim(),
    );
    expect(groupTitles).not.toContain('工作空间');
    expect(el.querySelectorAll('.mobile-ws-row')).toHaveLength(0);
    expect(el.querySelector('.srow.acct.out')?.textContent).toContain('退出登录');
  });

  it('shows the localized disabled-workspace toast when switchManagedWorkspace fails with business_workspace_disabled', async () => {
    mockManagedWorkspaces.value = [personalWorkspace, businessWorkspace];
    mockSwitchManagedWorkspace
      .mockResolvedValueOnce({
        ok: false,
        errorCode: BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
        message: 'This business workspace is disabled. Contact your workspace administrator.',
      })
      .mockResolvedValueOnce({
        ok: false,
        message: 'Workspace service temporarily unavailable',
      });

    const { el, open, onUpdateModelValue } = mountMobileSettingsSheet('zh');
    await nextTick();
    await nextTick();

    const businessRow = [...el.querySelectorAll<HTMLButtonElement>('.mobile-ws-row')].find((row) =>
      row.textContent?.includes('Acme Studio'),
    );
    if (!businessRow) throw new Error('Expected business workspace row');

    businessRow.click();
    await Promise.resolve();
    await nextTick();

    expect(mockToast).toHaveBeenNthCalledWith(1, {
      variant: 'danger',
      position: 'bottom-right',
      title: '企业空间已停用',
      message: '请联系企业管理员恢复使用',
    });
    expect(open.value).toBe(true);
    expect(onUpdateModelValue).not.toHaveBeenCalled();

    businessRow.click();
    await Promise.resolve();
    await nextTick();

    expect(mockToast).toHaveBeenNthCalledWith(2, {
      variant: 'danger',
      position: 'bottom-right',
      title: '切换工作空间失败',
      message: 'Workspace service temporarily unavailable',
    });
  });

  it('probes managed membership when mounted open or opened later, and disables Retry while switching', async () => {
    mockManagedWorkspaces.value = [personalWorkspace, businessWorkspace];
    mockManagedWorkspacesError.value = 'Workspace service unavailable';

    const closed = mountMobileSettingsSheet('zh', false);
    await nextTick();
    expect(mockProbeManagedMembership).not.toHaveBeenCalled();

    closed.open.value = true;
    await nextTick();
    await nextTick();
    expect(mockProbeManagedMembership).toHaveBeenCalledTimes(1);

    const retryButton = [...closed.el.querySelectorAll<HTMLButtonElement>('button')].find(
      (btn) => btn.textContent?.trim() === '重试',
    );
    if (!retryButton) throw new Error('Expected mobile workspace retry button');
    expect(retryButton.disabled).toBe(false);

    mockSwitchingWorkspaceKey.value = 'business:biz_acme_991';
    await nextTick();
    expect(retryButton.disabled).toBe(true);
    retryButton.click();
    expect(mockReloadManagedWorkspaces).not.toHaveBeenCalled();

    mockSwitchingWorkspaceKey.value = null;
    await nextTick();
    expect(retryButton.disabled).toBe(false);
    retryButton.click();
    expect(mockReloadManagedWorkspaces).toHaveBeenCalledTimes(1);

    app?.unmount();
    host?.remove();
    mockProbeManagedMembership.mockClear();

    mountMobileSettingsSheet('zh', true);
    await nextTick();
    expect(mockProbeManagedMembership).toHaveBeenCalledTimes(1);
  });

  it('clears the mobile workspace search filter and shows all remaining workspaces when the list shrinks from 4 to 3', async () => {
    const betaWorkspace: ManagedWorkspace = {
      kind: 'business',
      key: 'business:biz_beta_992',
      businessId: 'biz_beta_992',
      name: 'Beta Labs',
      status: 'STATUS_ACTIVE',
      current: false,
      disabled: false,
      switchable: true,
      roles: ['ROLE_MEMBER'],
    };
    const cobaltWorkspace: ManagedWorkspace = {
      kind: 'business',
      key: 'business:biz_cobalt_993',
      businessId: 'biz_cobalt_993',
      name: 'Cobalt Works',
      status: 'STATUS_ACTIVE',
      current: false,
      disabled: false,
      switchable: true,
      roles: ['ROLE_MEMBER'],
    };
    mockManagedWorkspaces.value = [
      personalWorkspace,
      businessWorkspace,
      betaWorkspace,
      cobaltWorkspace,
    ];

    const { el } = mountMobileSettingsSheet('zh', true);
    await nextTick();
    await nextTick();

    const searchInput = el.querySelector<HTMLInputElement>('.mobile-ws-search');
    if (!searchInput) throw new Error('Expected mobile workspace search input for 4 workspaces');
    searchInput.value = 'Cobalt';
    searchInput.dispatchEvent(new Event('input'));
    await nextTick();

    const filteredRows = [...el.querySelectorAll<HTMLButtonElement>('.mobile-ws-row')];
    expect(filteredRows).toHaveLength(1);
    expect(filteredRows[0]?.textContent).toContain('Cobalt Works');

    mockManagedWorkspaces.value = [personalWorkspace, businessWorkspace, betaWorkspace];
    await nextTick();
    await nextTick();

    expect(el.querySelector('.mobile-ws-search')).toBeNull();
    expect(el.textContent).not.toContain('没有找到匹配的工作空间');
    const remainingRows = [...el.querySelectorAll<HTMLButtonElement>('.mobile-ws-row')];
    expect(remainingRows).toHaveLength(3);
    expect(remainingRows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('Alice'),
      expect.stringContaining('Acme Studio'),
      expect.stringContaining('Beta Labs'),
    ]);

    mockManagedWorkspaces.value = [
      personalWorkspace,
      businessWorkspace,
      betaWorkspace,
      cobaltWorkspace,
    ];
    await nextTick();

    const restoredSearch = el.querySelector<HTMLInputElement>('.mobile-ws-search');
    expect(restoredSearch?.value).toBe('');
    expect(el.querySelectorAll('.mobile-ws-row')).toHaveLength(4);
  });
});

describe('mobile settings appearance cards', () => {
  it('renders three theme preview cards and emits the picked scheme', async () => {
    host = document.createElement('div');
    document.body.append(host);
    const open = ref(true);
    const onSetColorScheme = vi.fn();
    app = createApp({
      render: () =>
        h(MobileSettingsSheet, {
          modelValue: open.value,
          'onUpdate:modelValue': (v: boolean) => {
            open.value = v;
          },
          status: baseStatus,
          colorScheme: 'dark',
          onSetColorScheme,
        }),
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.use(clientPinia);
    app.provide(IconResolverKey, (name: string) =>
      defineComponent({
        setup: () => () => h('svg', { 'data-icon': name }),
      }),
    );
    app.mount(host);
    await nextTick();
    await nextTick();

    const row = [...document.querySelectorAll<HTMLButtonElement>('.pref-line-btn')].find((btn) =>
      btn.textContent?.includes('外观'),
    );
    expect(row).toBeDefined();
    row!.click();
    await nextTick();

    const cards = [...document.querySelectorAll<HTMLButtonElement>('.pref-scheme-card')];
    expect(cards).toHaveLength(3);
    expect(cards.map((c) => c.textContent?.trim())).toEqual(['月之亮面', '月之暗面', '跟随系统']);
    expect(cards[1]?.classList.contains('on')).toBe(true);
    expect(cards[1]?.getAttribute('aria-checked')).toBe('true');
    expect(cards[0]?.classList.contains('on')).toBe(false);

    cards[0]!.click();
    expect(onSetColorScheme).toHaveBeenCalledExactlyOnceWith('light');
  });
});

describe('mobile settings conversation subpage and version footer', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mountMainSettings(): void {
    host = document.createElement('div');
    document.body.append(host);
    const open = ref(true);
    app = createApp({
      render: () =>
        h(MobileSettingsSheet, {
          modelValue: open.value,
          'onUpdate:modelValue': (v: boolean) => {
            open.value = v;
          },
          status: baseStatus,
        }),
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.use(clientPinia);
    app.provide(IconResolverKey, (name: string) =>
      defineComponent({
        setup: () => () => h('svg', { 'data-icon': name }),
      }),
    );
    app.mount(host);
  }

  it('groups the four conversation settings into a Chats subpage and walks back step by step', async () => {
    mountMainSettings();
    await nextTick();
    await nextTick();

    const home = document.querySelector<HTMLElement>('.pref-home')!;
    const entry = home.querySelector<HTMLButtonElement>('.pref-conversation-entry');
    expect(entry).not.toBeNull();
    const card = entry!.closest('.pref-card');
    expect(card).not.toBeNull();
    expect(card!.textContent).not.toContain('外观');
    expect(card!.textContent).not.toContain('语言');
    expect(home.querySelector('.pref-conversation-sub')).toBeNull();

    entry!.click();
    await nextTick();
    await nextTick();

    const sub = document.querySelector<HTMLElement>('.pref-conversation-sub');
    expect(sub).not.toBeNull();
    const text = sub!.textContent || '';
    for (const label of ['消息自动折叠', '工具调用汇总', '运行中发送消息', '标签页标题']) {
      expect(text).toContain(label);
    }

    const runningBtn = [...sub!.querySelectorAll<HTMLButtonElement>('button.pref-line-btn')].find((b) =>
      b.textContent?.includes('运行中发送消息'),
    );
    expect(runningBtn).toBeDefined();
    runningBtn!.click();
    await nextTick();
    expect(document.querySelector('.pref-conversation-sub')).toBeNull();
    expect(document.querySelector('.pref-radio-list')).not.toBeNull();

    document.querySelector<HTMLButtonElement>('.sheet-back')!.click();
    await nextTick();
    expect(document.querySelector('.pref-conversation-sub')).not.toBeNull();

    document.querySelector<HTMLButtonElement>('.sheet-back')!.click();
    await nextTick();
    expect(document.querySelector('.pref-conversation-sub')).toBeNull();
    expect(document.querySelector<HTMLElement>('.pref-home')!.style.display).not.toBe('none');
  });

  it('shows only the version number in the footer without commit information', async () => {
    vi.stubGlobal('__KIMI_COMMIT_SHA__', 'cafebabe1234');
    mountMainSettings();
    await nextTick();
    await nextTick();

    const ver = document.querySelector('.m-pref-version');
    expect(ver).not.toBeNull();
    expect(ver!.querySelector('.m-pref-ver-num')?.textContent?.trim()).toBeTruthy();
    expect(ver!.querySelector('.m-pref-ver-sha')).toBeNull();
  });
});

describe('mobile settings static profile header', () => {
  it('does not make the signed-in profile row clickable to an account detail page', async () => {
    host = document.createElement('div');
    document.body.append(host);
    const open = ref(true);
    app = createApp({
      render: () =>
        h(MobileSettingsSheet, {
          modelValue: open.value,
          'onUpdate:modelValue': (v: boolean) => {
            open.value = v;
          },
          status: baseStatus,
          managedProviderStatus: 'authenticated',
          managedUserInfo: baseUserInfo,
        }),
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.use(clientPinia);
    app.provide(IconResolverKey, (name: string) =>
      defineComponent({
        setup: () => () => h('svg', { 'data-icon': name }),
      }),
    );
    app.mount(host);
    await nextTick();
    await nextTick();

    const card = document.querySelector<HTMLElement>('.pref-card.pref-acct')!;
    const row = card.querySelector<HTMLElement>('.pref-acct-row')!;
    expect(row).not.toBeNull();
    expect(row.tagName).not.toBe('BUTTON');
    expect(row.textContent).toContain('Alice');
    expect(row.querySelector('.pref-chev')).toBeNull();

    row.click();
    await nextTick();

    const home = document.querySelector<HTMLElement>('.pref-home')!;
    expect(home.style.display).not.toBe('none');
  });
});

describe('MobileSettingsSheet workspace switcher entry', () => {
  it('opens the workspace switcher from the settings home entry when the user belongs to a business workspace', async () => {
    mockManagedWorkspaces.value = [personalWorkspace, businessWorkspace];
    mockSwitchManagedWorkspace.mockResolvedValueOnce({ ok: true });

    const { el } = mountMobileSettingsSheet('zh');
    await nextTick();
    await nextTick();

    const home = el.querySelector<HTMLElement>('.pref-home')!;
    expect(home.style.display).toBe('');

    const entry = home.querySelector<HTMLButtonElement>('.pref-workspace-entry');
    if (!entry) throw new Error('Expected a reachable workspace entry on the settings home page for business workspaces');
    expect(entry.textContent?.trim()).toContain('工作空间');

    entry.click();
    await nextTick();

    expect(home.style.display).toBe('none');

    const workspaceRows = [...el.querySelectorAll<HTMLButtonElement>('.mobile-ws-row')];
    const businessRow = workspaceRows.find((row) => row.textContent?.includes('Acme Studio'));
    if (!businessRow) throw new Error('Expected business workspace row in the opened workspace subpage');
    businessRow.click();
    await Promise.resolve();
    await nextTick();

    expect(mockSwitchManagedWorkspace).toHaveBeenCalledExactlyOnceWith(
      { kind: 'business', businessId: 'biz_acme_991' },
      'Acme Studio',
    );
  });
});
