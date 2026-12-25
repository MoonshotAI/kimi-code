// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { onToast } from '../../src/renderer/client/client';
import { authStore } from '../../src/renderer/client/stores';
import { BUSINESS_WORKSPACE_DISABLED_ERROR_CODE } from '../../src/renderer/core/api';
import type {
  ManagedUserInfo,
  ManagedUserInfoResult,
  ManagedWorkspace,
  ManagedWorkspaceSwitchResult,
  ManagedWorkspaceTarget,
  ManagedWorkspacesResult,
} from '../../src/renderer/api/types';
import UserMenu from '../../src/renderer/components/UserMenu.vue';
import { within } from './features/helpers/dom';
import { settle, typeInto, useLiveUi } from './support/liveUi';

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

function business(businessId: string, name: string, extra: Partial<ManagedWorkspace> = {}): ManagedWorkspace {
  return {
    kind: 'business',
    key: `business:${businessId}`,
    businessId,
    name,
    status: 'STATUS_ACTIVE',
    current: false,
    disabled: false,
    switchable: true,
    roles: ['ROLE_MEMBER'],
    ...extra,
  } as ManagedWorkspace;
}

const businessWorkspace = business('biz_acme_991', 'Acme Studio');
const betaWorkspace = business('biz_beta_992', 'Beta Labs');
const cobaltWorkspace = business('biz_cobalt_993', 'Cobalt Works');

interface Account {
  signedIn: boolean;
  user: () => ManagedUserInfoResult | Promise<ManagedUserInfoResult>;
  workspaces: () => ManagedWorkspacesResult | Promise<ManagedWorkspacesResult>;
  switchTo: (target: ManagedWorkspaceTarget) => ManagedWorkspaceSwitchResult | Promise<ManagedWorkspaceSwitchResult>;
}

const account: Account = {
  signedIn: false,
  user: () => ({ kind: 'error', message: 'signed out' }),
  workspaces: () => ({ kind: 'ok', workspaces: [] }),
  switchTo: (target) => ({ kind: 'ok', provider: 'managed:kimi-code', target }),
};

const ui = useLiveUi({
  locale: 'zh',
  server: {
    getAuth: async () => ({ modelsReady: true, providersCount: 1, managedProvider: account.signedIn ? { status: 'authenticated' } : null }),
    getUserInfo: async () => account.user(),
    listManagedWorkspaces: async () => account.workspaces(),
    switchManagedWorkspace: async (target) => account.switchTo(target),
    getUsage: async () => ({ kind: 'ok', quota: { usages: {}, extraUsage: null } }),
    logout: async () => {
      account.signedIn = false;
      return { loggedOut: true };
    },
  },
});

interface ShownToast {
  variant?: string;
  position?: string;
  title?: string;
  message?: string;
}

let toasts: ShownToast[] = [];
let stopToasts: () => void = () => {};

function serveUser(user: ManagedUserInfo): void {
  account.user = () => ({ kind: 'ok', userInfo: user });
}

function serveWorkspaces(workspaces: readonly ManagedWorkspace[]): void {
  account.workspaces = () => ({ kind: 'ok', workspaces });
}

function failWorkspaces(message: string): void {
  account.workspaces = () => ({ kind: 'error', message });
}

function held<T>(): { promise: Promise<T>; release: (value: T) => void } {
  let release!: (value: T) => void;
  const promise = new Promise<T>((resolve) => { release = resolve; });
  return { promise, release };
}

async function accountChanged(): Promise<void> {
  ui.server.onEvent({ type: 'modelCatalogChanged', changed: [], unchanged: [], failed: [] }, { sessionId: '' });
  await settle();
  await settle();
}

async function signIn(): Promise<void> {
  account.signedIn = true;
  await accountChanged();
}

async function showMenu(locale: 'zh' | 'en' = 'zh', props: Record<string, unknown> = {}): Promise<HTMLButtonElement> {
  ui.useLocale(locale);
  const shown = await ui.mount(UserMenu, props);
  const trigger = shown.host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
  if (!trigger) throw new Error('Missing user menu trigger');
  return trigger;
}

async function openMenu(trigger: HTMLButtonElement): Promise<HTMLElement> {
  trigger.click();
  await settle();
  await settle();
  const menu = document.body.querySelector<HTMLElement>('[role="menu"]');
  if (!menu) throw new Error('Expected user menu to open');
  return menu;
}

function workspaceRows(scope: HTMLElement, role: 'menuitem' | 'button' = 'menuitem'): HTMLElement[] {
  return [...scope.querySelectorAll<HTMLElement>(`[role="${role}"][title]`)];
}

function workspaceRow(scope: HTMLElement, name: string, role: 'menuitem' | 'button' = 'menuitem'): HTMLElement {
  const row = workspaceRows(scope, role).find((item) => item.textContent?.includes(name));
  if (!row) throw new Error(`Expected a workspace row for ${name}`);
  return row;
}

function rowWithText(scope: HTMLElement, text: string): HTMLElement {
  const row = [...scope.querySelectorAll<HTMLElement>('[role="menuitem"], button')].find((item) => item.textContent?.includes(text));
  if (!row) throw new Error(`Expected a row containing ${text}`);
  return row;
}

function shows(scope: HTMLElement, text: string): boolean {
  return [...scope.querySelectorAll<HTMLElement>('*')].some((el) => el.children.length === 0 && el.textContent?.trim() === text);
}

function buttonNamed(scope: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...scope.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === text);
}

function busy(row: HTMLElement): boolean {
  return row.querySelector('.ui-spinner') !== null;
}

function workspacesSubmenu(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('[role="dialog"]');
}

async function openMoreWorkspaces(menu: HTMLElement, label: string): Promise<{ moreRow: HTMLElement; submenu: HTMLElement }> {
  const moreRow = rowWithText(menu, label);
  moreRow.click();
  await settle();
  const submenu = workspacesSubmenu();
  if (!submenu) throw new Error('Expected overflow workspaces submenu to open');
  return { moreRow, submenu };
}

beforeEach(async () => {
  toasts = [];
  stopToasts = onToast((event) => {
    if (event.type === 'show' && event.options !== undefined) {
      const { variant, position, title, message } = event.options;
      toasts.push({ variant, position, title, ...(message === undefined ? {} : { message }) } as ShownToast);
    }
  });
  serveUser(baseUserInfo);
  serveWorkspaces([]);
  account.switchTo = (target) => ({ kind: 'ok', provider: 'managed:kimi-code', target });
  await signIn();
});

afterEach(async () => {
  stopToasts();
  account.signedIn = false;
  account.switchTo = (target) => ({ kind: 'ok', provider: 'managed:kimi-code', target });
  await accountChanged();
});

describe('UserMenu feedback entry', () => {
  it.each([
    ['signed in', true],
    ['signed out', false],
  ])('lists Feedback after Settings, Appearance and Language when %s and asks the app to open feedback when chosen', async (_state, signedIn) => {
    if (!signedIn) {
      account.signedIn = false;
      await accountChanged();
    }
    const onOpenFeedback = vi.fn();
    const trigger = await showMenu('en', { onOpenFeedback });

    const menu = await openMenu(trigger);
    const labels = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((item) => item.textContent?.trim() ?? '');
    const order = ['Settings', 'Appearance', 'Language', 'Feedback'].map((name) => labels.findIndex((label) => label.startsWith(name)));
    expect(order.every((index) => index >= 0), labels.join(' | ')).toBe(true);
    expect(order.toSorted((a, b) => a - b)).toEqual(order);

    within(menu).getByRole('menuitem', { name: 'Feedback' }).click();
    await settle();

    expect(onOpenFeedback).toHaveBeenCalledTimes(1);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('UserMenu sign-in state', () => {
  it('shows who is signed in on the trigger and offers sign in once the account is gone', async () => {
    const trigger = await showMenu('en');
    expect(trigger.textContent).toContain('Alice');
    expect(trigger.textContent).toContain('Pro');

    account.signedIn = false;
    await accountChanged();

    expect(trigger.textContent).not.toContain('Alice');
    expect(trigger.textContent).toContain('Not signed in');
  });

  it('stays open and offers sign in when the session expires while the menu is open', async () => {
    const onLogin = vi.fn();
    const trigger = await showMenu('en', { onLogin });
    const menu = await openMenu(trigger);
    expect(menu.textContent).toContain('Sign out');

    account.signedIn = false;
    await accountChanged();

    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(menu.textContent).not.toContain('Sign out');
    const login = within(menu).getByRole('menuitem', { name: 'Sign in' });
    expect(login.textContent).toContain('Sign in');

    login.click();
    await settle();

    expect(onLogin).toHaveBeenCalledTimes(1);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('closes the menu when the account was removed from its enterprise workspace', async () => {
    const trigger = await showMenu('en');
    await openMenu(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    account.user = () => ({ kind: 'error', message: 'removed', errorCode: 'REASON_BUSINESS_MEMBER_REMOVED' });
    await accountChanged();

    try {
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(ui.sent('logout')).toEqual([[{ reason: 'revoked' }]]);
    } finally {
      await authStore().acknowledgeBusinessMembershipRevoked();
    }
  });
});

describe('UserMenu enterprise workspace behavior', () => {
  it('hides the workspace section and retry button for pure personal users while loading, on error, and when loaded', async () => {
    const loading = held<ManagedWorkspacesResult>();
    account.workspaces = () => loading.promise;
    await accountChanged();
    const trigger = await showMenu('zh');
    const menu = await openMenu(trigger);

    expect(shows(menu, '工作空间')).toBe(false);
    expect(menu.textContent).not.toContain('正在加载工作空间');
    expect(menu.textContent).not.toContain('重试');

    loading.release({ kind: 'error', message: 'Network unavailable' });
    failWorkspaces('Network unavailable');
    await accountChanged();

    expect(shows(menu, '工作空间')).toBe(false);
    expect(menu.textContent).not.toContain('暂时无法加载工作空间');
    expect(menu.textContent).not.toContain('重试');

    serveWorkspaces([personalWorkspace]);
    await accountChanged();

    expect(shows(menu, '工作空间')).toBe(false);
    expect(workspaceRows(menu)).toHaveLength(0);
    expect(menu.textContent).not.toContain('重试');
    expect(menu.textContent).toContain('设置');
  });

  it('renders localized workspace heading, single-row trigger without workspace subtitle, and hides businessId', async () => {
    serveUser({ ...baseUserInfo, userLevelName: 'Team', workspaceName: 'Acme Studio' });
    serveWorkspaces([{ ...personalWorkspace, current: false }, { ...businessWorkspace, current: true }]);
    await accountChanged();

    const trigger = await showMenu('zh');
    expect(trigger.textContent).toContain('Alice');
    expect(trigger.textContent).toContain('Team');
    expect(trigger.textContent).not.toContain('Acme Studio');
    expect(trigger.textContent).not.toContain('个人空间');

    const menu = await openMenu(trigger);
    expect(shows(menu, '工作空间'), 'the workspace heading').toBe(true);

    const items = workspaceRows(menu);
    expect(items).toHaveLength(2);
    expect(items.map((item) => item.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      expect.stringContaining('Alice'),
      expect.stringContaining('Acme Studio'),
    ]);
    expect(menu.textContent).not.toContain('biz_acme_991');
    for (const item of items) {
      expect(item.getAttribute('title') ?? '').not.toContain('biz_acme_991');
    }
  });

  it('shows inline spinner only on the switching target without progress banner and emits a success toast on completion', async () => {
    serveWorkspaces([personalWorkspace, businessWorkspace]);
    await accountChanged();
    const switching = held<ManagedWorkspaceSwitchResult>();
    account.switchTo = () => switching.promise;

    const trigger = await showMenu('zh');
    const menu = await openMenu(trigger);
    const personalItem = workspaceRow(menu, 'Alice');
    const businessItem = workspaceRow(menu, 'Acme Studio');

    businessItem.click();
    await settle();

    expect(ui.sent('switchManagedWorkspace')).toEqual([[{ kind: 'business', businessId: 'biz_acme_991' }]]);
    expect(busy(businessItem)).toBe(true);
    expect(busy(personalItem)).toBe(false);
    expect(menu.textContent).not.toContain('正在切换到');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    serveWorkspaces([{ ...personalWorkspace, current: false }, { ...businessWorkspace, current: true }]);
    switching.release({ kind: 'ok', provider: 'managed:kimi-code', target: { kind: 'business', businessId: 'biz_acme_991' } });
    await vi.waitFor(() => { expect(toasts).toHaveLength(1); });

    expect(toasts).toEqual([{
      variant: 'success',
      position: 'bottom-right',
      title: '当前身份已切换为「Acme Studio」，后续用量计入对应空间',
    }]);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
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
      const unnamed = business('biz_unnamed', '', { roles: ['ROLE_OWNER'] });
      const blankNamed = business('biz_blank', '   ', { roles: ['ROLE_OWNER'] });
      serveWorkspaces([personalWorkspace, businessWorkspace, unnamed, blankNamed]);
      await accountChanged();

      const trigger = await showMenu(locale);
      const menu = await openMenu(trigger);

      const inlineItems = workspaceRows(menu);
      expect(inlineItems).toHaveLength(3);
      expect(inlineItems[1]?.textContent).toContain('Acme Studio');
      expect(inlineItems[2]?.textContent).toContain(fallback);
      expect(inlineItems[2]?.getAttribute('title')).toContain(`${fallback} · `);

      const { submenu } = await openMoreWorkspaces(menu, moreLabel);
      const searchInput = submenu.querySelector<HTMLInputElement>('input');
      if (!searchInput) throw new Error('Expected workspace search input');
      typeInto(searchInput, fallback);
      await settle();

      const matches = workspaceRows(submenu, 'button');
      expect(matches).toHaveLength(1);
      expect(matches[0]?.textContent).toContain(fallback);

      matches[0]!.click();
      await vi.waitFor(() => { expect(toasts).toHaveLength(1); });

      expect(ui.sent('switchManagedWorkspace')).toEqual([[{ kind: 'business', businessId: 'biz_blank' }]]);
      expect(toasts).toEqual([{ variant: 'success', position: 'bottom-right', title: toastTitle }]);
    },
  );

  it('keeps the workspace section for the team workspace just switched to while the account is still being read again', async () => {
    serveWorkspaces([{ ...personalWorkspace, current: true }, { ...businessWorkspace, current: false }]);
    await accountChanged();
    const trigger = await showMenu('zh');
    const menu = await openMenu(trigger);

    const readingAccount = held<ManagedUserInfoResult>();
    account.user = () => readingAccount.promise;
    serveWorkspaces([]);
    workspaceRow(menu, 'Acme Studio').click();
    await settle();

    expect(ui.sent('switchManagedWorkspace')).toEqual([[{ kind: 'business', businessId: 'biz_acme_991' }]]);
    expect(toasts).toEqual([]);
    expect(shows(menu, '工作空间'), 'the workspace heading while the account is read again').toBe(true);

    readingAccount.release({ kind: 'ok', userInfo: { ...baseUserInfo, workspaceName: 'Acme Studio' } });
    await vi.waitFor(() => { expect(toasts).toHaveLength(1); });
  });

  it('keeps showing the error notice and retry button when an enterprise workspace user fails to load workspaces', async () => {
    serveUser({ ...baseUserInfo, workspaceName: 'Acme Studio' });
    failWorkspaces('Workspace service unavailable');
    await accountChanged();

    const trigger = await showMenu('zh');
    const menu = await openMenu(trigger);

    expect(shows(menu, '工作空间'), 'the workspace heading').toBe(true);
    expect(menu.textContent).toContain('暂时无法加载工作空间');
    const retryButton = buttonNamed(menu, '重试');
    expect(retryButton).toBeDefined();

    serveWorkspaces([{ ...personalWorkspace, current: false }, { ...businessWorkspace, current: true }]);
    const listedBeforeRetry = ui.sent('listManagedWorkspaces').length;
    retryButton!.click();
    await settle();

    expect(ui.sent('listManagedWorkspaces').length - listedBeforeRetry, 'one click on retry asks the server once').toBe(1);

    expect(menu.textContent).not.toContain('暂时无法加载工作空间');
    expect(workspaceRows(menu).map((item) => item.textContent)).toEqual([
      expect.stringContaining('Alice'),
      expect.stringContaining('Acme Studio'),
    ]);
  });

  it('keeps the overflow workspace submenu open on mouseleave while switching and shows a spinner on the parent row after Escape', async () => {
    serveWorkspaces([personalWorkspace, businessWorkspace, betaWorkspace, cobaltWorkspace]);
    await accountChanged();
    const switching = held<ManagedWorkspaceSwitchResult>();
    account.switchTo = () => switching.promise;

    const trigger = await showMenu('zh');
    const menu = await openMenu(trigger);
    vi.useFakeTimers();
    try {
      const { moreRow, submenu } = await openMoreWorkspaces(menu, '更多工作空间');
      const overflowItem = workspaceRow(submenu, 'Cobalt Works', 'button');

      overflowItem.click();
      await settle();

      expect(ui.sent('switchManagedWorkspace')).toEqual([[{ kind: 'business', businessId: 'biz_cobalt_993' }]]);
      expect(busy(overflowItem)).toBe(true);

      submenu.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
      vi.advanceTimersByTime(300);
      await settle();
      vi.advanceTimersByTime(50);
      await settle();

      const openSubmenuAfterLeave = workspacesSubmenu();
      expect(openSubmenuAfterLeave).not.toBeNull();
      expect(moreRow.getAttribute('aria-expanded')).toBe('true');
      expect(busy(workspaceRow(openSubmenuAfterLeave!, 'Cobalt Works', 'button'))).toBe(true);

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await settle();
      vi.advanceTimersByTime(50);
      await settle();

      expect(moreRow.getAttribute('aria-expanded')).toBe('false');
      expect(workspacesSubmenu()).toBeNull();
      expect(document.body.contains(menu)).toBe(true);
      expect(busy(moreRow)).toBe(true);
    } finally {
      vi.useRealTimers();
    }

    switching.release({ kind: 'ok', provider: 'managed:kimi-code', target: { kind: 'business', businessId: 'biz_cobalt_993' } });
    await vi.waitFor(() => { expect(trigger.getAttribute('aria-expanded')).toBe('false'); });
  });

  it('renders workspace switching and hides sign out in Remote Control (?rc=1) mode', async () => {
    const previousUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    serveWorkspaces([personalWorkspace, businessWorkspace]);
    await accountChanged();

    window.history.replaceState({}, '', '/devices/dev-1/?rc=1');
    try {
      const trigger = await showMenu('zh');
      const menu = await openMenu(trigger);

      expect(shows(menu, '工作空间'), 'the workspace heading').toBe(true);
      expect(menu.textContent).not.toContain('退出登录');

      workspaceRow(menu, 'Acme Studio').click();
      await vi.waitFor(() => { expect(toasts).toHaveLength(1); });

      expect(ui.sent('switchManagedWorkspace')).toEqual([[{ kind: 'business', businessId: 'biz_acme_991' }]]);
      expect(toasts).toEqual([{
        variant: 'success',
        position: 'bottom-right',
        title: '当前身份已切换为「Acme Studio」，后续用量计入对应空间',
      }]);
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
    } finally {
      window.history.replaceState({}, '', previousUrl);
    }
  });

  it('offers sign out outside Remote Control mode', async () => {
    const trigger = await showMenu('zh');
    const menu = await openMenu(trigger);

    expect(within(menu).getByRole('menuitem', { name: '退出登录' }).textContent).toContain('退出登录');
  });

  it('shows the localized disabled-workspace toast when switching fails because the enterprise workspace is disabled', async () => {
    serveWorkspaces([personalWorkspace, businessWorkspace]);
    await accountChanged();
    const answers: ManagedWorkspaceSwitchResult[] = [
      {
        kind: 'error',
        errorCode: BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
        message: 'This business workspace is disabled. Contact your workspace administrator.',
      },
      { kind: 'error', message: 'Workspace service temporarily unavailable' },
    ];
    account.switchTo = () => answers.shift()!;

    const trigger = await showMenu('zh');
    const menu = await openMenu(trigger);

    workspaceRow(menu, 'Acme Studio').click();
    await vi.waitFor(() => { expect(toasts).toHaveLength(1); });

    expect(toasts[0]).toEqual({
      variant: 'danger',
      position: 'bottom-right',
      title: '企业空间已停用',
      message: '请联系企业管理员恢复使用',
    });
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    await settle();
    workspaceRow(menu, 'Acme Studio').click();
    await vi.waitFor(() => { expect(toasts).toHaveLength(2); });

    expect(toasts[1]).toEqual({
      variant: 'danger',
      position: 'bottom-right',
      title: '切换工作空间失败',
      message: 'Workspace service temporarily unavailable',
    });
  });

  it('asks the server for the account again on open and disables workspace retry while a switch is in flight', async () => {
    serveWorkspaces([personalWorkspace, businessWorkspace, betaWorkspace, cobaltWorkspace]);
    await accountChanged();
    failWorkspaces('Workspace service unavailable');
    await accountChanged();

    const trigger = await showMenu('zh');
    const askedBeforeOpen = ui.sent('getUserInfo').length;

    const menu = await openMenu(trigger);
    expect(ui.sent('getUserInfo').length).toBe(askedBeforeOpen + 1);

    const retry = buttonNamed(menu, '重试');
    if (!retry) throw new Error('Expected a retry button in the menu');
    expect(retry.disabled).toBe(false);

    const switching = held<ManagedWorkspaceSwitchResult>();
    account.switchTo = () => switching.promise;
    workspaceRow(menu, 'Acme Studio').click();
    await settle();

    const listedWhileSwitching = ui.sent('listManagedWorkspaces').length;
    expect(retry.disabled).toBe(true);
    retry.click();
    await settle();
    expect(ui.sent('listManagedWorkspaces').length).toBe(listedWhileSwitching);

    switching.release({ kind: 'error', message: 'Workspace service temporarily unavailable' });
    await vi.waitFor(() => { expect(toasts).toHaveLength(1); });
    await settle();

    expect(retry.disabled).toBe(false);
    serveWorkspaces([personalWorkspace, businessWorkspace]);
    retry.click();
    await settle();
    expect(menu.textContent).not.toContain('暂时无法加载工作空间');
    expect(workspaceRows(menu)).toHaveLength(2);
  });
});
