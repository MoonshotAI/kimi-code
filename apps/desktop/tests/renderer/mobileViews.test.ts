// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, reactive, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import type { ConversationStatus, PinnedEntry, Session, WorkspaceGroup } from '../../src/renderer/types';
import type { MainView, RcDevice } from '../../src/renderer/core/lib';
import { parseMobileLocation } from '../../src/renderer/components/mobile/mobileRoute';
import { ProjectShellKey, type ProjectShell } from '../../src/renderer/components/projects/useProjectShell';
import { projectsStore } from '../../src/renderer/client/stores';
import type { AppProjectSummary } from '../../src/renderer/core/api';

vi.mock('../../src/renderer/features', () => ({
  BottomSheet: defineComponent({
    props: { modelValue: Boolean },
    setup(props, { slots }) {
      return () => (props.modelValue ? h('div', { class: 'fake-sheet' }, slots.default?.()) : null);
    },
  }),
  AddWorkspaceDialog: defineComponent({
    setup() {
      return () => h('div', { class: 'fake-add-workspace' });
    },
  }),
}));

const rcData = vi.hoisted(() => ({
  devicesVal: [] as RcDevice[],
  statusVal: { device_id: 'dev-local', device_name: 'Local Mac', enabled: true } as Record<string, unknown> | null,
}));

vi.mock('../../src/renderer/composables/useRemoteControl', () => ({
  useRemoteControl: () => ({
    status: { get value() { return rcData.statusVal; } },
    devices: { get value() { return rcData.devicesVal; } },
    devicesLoading: { value: false },
    devicesError: { value: null },
    open: async () => {},
    loadStatus: async () => {},
    refreshDevices: async () => {},
    renameDevice: async () => {},
    deactivateDevice: async () => {},
    deleteDevice: async () => {},
  }),
}));

import MobileAppShell from '../../src/renderer/components/mobile/MobileAppShell.vue';
import MobileSessionListView from '../../src/renderer/components/mobile/MobileSessionListView.vue';
import MobileDevicesView from '../../src/renderer/components/mobile/MobileDevicesView.vue';
import type { RemoteControlController } from '../../src/renderer/composables/useRemoteControl';

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';

let app: App | null = null;
let host: HTMLDivElement;

function makeGroup(id: string, name: string, sessions: Session[]): WorkspaceGroup {
  return {
    workspace: { id, name, root: `/work/${id}`, shortPath: `~/${id}`, sessionCount: sessions.length, additionalDirs: [] },
    sessions,
    hasMore: false,
    loadingMore: false,
    initialCount: 10,
    pinnedCount: 0,
  } as WorkspaceGroup;
}

function makeSession(id: string, title: string, updatedAt: string): Session {
  return {
    id,
    title,
    time: '1h',
    busy: false,
    pendingInteraction: 'none',
    updatedAt,
  } as Session;
}

const baseStatus: ConversationStatus = {
  model: 'kimi-k2',
  modelId: 'kimi-k2',
  ctxUsed: 10,
  ctxMax: 128_000,
  permission: 'manual',
  branch: 'main',
  cwd: '/work',
  isGitRepo: true,
};

let wideMqlListeners: Set<(e: { matches: boolean }) => void>;

function setupViewportForShell(initialWide: boolean) {
  vi.stubGlobal('navigator', { userAgent: IPHONE_UA, maxTouchPoints: 5 });
  wideMqlListeners = new Set();
  const mql = {
    matches: initialWide,
    addEventListener: (_t: string, fn: (e: { matches: boolean }) => void) => wideMqlListeners.add(fn),
    removeEventListener: (_t: string, fn: (e: { matches: boolean }) => void) => wideMqlListeners.delete(fn),
    addListener: (fn: (e: { matches: boolean }) => void) => wideMqlListeners.add(fn),
    removeListener: (fn: (e: { matches: boolean }) => void) => wideMqlListeners.delete(fn),
  };
  vi.stubGlobal('matchMedia', () => mql);
  return {
    setWide(matches: boolean) {
      mql.matches = matches;
      for (const fn of wideMqlListeners) fn({ matches });
    },
  };
}

function visible(el: Element | null): boolean {
  return !!el && !(el as HTMLElement).style.display?.includes('none');
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  rcData.devicesVal = [];
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  document.body.classList.remove('m-duo-wide');
  window.history.replaceState(null, '', '/');
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

describe('MobileAppShell list/detail and wide/narrow transitions', () => {
  it('shows bottom tabs on root pages, switches to chat detail on session pick, and keeps ConversationPane state signalled through fold/unfold', async () => {
    const env = setupViewportForShell(false);
    const s1 = makeSession('s1', 'Session One', '2026-12-16T10:00:00.000Z');
    const groups = [makeGroup('w1', 'Project A', [s1])];

    app = createApp({
      render: () =>
        h(MobileAppShell, {
          groups,
          flatSessions: [s1],
          pinnedSessions: [],
          activeWorkspaceId: 'w1',
          activeId: '',
          status: baseStatus,
          sessionTitle: '',
          addWorkspaces: async () => true,
          browseFs: async () => ({ path: '/work', parent: '/', entries: [] }),
          searchFs: async () => [],
          getFsHome: async () => ({ home: '/work', recentRoots: [] }),
        }),
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, () => defineComponent({ setup: () => () => h('svg') }));
    app.mount(host);
    await nextTick();

    expect(visible(host.querySelector('.ms-bottom-tabs'))).toBe(true);
    expect(visible(host.querySelector('.ms-sidebar'))).toBe(true);

    host.querySelector<HTMLButtonElement>('.ms-sidebar .s-row-btn')!.click();
    await nextTick();

    expect(visible(host.querySelector('.ms-bottom-tabs'))).toBe(false);
    expect(visible(host.querySelector('.ms-chat-head'))).toBe(true);
    expect(host.querySelector('.ms-chat-head .mch-back')).not.toBeNull();

    host.querySelector<HTMLButtonElement>('.ms-chat-head .mch-back')!.click();
    await nextTick();
    expect(visible(host.querySelector('.ms-bottom-tabs'))).toBe(true);

    env.setWide(true);
    await nextTick();
    expect(document.body.classList.contains('m-duo-wide')).toBe(true);
    expect(host.querySelector('.ms-chrome')?.classList.contains('ms-chrome--wide')).toBe(true);
    expect(visible(host.querySelector('.ms-rail'))).toBe(true);
    expect(host.querySelector('.ms-chat-head .mch-back')).toBeNull();

    env.setWide(false);
    await nextTick();
    expect(document.body.classList.contains('m-duo-wide')).toBe(false);
    expect(host.querySelector('.ms-chrome')?.classList.contains('ms-chrome--wide')).toBe(false);
  });

  it('shows the permission switch in the chat header and emits setPermission when a mode is picked', async () => {
    setupViewportForShell(false);
    window.history.replaceState(null, '', '/sessions/s-perm?rc=1');
    const onSetPermission = vi.fn();
    app = createApp({
      render: () =>
        h(MobileAppShell, {
          groups: [],
          flatSessions: [],
          pinnedSessions: [],
          activeWorkspaceId: null,
          activeId: 's-perm',
          status: { ...baseStatus, permission: 'auto' },
          sessionTitle: '会话',
          addWorkspaces: async () => true,
          browseFs: async () => ({ path: '/work', parent: '/', entries: [] }),
          searchFs: async () => [],
          getFsHome: async () => ({ home: '/work', recentRoots: [] }),
          onSetPermission,
        }),
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, () => defineComponent({ setup: () => () => h('svg') }));
    app.mount(host);
    await nextTick();

    const permBtn = host.querySelector<HTMLButtonElement>('.ms-chat-head .mch-perm-btn');
    expect(permBtn).not.toBeNull();
    expect(permBtn!.classList.contains('perm-auto')).toBe(true);

    permBtn!.click();
    await nextTick();

    const rows = [...document.querySelectorAll<HTMLButtonElement>('.fake-sheet .mch-perm-row')];
    expect(rows.length).toBe(3);
    rows[0]!.click();
    expect(onSetPermission).toHaveBeenCalledWith('manual');
  });
});

describe('MobileDevicesView device management tab', () => {
  it('lists the connected device and other devices without the removed remote-control toggle cards and emits openDevice', () => {
    rcData.devicesVal = [
      { device_id: 'dev-local', alias: 'My MacBook', status: 'online', platform: 'darwin', client_version: '1.0.0', local_base_url: '', created_at: '', updated_at: '', last_remote_access_at: '' },
      { device_id: 'dev-other', alias: 'Linux Box', status: 'offline', platform: 'linux', client_version: '1.1.0', local_base_url: '', created_at: '', updated_at: '', last_remote_access_at: '' },
    ];
    const controller = {
      status: { get value() { return rcData.statusVal; } },
      devices: { get value() { return rcData.devicesVal; } },
      devicesLoading: ref(false),
      devicesError: ref(null),
      open: async () => {},
      loadStatus: async () => {},
      refreshDevices: async () => {},
      renameDevice: async () => {},
      deactivateDevice: async () => {},
      deleteDevice: async () => {},
    } as unknown as RemoteControlController;

    const onOpenDevice = vi.fn();
    app = createApp({
      render: () => h(MobileDevicesView, { controller, onOpenDevice }),
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, () => defineComponent({ setup: () => () => h('svg') }));
    app.mount(host);

    expect(host.textContent).toContain('My MacBook');
    expect(host.textContent).toContain('Linux Box');
    expect(host.textContent).not.toContain('允许远程控制此电脑');
    expect(host.textContent).not.toContain('重启后保持开启');
    expect(host.querySelector('[role="switch"]')).toBeNull();

    host.querySelectorAll<HTMLButtonElement>('.mdv-row')[1]!.click();
    expect(onOpenDevice).toHaveBeenCalledExactlyOnceWith('dev-other');
  });
});

describe('Mobile session navigation and fixed project pagination', () => {
  function mountShell(
    activeIdRef: { value: string },
    extraGroups: WorkspaceGroup[] = [],
    mainViewRef: { value: MainView } = { value: 'chat' },
  ): void {
    app = createApp({
      render: () =>
        h(MobileAppShell, {
          groups: extraGroups,
          flatSessions: [],
          pinnedSessions: [],
          activeWorkspaceId: 'w1',
          activeId: activeIdRef.value,
          mainView: mainViewRef.value,
          status: baseStatus,
          sessionTitle: '',
          addWorkspaces: async () => true,
          browseFs: async () => ({ path: '/work', parent: '/', entries: [] }),
          searchFs: async () => [],
          getFsHome: async () => ({ home: '/work', recentRoots: [] }),
        }),
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, () => defineComponent({ setup: () => () => h('svg') }));
    app.mount(host);
  }

  it('strips local /devices/<id> prefix from the address bar on mount outside RC mode', async () => {
    setupViewportForShell(false);
    window.history.replaceState(null, '', '/devices/dev-remote-1/?mTab=devices');
    const activeIdRef = ref('');
    mountShell(activeIdRef);
    await nextTick();
    expect(window.location.pathname).toBe('/');
    expect(window.location.search).toContain('mTab=devices');
  });

  it('updates the URL to the created session path after the first message in a draft chat', async () => {
    setupViewportForShell(false);
    window.history.replaceState(null, '', '/?rc=1');
    const activeIdRef = ref('');
    mountShell(activeIdRef);
    await nextTick();

    host.querySelector<HTMLButtonElement>('.ms-new-chat-btn')!.click();
    await nextTick();
    expect(window.location.search).toContain('mView=chat');

    activeIdRef.value = 'sess-new-1';
    await nextTick();
    await nextTick();

    expect(window.location.pathname).toBe('/sessions/sess-new-1');
    expect(window.location.search).not.toContain('mView=chat');
  });

  it('keeps the wide-layout URL on the newly picked session', async () => {
    setupViewportForShell(true);
    window.history.replaceState(null, '', '/sessions/s-old?rc=1');
    const sOld = makeSession('s-old', 'Old Session', '2026-12-16T10:00:00.000Z');
    const sNew = makeSession('s-wide-2', 'New Session', '2026-12-16T11:00:00.000Z');
    const group = makeGroup('w1', 'Project A', [sOld, sNew]);
    const activeIdRef = ref('s-old');
    mountShell(activeIdRef, [group]);
    await nextTick();

    window.history.pushState(null, '', '/sessions/s-wide-2?rc=1');
    activeIdRef.value = 's-wide-2';
    await nextTick();
    await nextTick();

    expect(window.location.pathname).toBe('/sessions/s-wide-2');
  });

  it('lets users load more sessions from the project page when the group has more', () => {
    setupViewportForShell(false);
    const rows = [1, 2, 3].map((n) => makeSession(`w1-s${n}`, `Project Chat ${n}`, `2026-12-16T0${n}:00:00.000Z`));
    const group = { ...makeGroup('w1', 'Project A', rows), hasMore: true, loadingMore: false };
    const onLoadMore = vi.fn();
    app = createApp({
      render: () =>
        h(MobileSessionListView, {
          fixedWorkspaceId: 'w1',
          groups: [group],
          flatSessions: [],
          pinnedSessions: [],
          onLoadMore,
        }),
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, () => defineComponent({ setup: () => () => h('svg') }));
    app.mount(host);

    const moreBtn = host.querySelector<HTMLButtonElement>('.mshow-more');
    expect(moreBtn).not.toBeNull();
    moreBtn!.click();
    expect(onLoadMore).toHaveBeenCalledWith('w1');
  });

  it('does not show a load-more button on the project page when nothing more is stored', () => {
    setupViewportForShell(false);
    const group = makeGroup('w1', 'Project A', [makeSession('w1-s1', 'Project Chat 1', '2026-12-16T01:00:00.000Z')]);
    app = createApp({
      render: () =>
        h(MobileSessionListView, {
          fixedWorkspaceId: 'w1',
          groups: [group],
          flatSessions: [],
          pinnedSessions: [],
        }),
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, () => defineComponent({ setup: () => () => h('svg') }));
    app.mount(host);

    expect(host.querySelector('.mshow-more')).toBeNull();
  });

  it('exits the wide project filter when switching root tabs on the rail', async () => {
    setupViewportForShell(true);
    window.history.replaceState(null, '', '/?rc=1');
    const group = makeGroup('w1', 'Project A', [makeSession('w1-s1', 'Project Chat 1', '2026-12-16T01:00:00.000Z')]);
    mountShell(ref(''), [group]);
    await nextTick();

    host.querySelector<HTMLButtonElement>('.ms-rail .mtb-btn[data-tab="projects"]')!.click();
    await nextTick();
    host.querySelector<HTMLButtonElement>('.ms-sidebar .mpv-open')!.click();
    await nextTick();
    expect(host.querySelector('.ms-filter-head')).not.toBeNull();

    host.querySelector<HTMLButtonElement>('.ms-rail .mtb-btn[data-tab="sessions"]')!.click();
    await nextTick();

    expect(host.querySelector('.ms-filter-head')).toBeNull();
  });

  it('opens the chat detail when external navigation selects another session from the list', async () => {
    setupViewportForShell(false);
    window.history.replaceState(null, '', '/?rc=1');
    const activeIdRef = ref('sess-1');
    mountShell(activeIdRef);
    await nextTick();
    expect(host.querySelector<HTMLElement>('.ms-chat-head')!.style.display).toBe('none');

    activeIdRef.value = 'sess-from-notice';
    await nextTick();
    await nextTick();

    expect(host.querySelector<HTMLElement>('.ms-chat-head')!.style.display).not.toBe('none');
    expect(window.location.pathname).toBe('/sessions/sess-from-notice');
  });

  it('opens a draft composer when external navigation creates a draft from the list', async () => {
    setupViewportForShell(false);
    window.history.replaceState(null, '', '/?rc=1');
    const activeIdRef = ref('sess-1');
    mountShell(activeIdRef);
    await nextTick();

    activeIdRef.value = '';
    await nextTick();
    await nextTick();

    expect(host.querySelector<HTMLElement>('.ms-chat-head')!.style.display).not.toBe('none');
    expect(window.location.search).toContain('mView=chat');
  });

  it('stays on the session list after manually going back while mainView stays chat', async () => {
    setupViewportForShell(false);
    window.history.replaceState(null, '', '/sessions/sess-1?rc=1');
    const activeIdRef = ref('sess-1');
    mountShell(activeIdRef);
    await nextTick();

    host.querySelector<HTMLButtonElement>('.ms-chat-head .mch-back')!.click();
    await nextTick();
    await nextTick();

    expect(host.querySelector<HTMLElement>('.ms-chat-head')!.style.display).toBe('none');
  });
});

describe('Mobile chat header more menu actions', () => {
  function mountDetail(activeIdRef: { value: string }, onFork: () => void, onOpenSideChat: () => void): void {
    app = createApp({
      render: () =>
        h(MobileAppShell, {
          groups: [],
          flatSessions: [],
          pinnedSessions: [],
          activeWorkspaceId: 'w1',
          activeId: activeIdRef.value,
          mainView: 'chat',
          status: baseStatus,
          sessionTitle: 'Session One',
          addWorkspaces: async () => true,
          browseFs: async () => ({ path: '/work', parent: '/', entries: [] }),
          searchFs: async () => [],
          getFsHome: async () => ({ home: '/work', recentRoots: [] }),
          onFork,
          onOpenSideChat,
        }),
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, () => defineComponent({ setup: () => () => h('svg') }));
    app.mount(host);
  }

  function findMenuRow(label: string): HTMLButtonElement {
    const rows = [...document.querySelectorAll<HTMLButtonElement>('.fake-sheet .mch-menu-list .m-sheet-row')];
    const row = rows.find((el) => el.textContent?.trim() === label);
    if (!row) throw new Error(`menu row not found: ${label}; got ${rows.map((el) => el.textContent?.trim()).join(', ')}`);
    return row;
  }

  it('lists Fork session and Side Chat in the detail more menu and emits the matching actions', async () => {
    setupViewportForShell(false);
    window.history.replaceState(null, '', '/sessions/s1?rc=1');
    const onFork = vi.fn();
    const onOpenSideChat = vi.fn();
    mountDetail(ref('s1'), onFork, onOpenSideChat);
    await nextTick();

    host.querySelector<HTMLButtonElement>('.ms-chat-head .mch-more-btn')!.click();
    await nextTick();
    findMenuRow('分叉会话').click();
    await nextTick();
    expect(onFork).toHaveBeenCalledTimes(1);
    expect(onOpenSideChat).not.toHaveBeenCalled();
    expect(document.querySelector('.fake-sheet .mch-menu-list')).toBeNull();

    host.querySelector<HTMLButtonElement>('.ms-chat-head .mch-more-btn')!.click();
    await nextTick();
    findMenuRow('侧边聊天').click();
    await nextTick();
    expect(onOpenSideChat).toHaveBeenCalledTimes(1);
    expect(onFork).toHaveBeenCalledTimes(1);
  });

  it('updates the detail URL to the newly active session after a fork switches sessions', async () => {
    setupViewportForShell(false);
    window.history.replaceState(null, '', '/sessions/s-old?rc=1');
    const activeIdRef = ref('s-old');
    mountDetail(activeIdRef, vi.fn(), vi.fn());
    await nextTick();

    activeIdRef.value = 's-forked';
    await nextTick();
    await nextTick();

    expect(window.location.pathname).toBe('/sessions/s-forked');
  });
});

describe('Mobile shell browser back to root list', () => {
  it('stays on the session list on popstate even when route sync clears activeId, without opening a draft', async () => {
    setupViewportForShell(false);
    window.history.replaceState(null, '', '/sessions/sess-1?rc=1');
    const activeIdRef = ref('sess-1');
    app = createApp({
      render: () =>
        h(MobileAppShell, {
          groups: [],
          flatSessions: [],
          pinnedSessions: [],
          activeWorkspaceId: 'w1',
          activeId: activeIdRef.value,
          mainView: 'chat',
          status: baseStatus,
          sessionTitle: 'Session One',
          addWorkspaces: async () => true,
          browseFs: async () => ({ path: '/work', parent: '/', entries: [] }),
          searchFs: async () => [],
          getFsHome: async () => ({ home: '/work', recentRoots: [] }),
        }),
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, () => defineComponent({ setup: () => () => h('svg') }));
    app.mount(host);
    await nextTick();

    window.history.replaceState(null, '', '/?rc=1');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await nextTick();
    expect(host.querySelector<HTMLElement>('.ms-chat-head')!.style.display).toBe('none');

    activeIdRef.value = '';
    await nextTick();
    await nextTick();

    expect(host.querySelector<HTMLElement>('.ms-chat-head')!.style.display).toBe('none');
    expect(window.location.search).not.toContain('mView=chat');
  });
});

describe('Mobile session list pinned section and pin menus', () => {
  function mountList(props: Record<string, unknown>): void {
    app = createApp({
      render: () =>
        h(MobileSessionListView, {
          groups: [],
          flatSessions: [],
          pinnedSessions: [],
          ...props,
        }),
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, () => defineComponent({ setup: () => () => h('svg') }));
    app.mount(host);
  }

  function mountShellWithPins(props: Record<string, unknown>): void {
    setupViewportForShell(false);
    window.history.replaceState(null, '', '/?rc=1');
    app = createApp({
      render: () =>
        h(MobileAppShell, {
          groups: [],
          flatSessions: [],
          pinnedSessions: [],
          activeWorkspaceId: 'w1',
          activeId: '',
          mainView: 'chat',
          status: baseStatus,
          sessionTitle: '',
          addWorkspaces: async () => true,
          browseFs: async () => ({ path: '/work', parent: '/', entries: [] }),
          searchFs: async () => [],
          getFsHome: async () => ({ home: '/work', recentRoots: [] }),
          ...props,
        }),
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, () => defineComponent({ setup: () => () => h('svg') }));
    app.mount(host);
  }

  function sheetMenuRows(selector = '.msl-sheet-menu .m-sheet-row'): HTMLButtonElement[] {
    return Array.from(document.querySelectorAll<HTMLButtonElement>(selector));
  }

  function titlesIn(root: ParentNode | null): string[] {
    return Array.from(root?.querySelectorAll('.s-title') ?? []).map((el) => el.textContent?.trim() ?? '');
  }

  it('shows pinned sessions in a pinned section in flat mode without repeating them below', () => {
    const sPin = { ...makeSession('p1', 'Pinned Old Chat', '2026-12-14T08:00:00.000Z'), workspaceId: 'w1', workspaceName: 'Project A' };
    const sNormal = { ...makeSession('n1', 'Newer Normal Chat', '2026-12-16T12:00:00.000Z'), workspaceId: 'w1', workspaceName: 'Project A' };
    const pinnedEntries: PinnedEntry[] = [{ key: 'pin:p1', kind: 'session', session: sPin }];

    mountList({
      groups: [makeGroup('w1', 'Project A', [sPin, sNormal])],
      flatSessions: [sNormal],
      pinnedSessions: [sPin],
      pinnedIds: ['p1'],
      pinnedEntries,
    });

    const pinned = host.querySelector('.msl-pinned');
    expect(pinned).not.toBeNull();
    expect(titlesIn(pinned?.querySelector('.msl-pinned-body') ?? null)).toEqual(['Pinned Old Chat']);
    const normalList = host.querySelector('.msl-scroll > .slist');
    expect(normalList).not.toBeNull();
    expect(titlesIn(normalList)).toEqual(['Newer Normal Chat']);
  });

  it('shows pinned workspaces and pinned sessions in grouped mode and excludes them from normal groups', async () => {
    const sInPinWs = { ...makeSession('ws-c1', 'Inside Pinned Project', '2026-12-15T09:00:00.000Z'), workspaceId: 'w-pin', workspaceName: 'Pinned Project' };
    const sPin = { ...makeSession('ps1', 'Pinned Standalone', '2026-12-16T11:00:00.000Z'), workspaceId: 'w-normal', workspaceName: 'Normal Project' };
    const sNormal = { ...makeSession('ns1', 'Normal Standalone', '2026-12-16T10:00:00.000Z'), workspaceId: 'w-normal', workspaceName: 'Normal Project' };
    const pinWsGroup = makeGroup('w-pin', 'Pinned Project', [sInPinWs]);
    const normalGroup = makeGroup('w-normal', 'Normal Project', [sPin, sNormal]);
    const pinnedEntries: PinnedEntry[] = [
      { key: 'ws:w-pin', kind: 'workspace', group: pinWsGroup },
      { key: 'pin:ps1', kind: 'session', session: sPin },
    ];

    mountList({
      groups: [makeGroup('w-pin', 'Pinned Project', [sInPinWs]), normalGroup],
      flatSessions: [sNormal],
      pinnedSessions: [sPin],
      pinnedIds: ['ps1'],
      pinnedEntries,
    });

    const segItems = host.querySelectorAll<HTMLButtonElement>('.msl-seg .ui-seg__item');
    expect(segItems.length).toBeGreaterThanOrEqual(2);
    segItems[1]!.click();
    await nextTick();

    const pinned = host.querySelector('.msl-pinned');
    expect(pinned).not.toBeNull();
    expect(pinned!.querySelector('.msl-pinned-grp .grp-name')?.textContent?.trim()).toBe('Pinned Project');
    expect(titlesIn(pinned!.querySelector('.msl-pinned-grp') ?? null)).toEqual(['Inside Pinned Project']);
    expect(titlesIn(pinned!.querySelector('.msl-pinned-row') ?? null)).toEqual(['Pinned Standalone']);

    const normalGroups = host.querySelectorAll('.msl-scroll > .grp');
    expect(normalGroups).toHaveLength(1);
    expect(normalGroups[0]!.querySelector('.grp-name')?.textContent?.trim()).toBe('Normal Project');
    expect(titlesIn(normalGroups[0]!)).toEqual(['Normal Standalone']);
  });

  it('offers pin in a session row menu and emits togglePin for unpinned sessions', async () => {
    const s1 = makeSession('s1', 'Session One', '2026-12-16T10:00:00.000Z');
    const onTogglePin = vi.fn();
    mountList({ groups: [makeGroup('w1', 'Project A', [s1])], flatSessions: [s1], onTogglePin });

    host.querySelector<HTMLButtonElement>('.s-more')!.click();
    await nextTick();

    const rows = sheetMenuRows();
    expect(rows[0]?.textContent?.trim()).toBe('置顶');
    rows[0]!.click();
    await nextTick();

    expect(onTogglePin).toHaveBeenCalledTimes(1);
    expect(onTogglePin).toHaveBeenCalledWith('s1');
    expect(document.querySelector('.msl-sheet-menu')).toBeNull();
  });

  it('offers unpin in a session row menu for pinned sessions', async () => {
    const s1 = makeSession('s1', 'Session One', '2026-12-16T10:00:00.000Z');
    const onTogglePin = vi.fn();
    mountList({
      groups: [makeGroup('w1', 'Project A', [s1])],
      flatSessions: [],
      pinnedSessions: [s1],
      pinnedIds: ['s1'],
      pinnedEntries: [{ key: 'pin:s1', kind: 'session', session: s1 }],
      onTogglePin,
    });
    expect(host.querySelectorAll('.msl-pinned .s-more')).toHaveLength(1);

    host.querySelector<HTMLButtonElement>('.s-more')!.click();
    await nextTick();

    const rows = sheetMenuRows();
    expect(rows[0]?.textContent?.trim()).toBe('取消置顶');
    rows[0]!.click();
    await nextTick();

    expect(onTogglePin).toHaveBeenCalledTimes(1);
    expect(onTogglePin).toHaveBeenCalledWith('s1');
  });

  it('hides cross-project pinned section on fixed project pages but keeps row pin menu item', async () => {
    const s1 = makeSession('s1', 'Session One', '2026-12-16T10:00:00.000Z');
    const sPin = makeSession('p9', 'Pinned Elsewhere', '2026-12-15T10:00:00.000Z');
    mountList({
      fixedWorkspaceId: 'w1',
      groups: [makeGroup('w1', 'Project A', [s1])],
      pinnedSessions: [sPin],
      pinnedIds: ['p9'],
      pinnedEntries: [{ key: 'pin:p9', kind: 'session', session: sPin }],
    });

    expect(host.querySelector('.msl-pinned')).toBeNull();

    host.querySelector<HTMLButtonElement>('.s-more')!.click();
    await nextTick();
    expect(sheetMenuRows()[0]?.textContent?.trim()).toBe('置顶');
  });

  it('wires row pin through MobileAppShell and toggles workspace pin from the project menu', async () => {
    const s1 = makeSession('s1', 'Session One', '2026-12-16T10:00:00.000Z');
    const onTogglePin = vi.fn();
    const onTogglePinWorkspace = vi.fn();
    mountShellWithPins({
      groups: [makeGroup('w1', 'Project A', [s1])],
      flatSessions: [s1],
      onTogglePin,
      onTogglePinWorkspace,
    });
    await nextTick();

    host.querySelector<HTMLButtonElement>('.ms-sidebar .s-more')!.click();
    await nextTick();
    sheetMenuRows()[0]!.click();
    await nextTick();
    expect(onTogglePin).toHaveBeenCalledWith('s1');

    const segItems = host.querySelectorAll<HTMLButtonElement>('.ms-sidebar .msl-seg .ui-seg__item');
    segItems[1]!.click();
    await nextTick();
    host.querySelector<HTMLButtonElement>('.ms-sidebar .grp-more')!.click();
    await nextTick();

    const wsRows = sheetMenuRows('.ms-ws-menu .m-sheet-row');
    expect(wsRows.some((row) => row.textContent?.trim() === '置顶')).toBe(true);
    wsRows.find((row) => row.textContent?.trim() === '置顶')!.click();
    await nextTick();

    expect(onTogglePinWorkspace).toHaveBeenCalledTimes(1);
    expect(onTogglePinWorkspace).toHaveBeenCalledWith('w1');
  });

  it('offers unpin workspace in MobileAppShell project menu for pinned workspaces', async () => {
    const s1 = makeSession('s1', 'Session One', '2026-12-16T10:00:00.000Z');
    const group = makeGroup('w1', 'Project A', [s1]);
    const onTogglePinWorkspace = vi.fn();
    mountShellWithPins({
      groups: [group],
      flatSessions: [],
      pinnedSessions: [],
      pinnedIds: [],
      pinnedEntries: [{ key: 'ws:w1', kind: 'workspace', group }],
      onTogglePinWorkspace,
    });
    await nextTick();

    const segItems = host.querySelectorAll<HTMLButtonElement>('.ms-sidebar .msl-seg .ui-seg__item');
    segItems[1]!.click();
    await nextTick();

    const pinnedMenuBtn = host.querySelector<HTMLButtonElement>('.msl-pinned .grp-more');
    expect(pinnedMenuBtn).not.toBeNull();
    pinnedMenuBtn!.click();
    await nextTick();

    const unpinRow = sheetMenuRows('.ms-ws-menu .m-sheet-row').find((row) => row.textContent?.trim() === '取消置顶');
    expect(unpinRow).toBeTruthy();
    unpinRow!.click();
    await nextTick();

    expect(onTogglePinWorkspace).toHaveBeenCalledTimes(1);
    expect(onTogglePinWorkspace).toHaveBeenCalledWith('w1');
  });
});

describe('Mobile session list mark unread', () => {
  function mountList(props: Record<string, unknown>): void {
    app = createApp({
      render: () =>
        h(MobileSessionListView, {
          groups: [],
          flatSessions: [],
          pinnedSessions: [],
          ...props,
        }),
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, () => defineComponent({ setup: () => () => h('svg') }));
    app.mount(host);
  }

  it('shows an unread dot on unread rows and mark-unread in the row menu', async () => {
    const sUnread = { ...makeSession('u1', 'Unread Chat', '2026-12-16T12:00:00.000Z'), status: 'unread' as const, unread: true };
    const sRead = makeSession('r1', 'Read Chat', '2026-12-16T11:00:00.000Z');
    const onToggleUnread = vi.fn();
    mountList({
      groups: [makeGroup('w1', 'Project A', [sUnread, sRead])],
      flatSessions: [sUnread, sRead],
      onToggleUnread,
    });

    const items = host.querySelectorAll('.msl-scroll > .slist .s-item');
    expect(items).toHaveLength(2);
    expect(items[0]!.querySelector('.s-unread-dot')).not.toBeNull();
    expect(items[0]!.querySelector('.s-time')).toBeNull();
    expect(items[1]!.querySelector('.s-unread-dot')).toBeNull();
    expect(items[1]!.querySelector('.s-time')).not.toBeNull();

    items[1]!.querySelector<HTMLButtonElement>('.s-more')!.click();
    await nextTick();

    const rows = Array.from(document.querySelectorAll<HTMLButtonElement>('.msl-sheet-menu .m-sheet-row'));
    expect(rows[1]?.textContent?.trim()).toBe('标记为未读');
    rows[1]!.click();
    await nextTick();

    expect(onToggleUnread).toHaveBeenCalledTimes(1);
    expect(onToggleUnread).toHaveBeenCalledWith('r1');
    expect(document.querySelector('.msl-sheet-menu')).toBeNull();
  });

  it('shows mark-read in menu for an unread session rendered inside MobileSessionGroup', async () => {
    const s1 = { ...makeSession('s1', 'Group Chat', '2026-12-16T10:00:00.000Z'), status: 'unread' as const, unread: true };
    const group = makeGroup('w1', 'Project A', [s1]);
    const onToggleUnread = vi.fn();
    mountList({
      groups: [group],
      flatSessions: [s1],
      onToggleUnread,
    });

    host.querySelectorAll<HTMLButtonElement>('.msl-seg .ui-seg__item')[1]!.click();
    await nextTick();

    const groupRow = host.querySelector('.grp-body .s-item');
    expect(groupRow).not.toBeNull();
    expect(groupRow!.querySelector('.s-unread-dot')).not.toBeNull();

    groupRow!.querySelector<HTMLButtonElement>('.s-more')!.click();
    await nextTick();

    const markRead = Array.from(document.querySelectorAll<HTMLButtonElement>('.msl-sheet-menu .m-sheet-row')).find(
      (btn) => btn.textContent?.trim() === '标记为已读',
    );
    expect(markRead).toBeTruthy();
    markRead!.click();
    await nextTick();
    expect(onToggleUnread).toHaveBeenCalledWith('s1');
  });

  it('reflects live unread changes in the open row action sheet', async () => {
    const rows = reactive<Session[]>([
      { ...makeSession('s1', 'Live Chat', '2026-12-16T10:00:00.000Z'), status: 'unread', unread: true },
    ]);
    mountList({ flatSessions: rows });
    const unreadAction = () =>
      Array.from(document.querySelectorAll<HTMLButtonElement>('.msl-sheet-menu .m-sheet-row'))[1]?.textContent?.trim();

    host.querySelector<HTMLButtonElement>('.msl-scroll .s-more')!.click();
    await nextTick();
    expect(unreadAction()).toBe('标记为已读');

    rows[0]!.unread = false;
    rows[0]!.status = 'idle';
    await nextTick();
    expect(unreadAction()).toBe('标记为未读');

    rows[0]!.unread = true;
    await nextTick();
    expect(unreadAction()).toBe('标记为已读');
  });

  it('keeps busy spinner and approval badge priority above the unread dot', () => {
    const sBusy = { ...makeSession('b1', 'Busy Chat', '2026-12-16T12:00:00.000Z'), status: 'running' as const, busy: true, unread: true };
    const sApproval = { ...makeSession('a1', 'Approval Chat', '2026-12-16T11:00:00.000Z'), status: 'awaiting-approval' as const, approvals: 1, pendingInteraction: 'approval', unread: true };
    mountList({
      groups: [],
      flatSessions: [sBusy, sApproval],
    });

    const items = host.querySelectorAll('.msl-scroll > .slist .s-item');
    expect(items[0]!.querySelector('.tag-run')).not.toBeNull();
    expect(items[0]!.querySelector('.s-unread-dot')).toBeNull();
    expect(items[1]!.querySelector('.tag-warn')).not.toBeNull();
    expect(items[1]!.querySelector('.s-unread-dot')).toBeNull();
  });

  it('wires unread state and toggleUnread between MobileAppShell and the list', async () => {
    setupViewportForShell(false);
    window.history.replaceState(null, '', '/?rc=1');
    const s1 = { ...makeSession('s1', 'Session One', '2026-12-16T10:00:00.000Z'), status: 'unread' as const, unread: true };
    const onToggleUnread = vi.fn();
    app = createApp({
      render: () =>
        h(MobileAppShell, {
          groups: [makeGroup('w1', 'Project A', [s1])],
          flatSessions: [s1],
          pinnedSessions: [],
          onToggleUnread,
          activeWorkspaceId: 'w1',
          activeId: '',
          mainView: 'chat',
          status: baseStatus,
          sessionTitle: '',
          addWorkspaces: async () => true,
          browseFs: async () => ({ path: '/work', parent: '/', entries: [] }),
          searchFs: async () => [],
          getFsHome: async () => ({ home: '/work', recentRoots: [] }),
        }),
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, () => defineComponent({ setup: () => () => h('svg') }));
    app.mount(host);
    await nextTick();

    expect(host.querySelector('.ms-sidebar .msl .s-unread-dot')).not.toBeNull();
    host.querySelector<HTMLButtonElement>('.ms-sidebar .msl .s-more')!.click();
    await nextTick();

    const markRead = Array.from(document.querySelectorAll<HTMLButtonElement>('.msl-sheet-menu .m-sheet-row')).find(
      (btn) => btn.textContent?.trim() === '标记为已读',
    );
    expect(markRead).toBeTruthy();
    markRead!.click();
    await nextTick();
    expect(onToggleUnread).toHaveBeenCalledWith('s1');
  });
});

describe('Mobile shell external draft creation from an open chat', () => {
  it('updates to the draft URL when an external new-session action runs inside an open mobile chat', async () => {
    setupViewportForShell(false);
    window.history.replaceState(null, '', '/sessions/sess-1?rc=1');
    const activeIdRef = ref('sess-1');
    const mainViewRef = ref<MainView>('chat');
    app = createApp({
      render: () =>
        h(MobileAppShell, {
          groups: [],
          flatSessions: [],
          pinnedSessions: [],
          activeWorkspaceId: 'w1',
          activeId: activeIdRef.value,
          mainView: mainViewRef.value,
          status: baseStatus,
          sessionTitle: 'Session One',
          addWorkspaces: async () => true,
          browseFs: async () => ({ path: '/work', parent: '/', entries: [] }),
          searchFs: async () => [],
          getFsHome: async () => ({ home: '/work', recentRoots: [] }),
        }),
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, () => defineComponent({ setup: () => () => h('svg') }));
    app.mount(host);
    await nextTick();
    await nextTick();
    expect(window.location.pathname).toBe('/sessions/sess-1');

    window.history.pushState(null, '', '/?rc=1');
    activeIdRef.value = '';
    await nextTick();
    await nextTick();

    expect(window.location.pathname).toBe('/');
    expect(parseMobileLocation({ pathname: window.location.pathname, search: window.location.search }).narrow).toEqual({ kind: 'chat' });
  });
});


describe('Mobile Tower tab', () => {
  function makeProject(overrides: Partial<AppProjectSummary> = {}): AppProjectSummary {
    return {
      id: 'proj-1',
      name: '移动端 Tower 改版',
      description: '给 Tower 项目做移动端适配',
      workspacePath: '/work/demo-app',
      coordinatorSessionId: 'sess-tower-1',
      coordinatorModels: [],
      defaultThreadModels: [],
      threadCounts: { waitingOnYou: 1, working: 2, queued: 0, idle: 0, done: 0, failed: 0, stopped: 0, interrupted: 0 },
      lastActivityAt: '2026-12-16T10:00:00.000Z',
      recentFinishes: [],
      createdAt: '2026-12-15T10:00:00.000Z',
      updatedAt: '2026-12-16T10:00:00.000Z',
      ...overrides,
    } as AppProjectSummary;
  }

  function makeShell(projectId: { value: string | undefined }) {
    return {
      projectId,
      newProjectOpen: ref(false),
      deletingId: ref<string | null>(null),
      settings: ref(null),
      openProject: vi.fn(async (_id: string) => {}),
      openSettings: vi.fn(),
      renameProject: vi.fn(async () => {}),
      archiveProject: vi.fn(async () => {}),
      restoreProject: vi.fn(async () => {}),
      locateProject: vi.fn(async () => {}),
      showThreads: vi.fn(),
      showDetails: vi.fn(),
    };
  }

  function mountTowerShell(activeIdRef: { value: string }, shell: ReturnType<typeof makeShell>): void {
    app = createApp({
      render: () =>
        h(MobileAppShell, {
          groups: [],
          flatSessions: [],
          pinnedSessions: [],
          activeWorkspaceId: null,
          activeId: activeIdRef.value,
          mainView: 'chat' as MainView,
          status: baseStatus,
          sessionTitle: '移动端 Tower 改版',
          addWorkspaces: async () => true,
          browseFs: async () => ({ path: '/work', parent: '/', entries: [] }),
          searchFs: async () => [],
          getFsHome: async () => ({ home: '/work', recentRoots: [] }),
        }),
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, () => defineComponent({ setup: () => () => h('svg') }));
    app.provide(ProjectShellKey, shell as unknown as ProjectShell);
    app.mount(host);
  }

  beforeEach(() => {
    const store = projectsStore();
    store.projects = [
      makeProject(),
      makeProject({ id: 'proj-2', name: '设计令牌整理', coordinatorSessionId: 'sess-tower-2' }),
    ];
    store.listLoaded = true;
  });

  afterEach(() => {
    const store = projectsStore();
    store.projects = [];
    store.listLoaded = false;
  });

  it('shows the Tower tab, switches to the project list and syncs the URL', async () => {
    setupViewportForShell(false);
    const shell = makeShell(ref<string | undefined>(undefined));
    mountTowerShell(ref(''), shell);
    await nextTick();

    const towerTab = host.querySelector<HTMLButtonElement>('.ms-bottom-tabs .mtb-btn[data-tab="tower"]')!;
    expect(towerTab.textContent).toContain('Tower');

    towerTab.click();
    await nextTick();
    await nextTick();

    expect(towerTab.getAttribute('aria-current')).toBe('page');
    expect(host.querySelector('.ms-big-title')?.textContent).toBe('Tower');
    const cards = [...host.querySelectorAll<HTMLElement>('.ms-sidebar [data-project-card]')];
    expect(cards.map((card) => card.dataset.projectCard)).toEqual(['proj-1', 'proj-2']);
    expect(host.querySelector('.ms-sidebar')?.textContent).toContain('移动端 Tower 改版');
    expect(window.location.search).toContain('mTab=tower');
  });

  it('opens a project chat from its card and returns to the Tower tab on back', async () => {
    setupViewportForShell(false);
    const projectId = ref<string | undefined>(undefined);
    const activeId = ref('');
    const shell = makeShell(projectId);
    shell.openProject.mockImplementation(async (id: string) => {
      projectId.value = id;
      activeId.value = 'sess-tower-1';
    });
    mountTowerShell(activeId, shell);
    await nextTick();

    host.querySelector<HTMLButtonElement>('.ms-bottom-tabs .mtb-btn[data-tab="tower"]')!.click();
    await nextTick();
    host.querySelector<HTMLElement>('.ms-sidebar [data-project-card="proj-1"]')!.click();
    await nextTick();
    await nextTick();

    expect(shell.openProject).toHaveBeenCalledExactlyOnceWith('proj-1');
    expect(visible(host.querySelector('.ms-chat-head'))).toBe(true);
    expect(window.location.pathname).toBe('/sessions/sess-tower-1');

    host.querySelector<HTMLButtonElement>('.ms-chat-head .mch-back')!.click();
    await nextTick();
    await nextTick();

    expect(visible(host.querySelector('.ms-bottom-tabs'))).toBe(true);
    expect(host.querySelector('.ms-bottom-tabs .mtb-btn[data-tab="tower"]')?.getAttribute('aria-current')).toBe('page');
  });

  it('keeps the Tower tab selected when a project session becomes active externally', async () => {
    setupViewportForShell(false);
    window.history.replaceState(null, '', '/?mTab=tower');
    const projectId = ref<string | undefined>(undefined);
    const activeId = ref('');
    mountTowerShell(activeId, makeShell(projectId));
    await nextTick();

    projectId.value = 'proj-2';
    activeId.value = 'sess-tower-2';
    await nextTick();
    await nextTick();

    expect(visible(host.querySelector('.ms-chat-head'))).toBe(true);
    expect(host.querySelector('[data-project-card="proj-2"]')?.classList.contains('is-active')).toBe(true);
    host.querySelector<HTMLButtonElement>('.ms-chat-head .mch-back')!.click();
    await nextTick();
    await nextTick();

    expect(host.querySelector('.ms-bottom-tabs .mtb-btn[data-tab="tower"]')?.getAttribute('aria-current')).toBe('page');
  });

  it('routes the card action sheet and header new button to the project shell', async () => {
    setupViewportForShell(false);
    const shell = makeShell(ref<string | undefined>(undefined));
    mountTowerShell(ref(''), shell);
    await nextTick();

    host.querySelector<HTMLButtonElement>('.ms-bottom-tabs .mtb-btn[data-tab="tower"]')!.click();
    await nextTick();

    host.querySelector<HTMLButtonElement>('[data-project-card="proj-1"] .mtr-more')!.click();
    await nextTick();
    const sheet = document.querySelector<HTMLElement>('[data-testid="mobile-tower-menu"]')!;
    expect(sheet).not.toBeNull();
    sheet.querySelector<HTMLButtonElement>('[data-project-action="settings"]')!.click();
    expect(shell.openSettings).toHaveBeenCalledExactlyOnceWith('proj-1');

    host.querySelector<HTMLButtonElement>('[data-testid="mobile-new-tower-project"]')!.click();
    expect(shell.newProjectOpen.value).toBe(true);
  });

  it('renames a project inline from the card action sheet', async () => {
    setupViewportForShell(false);
    const shell = makeShell(ref<string | undefined>(undefined));
    mountTowerShell(ref(''), shell);
    await nextTick();

    host.querySelector<HTMLButtonElement>('.ms-bottom-tabs .mtb-btn[data-tab="tower"]')!.click();
    await nextTick();
    host.querySelector<HTMLButtonElement>('[data-project-card="proj-1"] .mtr-more')!.click();
    await nextTick();
    document.querySelector<HTMLButtonElement>('[data-testid="mobile-tower-menu"] [data-project-action="rename"]')!.click();
    await nextTick();
    await nextTick();

    const input = host.querySelector<HTMLInputElement>('[data-project-card="proj-1"] .mtr-rename')!;
    expect(input.value).toBe('移动端 Tower 改版');
    input.value = '移动端列表重做';
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await nextTick();

    expect(shell.renameProject).toHaveBeenCalledExactlyOnceWith('proj-1', '移动端列表重做');
  });
});
