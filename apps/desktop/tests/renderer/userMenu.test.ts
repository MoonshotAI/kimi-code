// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import { initClientApi, resetClientApi } from '@moonshot-ai/app-client/client';
import { useConfirmDialog } from '@moonshot-ai/app-client/composables';
import { createFakeKimiWebApi } from '@moonshot-ai/app-client/testing';
import type { SwitchManagedWorkspaceOutcome } from '@moonshot-ai/app-client/stores';
import { agentRunsSsoStore, configStore } from '@moonshot-ai/app-client/stores';
import { BUSINESS_WORKSPACE_DISABLED_ERROR_CODE, type AgentRunsUserInfo } from '@moonshot-ai/app-core/api';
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
const mockAgentRunsLogout = vi.fn().mockResolvedValue({ loggedOut: true });

vi.mock('@moonshot-ai/app-client/client', async (importOriginal) => ({
  ...await importOriginal<typeof import('@moonshot-ai/app-client/client')>(),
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

vi.mock('@moonshot-ai/app-client/contracts', () => ({
  track: vi.fn(),
}));

import UserMenu from '../../src/renderer/components/UserMenu.vue';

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

const agentRunsUserInfo: AgentRunsUserInfo = {
  sub: 'sso-example',
  preferredUsername: 'example-user',
  username: 'example-user',
  name: 'SSO Example',
  displayName: 'SSO Example',
  tenantId: 'example-tenant',
  tenantCode: 'example',
  tenantName: 'Example Team',
  isPlatformAdmin: false,
  roles: ['member'],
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

function menuItem(menu: HTMLElement, label: string): HTMLElement {
  const item = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find((entry) => entry.textContent?.trim() === label);
  if (!item) throw new Error(`Expected a ${label} menu item`);
  return item;
}

beforeEach(() => {
  configStore().experimentalFlags = {};
  agentRunsSsoStore().reset();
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
  mockLogout.mockReset().mockImplementation(async () => {
    mockManagedProviderStatus.value = null;
    mockManagedUserInfo.value = null;
  });
  mockAgentRunsLogout.mockReset().mockResolvedValue({ loggedOut: true });
  initClientApi(createFakeKimiWebApi({ logoutAgentRunsSso: mockAgentRunsLogout }));
});

describe('UserMenu AgentRuns SSO experiment', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([false, true])('refreshes AgentRuns when enabled=%s without adding a sign-in action', async (enabled) => {
    configStore().experimentalFlags = { agentruns_sso: enabled };
    const refresh = vi.spyOn(agentRunsSsoStore(), 'refreshStatus').mockResolvedValue(undefined);
    const { el } = mountUserMenu('en');
    const menu = await openMenu(el);

    expect(menu.textContent).not.toContain('Sign in with AgentRuns');
    expect(menu.textContent).toContain('Sign out');
    expect(refresh).toHaveBeenCalledTimes(enabled ? 1 : 0);
  });

  it('keeps a cached AgentRuns account hidden after its experiment is disabled', async () => {
    mockManagedProviderStatus.value = null;
    agentRunsSsoStore().signedIn = true;
    const refresh = vi.spyOn(agentRunsSsoStore(), 'refreshStatus').mockResolvedValue(undefined);
    const { el } = mountUserMenu('en');
    const menu = await openMenu(el);

    expect(menu.textContent).not.toContain('AgentRuns');
    expect(el.querySelector('.user-menu-trigger')?.textContent).not.toContain('AgentRuns');
    expect(refresh).not.toHaveBeenCalled();
  });

  it.each([
    { state: 'Kimi only', kimi: true, sso: false, displayName: 'Alice' },
    { state: 'AgentRuns only', kimi: false, sso: true, displayName: 'SSO Example' },
    { state: 'both accounts', kimi: true, sso: true, displayName: 'Alice' },
  ])('shows and signs out the current account when signed in with $state', async ({ kimi, sso: ssoSignedIn, displayName }) => {
    configStore().experimentalFlags = { agentruns_sso: true };
    mockManagedProviderStatus.value = kimi ? 'authenticated' : null;
    const sso = agentRunsSsoStore();
    sso.signedIn = ssoSignedIn;
    sso.userInfo = ssoSignedIn ? agentRunsUserInfo : null;
    vi.spyOn(sso, 'refreshStatus').mockResolvedValue(undefined);
    const onLogin = vi.fn();
    const { el } = mountUserMenu('en', { onLogin });
    const menu = await openMenu(el);

    expect(menu.textContent).not.toContain('Sign in with AgentRuns');
    expect(menu.textContent).not.toContain('Sign out of AgentRuns');
    expect(menu.textContent?.includes('AgentRuns account')).toBe(!kimi && ssoSignedIn);
    expect(menu.textContent?.includes('SSO Example')).toBe(!kimi && ssoSignedIn);
    expect(menu.textContent?.includes('Example Team')).toBe(!kimi && ssoSignedIn);
    expect(el.querySelector('.user-menu-name')?.textContent).toBe(displayName);
    expect(menu.querySelector('.user-menu-login')).toBeNull();
    menuItem(menu, 'Sign out').click();
    await nextTick();
    const dialog = useConfirmDialog();
    expect(dialog.current.value).toMatchObject({
      title: 'Sign out', message: 'Are you sure you want to sign out?', variant: 'danger',
    });
    expect(mockLogout).not.toHaveBeenCalled();
    expect(mockAgentRunsLogout).not.toHaveBeenCalled();

    await dialog.runAction();
    await nextTick();

    expect(dialog.current.value).toBeNull();
    expect(mockLogout).toHaveBeenCalledTimes(kimi ? 1 : 0);
    expect(mockAgentRunsLogout).toHaveBeenCalledTimes(kimi ? 0 : 1);
    expect(mockManagedProviderStatus.value).toBeNull();
    expect(sso.signedIn).toBe(kimi && ssoSignedIn);
    expect(sso.userInfo).toEqual(kimi && ssoSignedIn ? agentRunsUserInfo : null);
    expect(onLogin).not.toHaveBeenCalled();
  });

  it('offers sign-in when neither account is signed in', async () => {
    configStore().experimentalFlags = { agentruns_sso: true };
    mockManagedProviderStatus.value = null;
    vi.spyOn(agentRunsSsoStore(), 'refreshStatus').mockResolvedValue(undefined);
    const onLogin = vi.fn();
    const { el } = mountUserMenu('en', { onLogin });
    const menu = await openMenu(el);

    expect(el.querySelector('.user-menu-name')?.textContent).toBe('Not signed in');
    expect(menu.textContent).not.toContain('AgentRuns account');
    expect(menu.textContent).not.toContain('Sign out');
    menuItem(menu, 'Sign in').click();
    expect(onLogin).toHaveBeenCalledTimes(1);
    expect(useConfirmDialog().current.value).toBeNull();
    expect(mockLogout).not.toHaveBeenCalled();
    expect(mockAgentRunsLogout).not.toHaveBeenCalled();
  });

  it.each(['Kimi', 'AgentRuns'])('keeps the %s account signed in when confirmation is cancelled', async (provider) => {
    configStore().experimentalFlags = { agentruns_sso: true };
    mockManagedProviderStatus.value = provider === 'Kimi' ? 'authenticated' : null;
    const sso = agentRunsSsoStore();
    sso.signedIn = provider === 'AgentRuns';
    sso.userInfo = sso.signedIn ? agentRunsUserInfo : null;
    vi.spyOn(sso, 'refreshStatus').mockResolvedValue(undefined);
    const { el } = mountUserMenu('en');
    menuItem(await openMenu(el), 'Sign out').click();
    expect(useConfirmDialog().current.value).not.toBeNull();

    useConfirmDialog().settle(false);
    await nextTick();

    expect(mockLogout).not.toHaveBeenCalled();
    expect(mockAgentRunsLogout).not.toHaveBeenCalled();
    expect(mockManagedProviderStatus.value).toBe(provider === 'Kimi' ? 'authenticated' : null);
    expect(sso.signedIn).toBe(provider === 'AgentRuns');
    expect(sso.userInfo).toEqual(provider === 'AgentRuns' ? agentRunsUserInfo : null);
    expect(mockToast).not.toHaveBeenCalled();
  });

  it.each(['Kimi', 'AgentRuns'])('retains the %s account and reports a failed confirmed sign-out', async (provider) => {
    configStore().experimentalFlags = { agentruns_sso: true };
    mockManagedProviderStatus.value = provider === 'Kimi' ? 'authenticated' : null;
    const sso = agentRunsSsoStore();
    sso.signedIn = provider === 'AgentRuns';
    sso.userInfo = sso.signedIn ? agentRunsUserInfo : null;
    vi.spyOn(sso, 'refreshStatus').mockResolvedValue(undefined);
    const logout = provider === 'Kimi' ? mockLogout : mockAgentRunsLogout;
    logout.mockRejectedValueOnce(new Error('Account service unavailable'));
    const { el } = mountUserMenu('en');
    menuItem(await openMenu(el), 'Sign out').click();
    expect(useConfirmDialog().current.value).not.toBeNull();

    await useConfirmDialog().runAction();
    await nextTick();

    expect(useConfirmDialog().current.value).toBeNull();
    expect(logout).toHaveBeenCalledTimes(1);
    expect(provider === 'Kimi' ? mockAgentRunsLogout : mockLogout).not.toHaveBeenCalled();
    expect(mockManagedProviderStatus.value).toBe(provider === 'Kimi' ? 'authenticated' : null);
    expect(sso.signedIn).toBe(provider === 'AgentRuns');
    expect(sso.userInfo).toEqual(provider === 'AgentRuns' ? agentRunsUserInfo : null);
    expect(mockToast).toHaveBeenCalledExactlyOnceWith({
      variant: 'danger',
      position: 'bottom-right',
      title: 'Log out failed. Check your connection and try again',
      message: 'Account service unavailable',
    });
  });

  it('keeps the selected AgentRuns sign-out target when Kimi signs in during confirmation', async () => {
    configStore().experimentalFlags = { agentruns_sso: true };
    mockManagedProviderStatus.value = null;
    const sso = agentRunsSsoStore();
    sso.signedIn = true;
    sso.userInfo = agentRunsUserInfo;
    vi.spyOn(sso, 'refreshStatus').mockResolvedValue(undefined);
    const { el } = mountUserMenu('en');
    menuItem(await openMenu(el), 'Sign out').click();
    expect(useConfirmDialog().current.value).not.toBeNull();
    mockManagedProviderStatus.value = 'authenticated';
    await nextTick();

    await useConfirmDialog().runAction();
    await nextTick();

    expect(mockLogout).not.toHaveBeenCalled();
    expect(mockAgentRunsLogout).toHaveBeenCalledTimes(1);
    expect(mockManagedProviderStatus.value).toBe('authenticated');
    expect(sso.signedIn).toBe(false);
    expect(sso.userInfo).toBeNull();
  });

  it('keeps sign-out hidden for an AgentRuns account in Remote Control mode', async () => {
    configStore().experimentalFlags = { agentruns_sso: true };
    mockManagedProviderStatus.value = null;
    agentRunsSsoStore().signedIn = true;
    vi.spyOn(agentRunsSsoStore(), 'refreshStatus').mockResolvedValue(undefined);
    const previousUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    window.history.replaceState({}, '', '/devices/device-example/?rc=1');
    try {
      const { el } = mountUserMenu('en');
      const menu = await openMenu(el);

      expect(el.querySelector('.user-menu-name')?.textContent).toBe('AgentRuns account');
      expect(menu.textContent).not.toContain('Sign out');
      expect(menu.querySelector('.user-menu-login')).toBeNull();
    } finally {
      window.history.replaceState({}, '', previousUrl);
    }
  });
});

afterEach(() => {
  useConfirmDialog().settle(false);
  resetClientApi();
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
