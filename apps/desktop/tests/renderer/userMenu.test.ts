// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import type { SwitchManagedWorkspaceOutcome } from '@moonshot-ai/app-client/stores';
import { BUSINESS_WORKSPACE_DISABLED_ERROR_CODE } from '@moonshot-ai/app-core/api';
import type { ManagedUserInfo, ManagedWorkspace, ManagedWorkspaceTarget } from '../../src/renderer/api/types';

const mockManagedProviderStatus = ref<string | null>('authenticated');
const mockManagedUserInfo = ref<ManagedUserInfo | null>(null);
const mockManagedMembership = ref<'free' | 'member' | null>('member');
const mockManagedWorkspaces = ref<readonly ManagedWorkspace[]>([]);
const mockManagedWorkspacesLoading = ref(false);
const mockManagedWorkspacesError = ref<string | null>(null);
const mockRecentWorkspaceKeys = ref<readonly string[]>([]);
const mockSwitchingWorkspaceKey = ref<string | null>(null);
const mockBusinessMembershipRevokedOpen = ref(false);
const mockColorScheme = ref<'light' | 'dark' | 'system'>('system');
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
const mockGetUsage = vi.fn().mockResolvedValue({ kind: 'ok', quota: [] });
const mockSetColorScheme = vi.fn();
const mockNotify = vi.fn();
const mockLogout = vi.fn().mockResolvedValue(undefined);

vi.mock('@moonshot-ai/app-client/client', () => ({
  toast: (...args: unknown[]) => mockToast(...args),
  useKimiWebClient: () => ({
    managedProviderStatus: mockManagedProviderStatus,
    managedUserInfo: mockManagedUserInfo,
    managedMembership: mockManagedMembership,
    managedWorkspaces: mockManagedWorkspaces,
    managedWorkspacesLoading: mockManagedWorkspacesLoading,
    managedWorkspacesError: mockManagedWorkspacesError,
    hasBusinessWorkspace: mockHasBusinessWorkspace,
    recentWorkspaceKeys: mockRecentWorkspaceKeys,
    switchingWorkspaceKey: mockSwitchingWorkspaceKey,
    businessMembershipRevokedOpen: mockBusinessMembershipRevokedOpen,
    colorScheme: mockColorScheme,
    probeManagedMembership: mockProbeManagedMembership,
    reloadManagedWorkspaces: mockReloadManagedWorkspaces,
    switchManagedWorkspace: mockSwitchManagedWorkspace,
    getUsage: mockGetUsage,
    setColorScheme: mockSetColorScheme,
    notify: mockNotify,
    logout: mockLogout,
  }),
}));

vi.mock('@moonshot-ai/app-client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-client/composables')>();
  return {
    ...actual,
    useConfirmDialog: () => ({ confirm: vi.fn() }),
  };
});

vi.mock('@moonshot-ai/app-client/contracts', () => ({
  track: vi.fn(),
}));

import UserMenu from '../../src/renderer/components/UserMenu.vue';
import userMenuSource from '../../src/renderer/components/UserMenu.vue?raw';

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

function mountUserMenu(locale: 'zh' | 'en' = 'zh', props: Record<string, unknown> = {}): { el: HTMLDivElement } {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () => h(UserMenu, props),
  });
  app.use(createKimiI18n({ locale }));
  app.provide(IconResolverKey, (name: string) =>
    defineComponent({
      setup: () => () => h('svg', { 'data-icon': name }),
    }),
  );
  app.mount(host);
  return { el: host };
}

async function openMenu(el: HTMLElement): Promise<HTMLElement> {
  const trigger = el.querySelector<HTMLButtonElement>('.user-menu-trigger');
  if (!trigger) throw new Error('Missing user menu trigger');
  trigger.click();
  await nextTick();
  await nextTick();
  const menu = document.body.querySelector<HTMLElement>('.user-menu');
  if (!menu) throw new Error('Expected user menu to open');
  return menu;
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
  mockManagedProviderStatus.value = 'authenticated';
  mockManagedUserInfo.value = baseUserInfo;
  mockManagedMembership.value = 'member';
  mockManagedWorkspaces.value = [];
  mockManagedWorkspacesLoading.value = false;
  mockManagedWorkspacesError.value = null;
  mockRecentWorkspaceKeys.value = [];
  mockSwitchingWorkspaceKey.value = null;
  mockBusinessMembershipRevokedOpen.value = false;
  mockColorScheme.value = 'system';
  mockToast.mockReset();
  mockProbeManagedMembership.mockClear();
  mockReloadManagedWorkspaces.mockClear();
  mockSwitchManagedWorkspace.mockReset();
  mockGetUsage.mockClear();
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  document.body.innerHTML = '';
});

describe('UserMenu feedback entry', () => {
  it.each([
    ['signed in', 'authenticated'],
    ['signed out', null],
  ])('lists Feedback after Settings, Appearance and Language when %s and asks the app to open feedback when chosen', async (_state, providerStatus) => {
    mockManagedProviderStatus.value = providerStatus;
    const onOpenFeedback = vi.fn();
    const { el } = mountUserMenu('en', { onOpenFeedback });
    await nextTick();

    const menu = await openMenu(el);
    const labels = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"] .user-menu-item-label')].map((label) => label.textContent?.trim());
    expect(labels.filter((label) => label === 'Settings' || label === 'Appearance' || label === 'Language' || label === 'Feedback')).toEqual(['Settings', 'Appearance', 'Language', 'Feedback']);
    const feedback = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.querySelector('.user-menu-item-label')?.textContent?.trim() === 'Feedback');
    if (!feedback) throw new Error('Expected a Feedback menu item');

    feedback.click();
    await nextTick();

    expect(onOpenFeedback).toHaveBeenCalledTimes(1);
    expect(el.querySelector('.user-menu-trigger')?.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('UserMenu sign-in state', () => {
  it('stays open and offers sign in when the session expires while the menu is open', async () => {
    const onLogin = vi.fn();
    const { el } = mountUserMenu('en', { onLogin });
    await openMenu(el);

    mockManagedProviderStatus.value = null;
    await nextTick();
    await nextTick();

    expect(el.querySelector('.user-menu-trigger')?.getAttribute('aria-expanded')).toBe('true');
    const login = document.body.querySelector<HTMLElement>('.user-menu .user-menu-login');
    if (!login) throw new Error('Expected a sign in menu item');

    login.click();
    await nextTick();

    expect(onLogin).toHaveBeenCalledTimes(1);
    expect(el.querySelector('.user-menu-trigger')?.getAttribute('aria-expanded')).toBe('false');
  });

  it('closes the menu when the membership revoked dialog opens', async () => {
    const { el } = mountUserMenu('en');
    await openMenu(el);

    mockBusinessMembershipRevokedOpen.value = true;
    await nextTick();

    expect(el.querySelector('.user-menu-trigger')?.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('UserMenu enterprise workspace behavior', () => {
  it('hides the workspace section and retry button for pure personal users while loading, on error, and when loaded', async () => {
    mockManagedWorkspacesLoading.value = true;
    const { el } = mountUserMenu('zh');
    const menu = await openMenu(el);

    expect(menu.querySelector('.user-menu-section-title')).toBeNull();
    expect(menu.textContent).not.toContain('工作空间');
    expect(menu.textContent).not.toContain('正在加载工作空间');
    expect(menu.textContent).not.toContain('重试');

    mockManagedWorkspacesLoading.value = false;
    mockManagedWorkspacesError.value = 'Network unavailable';
    await nextTick();

    expect(menu.querySelector('.user-menu-section-title')).toBeNull();
    expect(menu.textContent).not.toContain('暂时无法加载工作空间');
    expect(menu.textContent).not.toContain('重试');

    mockManagedWorkspacesError.value = null;
    mockManagedWorkspaces.value = [personalWorkspace];
    await nextTick();

    expect(menu.querySelector('.user-menu-section-title')).toBeNull();
    expect(menu.querySelectorAll('.user-menu-ws-item')).toHaveLength(0);
    expect(menu.textContent).not.toContain('重试');
  });

  it('renders localized workspace heading, single-row trigger without workspace subtitle, and hides businessId', async () => {
    mockManagedUserInfo.value = {
      ...baseUserInfo,
      userLevelName: 'Team',
      workspaceName: 'Acme Studio',
    };
    mockManagedWorkspaces.value = [
      { ...personalWorkspace, current: false },
      { ...businessWorkspace, current: true },
    ];

    const { el } = mountUserMenu('zh');
    await nextTick();

    const trigger = el.querySelector<HTMLButtonElement>('.user-menu-trigger')!;
    expect(trigger.classList.contains('user-menu-trigger--stacked')).toBe(false);
    expect(trigger.querySelector('.user-menu-workspace-sub')).toBeNull();
    expect(trigger.textContent).toContain('Alice');
    expect(trigger.textContent).toContain('Team');
    expect(trigger.textContent).not.toContain('Acme Studio');
    expect(trigger.textContent).not.toContain('个人空间');

    const menu = await openMenu(el);
    expect(menu.querySelector('.user-menu-section-title')?.textContent?.trim()).toBe('工作空间');

    const items = [...menu.querySelectorAll<HTMLElement>('.user-menu-ws-item')];
    expect(items).toHaveLength(2);
    expect(menu.textContent).toContain('Acme Studio');
    expect(menu.textContent).not.toContain('biz_acme_991');
    for (const item of items) {
      expect(item.getAttribute('title') ?? '').not.toContain('biz_acme_991');
    }
  });

  it('shows inline spinner only on the switching target without progress banner and emits a success toast on completion', async () => {
    mockManagedWorkspaces.value = [personalWorkspace, businessWorkspace];

    let resolveSwitch!: (outcome: SwitchManagedWorkspaceOutcome) => void;
    mockSwitchManagedWorkspace.mockImplementation(
      (target) =>
        new Promise<SwitchManagedWorkspaceOutcome>((resolve) => {
          mockSwitchingWorkspaceKey.value =
            target.kind === 'personal' ? 'personal' : `business:${target.businessId}`;
          resolveSwitch = (outcome) => {
            mockSwitchingWorkspaceKey.value = null;
            resolve(outcome);
          };
        }),
    );

    const { el } = mountUserMenu('zh');
    const menu = await openMenu(el);

    const items = [...menu.querySelectorAll<HTMLButtonElement>('.user-menu-ws-item')];
    const personalItem = items.find((item) => item.textContent?.includes('Alice'));
    const businessItem = items.find((item) => item.textContent?.includes('Acme Studio'));
    if (!personalItem || !businessItem) throw new Error('Expected both workspace items');

    businessItem.click();
    await nextTick();

    expect(mockSwitchManagedWorkspace).toHaveBeenCalledExactlyOnceWith(
      { kind: 'business', businessId: 'biz_acme_991' },
      'Acme Studio',
    );
    expect(businessItem.querySelector('.ui-spinner')).not.toBeNull();
    expect(personalItem.querySelector('.ui-spinner')).toBeNull();
    expect(menu.querySelector('.user-menu-ws-progress')).toBeNull();
    expect(menu.textContent).not.toContain('正在切换到');

    expect(el.querySelector('.user-menu-trigger')?.getAttribute('aria-expanded')).toBe('true');

    resolveSwitch({ ok: true });
    await Promise.resolve();
    await nextTick();

    expect(mockToast).toHaveBeenCalledExactlyOnceWith({
      variant: 'success',
      position: 'bottom-right',
      title: '当前身份已切换为「Acme Studio」，后续用量计入对应空间',
    });
    expect(el.querySelector('.user-menu-trigger')?.getAttribute('aria-expanded')).toBe('false');
  });

  it.each([
    {
      locale: 'zh' as const,
      fallback: '未设置',
      moreLabel: '更多工作空间',
      toastTitle: '当前身份已切换为「未设置」，后续用量计入对应空间',
    },
    {
      locale: 'en' as const,
      fallback: 'Not set',
      moreLabel: 'More workspaces',
      toastTitle: 'Switched to Not set. Usage will be billed accordingly.',
    },
  ])(
    'renders $fallback for unnamed business workspaces in $locale and matches the fallback in search',
    async ({ locale, fallback, moreLabel, toastTitle }) => {
      const unnamed: ManagedWorkspace = {
        kind: 'business',
        key: 'business:biz_unnamed',
        businessId: 'biz_unnamed',
        name: '',
        status: 'STATUS_ACTIVE',
        current: false,
        disabled: false,
        switchable: true,
        roles: ['ROLE_OWNER'],
      };
      const blankNamed: ManagedWorkspace = {
        ...unnamed,
        key: 'business:biz_blank',
        businessId: 'biz_blank',
        name: '   ',
      };
      mockManagedWorkspaces.value = [personalWorkspace, businessWorkspace, unnamed, blankNamed];
      mockSwitchManagedWorkspace.mockResolvedValue({ ok: true });

      const { el } = mountUserMenu(locale);
      const menu = await openMenu(el);

      const inlineItems = [...menu.querySelectorAll<HTMLElement>('.user-menu-ws-item')];
      expect(inlineItems).toHaveLength(3);
      expect(inlineItems[1]?.querySelector('.user-menu-ws-name')?.textContent).toBe('Acme Studio');
      expect(inlineItems[2]?.querySelector('.user-menu-ws-name')?.textContent).toBe(fallback);
      expect(inlineItems[2]?.getAttribute('title')).toContain(`${fallback} · `);

      const moreRow = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"], button')].find(
        (row) => row.textContent?.includes(moreLabel),
      );
      if (!moreRow) throw new Error('Expected overflow workspaces trigger row');
      moreRow.click();
      await nextTick();
      await nextTick();

      const submenu = document.body.querySelector<HTMLElement>('.user-submenu--workspaces');
      const searchInput = submenu?.querySelector<HTMLInputElement>('input');
      if (!searchInput) throw new Error('Expected workspace search input');
      searchInput.value = fallback;
      searchInput.dispatchEvent(new Event('input'));
      await nextTick();

      const matches = [...submenu!.querySelectorAll<HTMLButtonElement>('.user-menu-ws-item')];
      expect(matches).toHaveLength(1);
      expect(matches[0]?.querySelector('.user-menu-ws-name')?.textContent).toBe(fallback);

      matches[0]!.click();
      await Promise.resolve();
      await nextTick();

      expect(mockSwitchManagedWorkspace).toHaveBeenCalledExactlyOnceWith(
        { kind: 'business', businessId: 'biz_blank' },
        '   ',
      );
      expect(mockToast).toHaveBeenCalledExactlyOnceWith({
        variant: 'success',
        position: 'bottom-right',
        title: toastTitle,
      });
    },
  );

  it('keeps showing the error notice and retry button when an enterprise workspace user fails to load workspaces', async () => {
    mockManagedUserInfo.value = {
      ...baseUserInfo,
      workspaceName: 'Acme Studio',
    };
    mockManagedWorkspaces.value = [];
    mockManagedWorkspacesLoading.value = false;
    mockManagedWorkspacesError.value = 'Workspace service unavailable';

    const { el } = mountUserMenu('zh');
    const menu = await openMenu(el);

    expect(menu.querySelector('.user-menu-section-title')?.textContent?.trim()).toBe('工作空间');
    expect(menu.textContent).toContain('暂时无法加载工作空间');

    const retryButton = [...menu.querySelectorAll<HTMLButtonElement>('button')].find(
      (btn) => btn.textContent?.trim() === '重试',
    );
    expect(retryButton).toBeDefined();

    retryButton!.click();
    expect(mockReloadManagedWorkspaces).toHaveBeenCalledTimes(1);
  });

  it('keeps the overflow workspace submenu open on mouseleave while switching and shows a spinner on the parent row after Escape', async () => {
    const secondBusinessWorkspace: ManagedWorkspace = {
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
    const overflowBusinessWorkspace: ManagedWorkspace = {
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
      secondBusinessWorkspace,
      overflowBusinessWorkspace,
    ];

    let resolveSwitch!: (outcome: SwitchManagedWorkspaceOutcome) => void;
    mockSwitchManagedWorkspace.mockImplementation(
      (target) =>
        new Promise<SwitchManagedWorkspaceOutcome>((resolve) => {
          mockSwitchingWorkspaceKey.value =
            target.kind === 'personal' ? 'personal' : `business:${target.businessId}`;
          resolveSwitch = (outcome) => {
            mockSwitchingWorkspaceKey.value = null;
            resolve(outcome);
          };
        }),
    );

    vi.useFakeTimers();
    try {
      const { el } = mountUserMenu('zh');
      const menu = await openMenu(el);

      const moreRow = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"], button')].find((row) =>
        row.textContent?.includes('更多工作空间'),
      );
      if (!moreRow) throw new Error('Expected overflow workspaces trigger row');

      moreRow.click();
      await nextTick();
      await nextTick();

      const submenu = document.body.querySelector<HTMLElement>('.user-submenu--workspaces');
      if (!submenu) throw new Error('Expected overflow workspaces submenu to open');

      const overflowItem = [...submenu.querySelectorAll<HTMLButtonElement>('.user-menu-ws-item')].find((item) =>
        item.textContent?.includes('Cobalt Works'),
      );
      if (!overflowItem) throw new Error('Expected fourth workspace inside overflow submenu');

      overflowItem.click();
      await nextTick();

      expect(mockSwitchManagedWorkspace).toHaveBeenCalledExactlyOnceWith(
        { kind: 'business', businessId: 'biz_cobalt_993' },
        'Cobalt Works',
      );
      expect(overflowItem.querySelector('.ui-spinner')).not.toBeNull();

      submenu.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
      vi.advanceTimersByTime(300);
      await nextTick();
      vi.advanceTimersByTime(50);
      await nextTick();

      const openSubmenuAfterLeave = document.body.querySelector<HTMLElement>('.user-submenu--workspaces');
      expect(openSubmenuAfterLeave).not.toBeNull();
      expect(moreRow.getAttribute('aria-expanded')).toBe('true');
      const overflowItemAfterLeave = [
        ...openSubmenuAfterLeave!.querySelectorAll<HTMLButtonElement>('.user-menu-ws-item'),
      ].find((item) => item.textContent?.includes('Cobalt Works'));
      expect(overflowItemAfterLeave?.querySelector('.ui-spinner')).not.toBeNull();

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await nextTick();
      vi.advanceTimersByTime(50);
      await nextTick();

      expect(moreRow.getAttribute('aria-expanded')).toBe('false');
      expect(document.body.querySelector('.user-submenu--workspaces')).toBeNull();
      expect(document.body.querySelector('.user-menu')).not.toBeNull();
      expect(moreRow.querySelector('.ui-spinner')).not.toBeNull();

      resolveSwitch({ ok: true });
      await Promise.resolve();
      await nextTick();

      expect(el.querySelector('.user-menu-trigger')?.getAttribute('aria-expanded')).toBe('false');
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders workspace switching and hides sign out in Remote Control (?rc=1) mode', async () => {
    const previousUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    mockManagedWorkspaces.value = [personalWorkspace, businessWorkspace];
    mockSwitchManagedWorkspace.mockResolvedValueOnce({ ok: true });

    window.history.replaceState({}, '', '/devices/dev-1/?rc=1');
    try {
      const { el } = mountUserMenu('zh');
      const menu = await openMenu(el);

      expect(menu.querySelector('.user-menu-section-title')?.textContent?.trim()).toBe('工作空间');
      expect(menu.textContent).not.toContain('退出登录');
      expect(menu.querySelector('[data-icon="log-out"]')).toBeNull();

      const items = [...menu.querySelectorAll<HTMLButtonElement>('.user-menu-ws-item')];
      const businessItem = items.find((item) => item.textContent?.includes('Acme Studio'));
      if (!businessItem) throw new Error('Expected business workspace item in RC mode');

      businessItem.click();
      await Promise.resolve();
      await nextTick();

      expect(mockSwitchManagedWorkspace).toHaveBeenCalledExactlyOnceWith(
        { kind: 'business', businessId: 'biz_acme_991' },
        'Acme Studio',
      );
      expect(mockToast).toHaveBeenCalledExactlyOnceWith({
        variant: 'success',
        position: 'bottom-right',
        title: '当前身份已切换为「Acme Studio」，后续用量计入对应空间',
      });
      expect(el.querySelector('.user-menu-trigger')?.getAttribute('aria-expanded')).toBe('false');
    } finally {
      window.history.replaceState({}, '', previousUrl);
    }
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

    const { el } = mountUserMenu('zh');
    const menu = await openMenu(el);

    const businessItem = [...menu.querySelectorAll<HTMLButtonElement>('.user-menu-ws-item')].find((item) =>
      item.textContent?.includes('Acme Studio'),
    );
    if (!businessItem) throw new Error('Expected business workspace item');

    businessItem.click();
    await Promise.resolve();
    await nextTick();

    expect(mockToast).toHaveBeenNthCalledWith(1, {
      variant: 'danger',
      position: 'bottom-right',
      title: '企业空间已停用',
      message: '请联系企业管理员恢复使用',
    });
    expect(el.querySelector('.user-menu-trigger')?.getAttribute('aria-expanded')).toBe('true');

    businessItem.click();
    await Promise.resolve();
    await nextTick();

    expect(mockToast).toHaveBeenNthCalledWith(2, {
      variant: 'danger',
      position: 'bottom-right',
      title: '切换工作空间失败',
      message: 'Workspace service temporarily unavailable',
    });
  });

  it('probes managed membership on open and disables workspace retry buttons while a switch is in flight', async () => {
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
    mockManagedWorkspacesError.value = 'Workspace service unavailable';

    const { el } = mountUserMenu('zh');
    await nextTick();
    expect(mockProbeManagedMembership).not.toHaveBeenCalled();

    const menu = await openMenu(el);
    expect(mockProbeManagedMembership).toHaveBeenCalledTimes(1);

    const moreRow = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"], button')].find((row) =>
      row.textContent?.includes('更多工作空间'),
    );
    if (!moreRow) throw new Error('Expected overflow workspaces trigger row');
    moreRow.click();
    await nextTick();
    await nextTick();

    mockManagedWorkspaces.value = [personalWorkspace, businessWorkspace];
    await nextTick();

    const submenu = document.body.querySelector<HTMLElement>('.user-submenu--workspaces');
    if (!submenu) throw new Error('Expected overflow submenu to remain open while workspacesError is set');

    const inlineRetry = [...menu.querySelectorAll<HTMLButtonElement>('button')].find(
      (btn) => btn.textContent?.trim() === '重试',
    );
    const submenuRetry = [...submenu.querySelectorAll<HTMLButtonElement>('button')].find(
      (btn) => btn.textContent?.trim() === '重试',
    );
    if (!inlineRetry || !submenuRetry) throw new Error('Expected retry buttons in menu and submenu');

    expect(inlineRetry.disabled).toBe(false);
    expect(submenuRetry.disabled).toBe(false);

    mockSwitchingWorkspaceKey.value = 'business:biz_acme_991';
    await nextTick();

    expect(inlineRetry.disabled).toBe(true);
    expect(submenuRetry.disabled).toBe(true);
    inlineRetry.click();
    submenuRetry.click();
    expect(mockReloadManagedWorkspaces).not.toHaveBeenCalled();

    mockSwitchingWorkspaceKey.value = null;
    await nextTick();

    expect(inlineRetry.disabled).toBe(false);
    expect(submenuRetry.disabled).toBe(false);
    inlineRetry.click();
    expect(mockReloadManagedWorkspaces).toHaveBeenCalledTimes(1);
  });
});

describe('UserMenu usage submenu', () => {
  let styleEl: HTMLStyleElement;

  beforeEach(() => {
    const css = [...userMenuSource.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)]
      .map((match) => match[1] ?? '')
      .join('\n');
    styleEl = document.createElement('style');
    styleEl.textContent = css;
    document.head.append(styleEl);
  });

  afterEach(() => {
    styleEl.remove();
    mockGetUsage.mockResolvedValue({ kind: 'ok', quota: [] });
  });

  it('capitalizes English reset hints and lets quota labels and reset hints wrap instead of truncating', async () => {
    const resetAt = new Date(Date.now() + (21 * 86400 + 20 * 3600 + 28 * 60 + 30) * 1000).toISOString();
    mockGetUsage.mockResolvedValue({
      kind: 'ok',
      quota: {
        usages: {
          limit5h: { usedRatio: 0.32, resetAt },
          limit7d: { usedRatio: 0.58, resetAt },
          monthTotal: { usedRatio: 0.11, resetAt },
        },
        extraUsage: null,
      },
    });

    const { el } = mountUserMenu('en');
    const menu = await openMenu(el);
    const usageRow = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((row) =>
      row.textContent?.includes('Plan Usage'),
    );
    if (!usageRow) throw new Error('Expected Plan Usage menu item');
    usageRow.click();
    await nextTick();
    await Promise.resolve();
    await nextTick();

    const rows = [...document.body.querySelectorAll<HTMLElement>('.user-menu-usage-row')];
    expect(rows.map((row) => row.querySelector('.user-menu-usage-label')?.textContent?.trim())).toEqual([
      '5h limit',
      'Weekly limit',
      'Monthly limit',
    ]);
    const monthlyRow = rows[2]!;
    const label = monthlyRow.querySelector<HTMLElement>('.user-menu-usage-label')!;
    const value = monthlyRow.querySelector<HTMLElement>('.user-menu-usage-value')!;
    const hint = monthlyRow.querySelector<HTMLElement>('.user-menu-usage-hint')!;
    for (const item of [label, value]) {
      expect(getComputedStyle(item).whiteSpace).toBe('nowrap');
      expect(getComputedStyle(item).textOverflow).not.toBe('ellipsis');
    }
    expect(getComputedStyle(hint).whiteSpace).not.toBe('nowrap');
    expect(getComputedStyle(hint).wordBreak).toBe('keep-all');
    expect(getComputedStyle(hint).overflowWrap).toBe('break-word');
    expect(getComputedStyle(hint).textOverflow).not.toBe('ellipsis');
    expect(hint.textContent?.trim()).toMatch(/^Resets in 21d 20h 28m$/);
  });

  it('shows full text in a hover tooltip only when menu labels or row values are truncated', async () => {
    const observers: ResizeObserverCallback[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly cb: ResizeObserverCallback) {}
        observe(): void {
          observers.push(this.cb);
        }
        unobserve(): void {}
        disconnect(): void {}
      },
    );
    vi.useFakeTimers();
    try {
      mockManagedUserInfo.value = { ...baseUserInfo, userLevel: 10 };
      const { el } = mountUserMenu('en');
      const menu = await openMenu(el);
      const upgrade = [...menu.querySelectorAll<HTMLElement>('.user-menu-item-label')].find(
        (node) => node.textContent?.trim() === 'Upgrade membership',
      );
      if (!upgrade) throw new Error('Expected Upgrade membership menu item');
      const values = [...menu.querySelectorAll<HTMLElement>('.user-menu-row-value')];
      expect(values.map((node) => node.textContent?.trim())).toEqual(['System', 'English']);

      let x = 0;
      const hoverTooltip = async (target: HTMLElement): Promise<string | null> => {
        for (let i = 0; i < 2; i++) {
          x += 17;
          target.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: x, clientY: 15 }));
        }
        await vi.advanceTimersByTimeAsync(200);
        await nextTick();
        const text = document.body.querySelector('.ui-tip__bubble')?.textContent?.trim() ?? null;
        target.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
        await nextTick();
        return text;
      };

      expect(await hoverTooltip(upgrade)).toBeNull();

      for (const target of [upgrade, ...values]) {
        Object.defineProperty(target, 'clientWidth', { value: 24, configurable: true });
        Object.defineProperty(target, 'scrollWidth', { value: 120, configurable: true });
      }
      for (const cb of observers) cb([], {} as ResizeObserver);
      await nextTick();

      expect(await hoverTooltip(upgrade)).toBe('Upgrade membership');
      expect(await hoverTooltip(values[0]!)).toBe('System');
      expect(await hoverTooltip(values[1]!)).toBe('English');
    } finally {
      vi.useRealTimers();
    }
  });
});
