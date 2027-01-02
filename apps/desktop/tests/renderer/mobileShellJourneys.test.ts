// @vitest-environment jsdom
import { h, reactive } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MobileAppShell from '../../src/renderer/components/mobile/MobileAppShell.vue';
import { initClientApi, resetClientApi } from '../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../src/renderer/client/testing/fakeKimiWebApi';
import type { KimiWebApi } from '../../src/renderer/core/api';
import type { RcDevice } from '../../src/renderer/core/lib';
import { AppToasts, ConfirmDialogHost } from '../../src/renderer/features';
import type { ConversationStatus, Session, WorkspaceGroup } from '../../src/renderer/types';
import { cleanup, containing, msg, press, queryAllByText, render, screen, settle, typeInto, within } from './features/helpers/dom';

const drawn = vi.hoisted(() => vi.fn<(link: string) => Promise<string>>());

vi.mock('qrcode', () => ({ default: { toDataURL: drawn } }));

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';
const status: ConversationStatus = {
  model: 'kimi',
  modelId: 'kimi',
  ctxUsed: 0,
  ctxMax: 1000,
  permission: 'manual',
  branch: '',
  cwd: '/code',
  isGitRepo: false,
};

function session(id: string, title: string, workspace: string, overrides: Partial<Session> = {}): Session {
  return { id, title, time: '1h', busy: false, workspaceId: `ws-${workspace}`, workspaceName: workspace, updatedAt: '2026-01-02T00:00:00.000Z', ...overrides } as Session;
}

function group(name: string, sessions: Session[], overrides: Partial<WorkspaceGroup> = {}): WorkspaceGroup {
  return {
    workspace: { id: `ws-${name}`, name, root: `/code/${name}`, shortPath: `~/${name}`, sessionCount: sessions.length, additionalDirs: [] },
    sessions,
    hasMore: false,
    loadingMore: false,
    initialCount: 5,
    ...overrides,
  } as WorkspaceGroup;
}

function device(id: string, alias: string, overrides: Partial<RcDevice> = {}): RcDevice {
  return {
    device_id: id,
    alias,
    status: 'online',
    platform: 'darwin',
    client_version: '1.2.3',
    local_base_url: '',
    created_at: '',
    updated_at: '2026-01-01T00:00:00.000Z',
    last_remote_access_at: '',
    ...overrides,
  };
}

const login = session('s-login', 'Fix login', 'web', { updatedAt: '2026-01-03T00:00:00.000Z' });
const cache = session('s-cache', 'Add cache', 'api', { lastPrompt: 'speed up the sign-in page' });
const guide = session('s-guide', 'Write guide', 'api', { updatedAt: '2026-01-01T00:00:00.000Z' });

const EVENTS = [
  'selectSession', 'newSession', 'createInWorkspace', 'renameSession', 'archiveSession', 'deleteSession', 'deleteWorkspace',
  'renameWorkspace', 'loadMore', 'loadMoreFlatSessions', 'openSettings', 'setPermission', 'togglePin', 'toggleUnread',
  'togglePinWorkspace', 'fork', 'openSideChat',
] as const;

interface Scene {
  wide?: boolean;
  path?: string;
  props?: Record<string, unknown>;
  api?: Partial<KimiWebApi>;
}

async function openShell(scene: Scene = {}) {
  vi.stubGlobal('navigator', { userAgent: IPHONE, maxTouchPoints: 5, clipboard: { writeText } });
  vi.stubGlobal('matchMedia', () => ({ matches: scene.wide === true, addEventListener: () => {}, removeEventListener: () => {} }));
  history.replaceState(null, '', scene.path ?? '/');
  initClientApi(createFakeKimiWebApi({
    getRemoteControlStatus: async () => ({ enabled: true, state: 'on', device_id: 'dev-mac', device_name: 'Office Mac', url: 'https://remote.test/mac' }),
    listRemoteControlDevices: async () => ({ devices: [device('dev-mac', 'Office Mac')] }),
    ...scene.api,
  }));
  const sent: unknown[][] = [];
  const props = reactive<Record<string, unknown>>({
    groups: [group('web', [login]), group('api', [cache, guide])],
    flatSessions: [guide, login, cache],
    pinnedSessions: [],
    activeWorkspaceId: null,
    activeId: '',
    mainView: 'chat',
    status,
    sessionTitle: '',
    addWorkspaces: async () => true,
    browseFs: async (path: string | undefined) => ({ path: path ?? '/code', parent: null, entries: [] }),
    searchFs: async () => [],
    getFsHome: async () => ({ home: '/code', recentRoots: [] }),
    mkdirFs: async () => ({}),
    ...scene.props,
  });
  const listeners = Object.fromEntries(
    EVENTS.map((name) => [`on${name[0]!.toUpperCase()}${name.slice(1)}`, (...args: unknown[]) => { sent.push([name, ...args]); }]),
  );
  render({ setup: () => () => [h(MobileAppShell, { ...props, ...listeners } as never), h(ConfirmDialogHost), h(AppToasts)] });
  await settle();
  return { sent, props };
}

const writeText = vi.fn(async () => {});

beforeEach(() => {
  writeText.mockClear();
  drawn.mockReset().mockImplementation(async (link) => `data:,${link}`);
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  localStorage.clear();
  resetClientApi();
  history.replaceState(null, '', '/');
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function eventually(check: () => void): Promise<void> {
  return vi.waitFor(check, { interval: 5, timeout: 4000 });
}

function hidden(el: Element): boolean {
  for (let node: Element | null = el; node !== null; node = node.parentElement) {
    if ((node as HTMLElement).style.display === 'none') return true;
  }
  return false;
}

function shown(names: string[]): string[] {
  const found: string[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode() !== null) {
    const text = walker.currentNode.textContent!.trim();
    if (names.includes(text) && !hidden(walker.currentNode.parentElement!)) found.push(text);
  }
  return found;
}

async function tap(name: string | RegExp): Promise<void> {
  const button = screen.getAllByRole('button', { name }).find((candidate) => !hidden(candidate))!;
  button.focus();
  button.click();
  await settle();
}

async function tapNear(text: string, label: string): Promise<void> {
  let node: HTMLElement | null = queryAllByText(document.body, text).find((el) => !hidden(el))!;
  while (node !== null && within(node).queryAllByLabel(label).length === 0) node = node.parentElement;
  within(node!).queryAllByLabel(label)[0]!.click();
  await settle();
}

function sheet(): HTMLElement {
  return screen.getByRole('dialog');
}

async function sheetGone(): Promise<void> {
  await eventually(() => expect(screen.queryByRole('dialog')).toBeNull());
}

async function inSheet(name: string): Promise<void> {
  within(sheet()).getByRole('button', { name }).click();
  await settle();
}

const titles = ['Fix login', 'Add cache', 'Write guide'];

describe('the list of chats on a phone', () => {
  it('searches names, last messages and project names', async () => {
    await openShell();
    expect(shown(titles)).toEqual(titles);
    const search = screen.getByLabel('Search chats') as HTMLInputElement;

    typeInto(search, ' SIGN-IN ');
    await settle();
    expect(shown(titles)).toEqual(['Add cache']);
    typeInto(search, 'api');
    await settle();
    expect(shown(titles)).toEqual(['Add cache', 'Write guide']);
    typeInto(search, 'nothing like it');
    await settle();
    expect(shown([...titles, 'No matching chats'])).toEqual(['No matching chats']);
    screen.getByRole('tab', { name: 'By project' }).click();
    await settle();
    expect(shown([...titles, 'No matching chats'])).toEqual(['No matching chats']);
  });

  it('groups chats by project, folds projects and remembers the grouping', async () => {
    await openShell();
    screen.getByRole('tab', { name: 'By project' }).click();
    await settle();
    expect(shown(titles)).toEqual(titles);
    const fold = async (name: string): Promise<void> => {
      queryAllByText(document.body, name).find((el) => !hidden(el))!.click();
      await settle();
    };
    await fold('api');
    expect(shown(titles)).toEqual(['Fix login']);
    typeInto(screen.getByLabel('Search chats') as HTMLInputElement, 'cache');
    await settle();
    expect(shown(titles)).toEqual(['Add cache']);
    typeInto(screen.getByLabel('Search chats') as HTMLInputElement, '');
    await settle();
    await fold('web');
    expect(shown(titles)).toEqual([]);
    await fold('api');
    expect(shown(titles)).toEqual(['Add cache', 'Write guide']);

    cleanup();
    const again = await openShell();
    expect(screen.getByRole('tab', { name: 'By project' }).getAttribute('aria-selected')).toBe('true');
    await tapNear('api', 'New session in this project');
    expect(again.sent).toEqual([['createInWorkspace', 'ws-api']]);
  });

  it('shows more chats of a project step by step and asks for older ones when needed', async () => {
    const chats = (name: string, count: number): Session[] =>
      Array.from({ length: count }, (_, index) => session(`s-${name}-${index}`, `${name} chat ${index}`, name));
    const [web, api] = [chats('web', 7), chats('api', 12)];
    const count = (name: string): number => shown([...web, ...api].map((item) => item.title)).filter((title) => title.startsWith(name)).length;
    const { sent } = await openShell({ props: { groups: [group('web', web, { hasMore: true }), group('api', api, { hasMore: true })] } });
    screen.getByRole('tab', { name: 'By project' }).click();
    await settle();
    expect([count('web'), count('api')]).toEqual([5, 5]);

    screen.getAllByRole('button', { name: 'Show more' })[1]!.click();
    await settle();
    expect([count('web'), count('api')]).toEqual([5, 10]);
    expect(sent).toEqual([]);
    screen.getAllByRole('button', { name: 'Show more' })[0]!.click();
    await settle();
    expect([count('web'), count('api')]).toEqual([7, 10]);
    expect(sent).toEqual([['loadMore', 'ws-web']]);
    screen.getAllByRole('button', { name: 'Show less' })[0]!.click();
    await settle();
    expect([count('web'), count('api')]).toEqual([5, 10]);
    expect(screen.getAllByRole('button', { name: 'Show less' })).toHaveLength(1);
  });

  it('loads more of the flat list once at a time', async () => {
    const { sent, props } = await openShell({ props: { flatHasMore: true } });
    await tap('Show more');
    expect(sent).toEqual([['loadMoreFlatSessions']]);
    props['flatLoadingMore'] = true;
    await settle();
    expect((screen.getByRole('button', { name: 'Loading…' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('acts on the chat whose menu was opened', async () => {
    const unreadCache = { ...cache, status: 'unread' as const, unread: true };
    const { sent } = await openShell({
      props: {
        groups: [group('web', [login]), group('api', [unreadCache, guide])],
        flatSessions: [guide, login, unreadCache],
      },
    });
    await tapNear('Add cache', 'Options');
    expect(sheet().getAttribute('aria-label')).toBe('Add cache');
    press(document.body, 'Escape');
    await sheetGone();
    expect(sent).toEqual([]);

    for (const action of ['Pin', 'Mark as read', 'Archive', 'Delete']) {
      await tapNear('Add cache', 'Options');
      await inSheet(action);
      await sheetGone();
    }
    expect(sent).toEqual([
      ['togglePin', 's-cache'],
      ['toggleUnread', 's-cache'],
      ['archiveSession', 's-cache'],
      ['deleteSession', 's-cache'],
    ]);
  });

  it('renames a chat from its menu', async () => {
    const { sent } = await openShell();
    await tapNear('Add cache', 'Options');
    await inSheet('Rename');
    const field = within(sheet()).getByRole('textbox') as HTMLInputElement;
    expect(field.value).toBe('Add cache');
    typeInto(field, '   ');
    await settle();
    expect((within(sheet()).getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    press(field, 'Enter');
    await settle();
    expect(sent).toEqual([]);

    await inSheet('Back');
    await inSheet('Rename');
    expect((within(sheet()).getByRole('textbox') as HTMLInputElement).value).toBe('Add cache');
    typeInto(within(sheet()).getByRole('textbox') as HTMLInputElement, ' Response cache ');
    await inSheet('Save');
    await sheetGone();
    await tapNear('Write guide', 'Options');
    await inSheet('Rename');
    typeInto(within(sheet()).getByRole('textbox') as HTMLInputElement, 'Guide');
    press(within(sheet()).getByRole('textbox'), 'Enter');
    await sheetGone();
    expect(sent).toEqual([['renameSession', 's-cache', 'Response cache'], ['renameSession', 's-guide', 'Guide']]);
  });
});

describe('moving around the phone layout', () => {
  it('opens a project, starts a chat in it and goes back to the list', async () => {
    const { sent } = await openShell();
    await tap('Projects');
    expect(shown(['web', 'api', 'Fix login'])).toEqual(['web', 'api']);
    await tap(/^api/);
    expect(shown(['web', 'api', ...titles])).toEqual(['api', 'Add cache', 'Write guide']);
    expect(location.search).toBe('?mView=project&mId=ws-api');

    await tap('New Session');
    expect(sent).toEqual([['createInWorkspace', 'ws-api']]);
    expect(shown(['New chat', 'Add cache'])).toEqual(['New chat']);
    history.back();
    await eventually(() => expect(shown(['web', 'api', 'Add cache', 'New chat'])).toEqual(['api', 'Add cache']));
    await tap('Back');
    expect(shown(['web', 'api', 'Add cache'])).toEqual(['web', 'api']);
    expect(location.search).toBe('?mTab=projects');
  });

  it('goes back to the list a project, a new project or a device was opened from', async () => {
    history.pushState(null, '', '/?mTab=devices');
    history.pushState(null, '', '/');
    await openShell();
    await tap('Projects');
    for (const [open, page] of [[/^api/, 'Add cache'], [msg('workspace.addTitle'), msg('workspace.addTitle')]] as const) {
      await tap(open);
      expect(shown(['web', page])).toEqual([page]);
      history.back();
      await eventually(() => expect(shown(['web', 'api', page])).toEqual(['web', 'api']));
      expect(location.search).toBe('?mTab=projects');
    }

    await tap('Devices');
    await tap(/^Office Mac/);
    expect(shown(['Device details'])).toEqual(['Device details']);
    history.back();
    await eventually(() => expect(shown(['Device details'])).toEqual([]));
    expect(location.search).toBe('?mTab=devices');
  });

  it('finds projects by name or folder', async () => {
    const shop = group('web', [login]);
    await openShell({ props: { groups: [{ ...shop, workspace: { ...shop.workspace, name: 'Shop' } }, group('api', [cache])] } });
    await tap('Projects');
    const search = screen.getByLabel('Search projects') as HTMLInputElement;
    typeInto(search, '/CODE/a');
    await settle();
    expect(shown(['Shop', 'api'])).toEqual(['api']);
    typeInto(search, 'shop');
    await settle();
    expect(shown(['Shop', 'api'])).toEqual(['Shop']);
    typeInto(search, 'zzz');
    await settle();
    expect(shown(['Shop', 'api', 'No project'])).toEqual(['No project']);
  });

  it('manages the project whose menu was opened', async () => {
    const { sent } = await openShell();
    await tap('Projects');
    await tapNear('api', 'Options');
    expect(sheet().getAttribute('aria-label')).toBe('api');
    await inSheet('Copy path');
    await sheetGone();
    expect(writeText.mock.calls).toEqual([['/code/api']]);
    expect(screen.getByText('Copied')).toBeTruthy();

    await tapNear('api', 'Options');
    await inSheet('Rename');
    const field = within(sheet()).getByRole('textbox') as HTMLInputElement;
    expect(field.value).toBe('api');
    typeInto(field, '  ');
    press(field, 'Enter');
    await settle();
    expect(sent).toEqual([]);
    typeInto(field, ' gateway ');
    await settle();
    await inSheet('Save');
    await sheetGone();
    await tapNear('web', 'Options');
    await inSheet('Rename');
    typeInto(within(sheet()).getByRole('textbox') as HTMLInputElement, 'shop');
    press(within(sheet()).getByRole('textbox'), 'Enter');
    await sheetGone();

    await tapNear('web', 'Options');
    await inSheet('Remove project');
    await sheetGone();
    await tapNear('web', 'Options');
    await inSheet('New session in this project');
    await sheetGone();
    expect(sent).toEqual([
      ['renameWorkspace', 'ws-api', 'gateway'],
      ['renameWorkspace', 'ws-web', 'shop'],
      ['deleteWorkspace', 'ws-web'],
      ['createInWorkspace', 'ws-web'],
    ]);
    expect(shown(['New chat', 'web'])).toEqual(['New chat']);

    history.back();
    await eventually(() => expect(shown(['New chat', 'web'])).toEqual(['web']));
    await tap('Chats');
    await tap('New Session');
    expect(shown(['New chat', 'Add cache'])).toEqual(['New chat']);
    history.back();
    await eventually(() => expect(shown(['New chat', 'Add cache'])).toEqual(['Add cache']));
  });

  it('acts once when a project action is tapped again while its menu closes', async () => {
    const { sent } = await openShell();
    await tap('Projects');
    await tapNear('api', 'Options');
    const copy = within(sheet()).getByRole('button', { name: 'Copy path' });
    copy.click();
    await settle();
    copy.click();
    await sheetGone();
    expect(writeText.mock.calls).toEqual([['/code/api']]);

    for (const action of ['Remove project', 'Pin']) {
      await tapNear('api', 'Options');
      const button = within(sheet()).getByRole('button', { name: action });
      button.click();
      button.click();
      await sheetGone();
    }
    expect(sent).toEqual([['deleteWorkspace', 'ws-api'], ['togglePinWorkspace', 'ws-api']]);
  });

  it('keeps the keyboard inside an open menu', async () => {
    await openShell();
    await tap('Projects');
    await tapNear('api', 'Options');
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
    const buttons = within(sheet()).getAllByRole('button');
    const first = buttons[0]!;
    const last = buttons.at(-1)!;

    last.focus();
    expect(press(last, 'Tab').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);
    expect(press(first, 'Tab').defaultPrevented).toBe(false);
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(last);
    screen.getAllByRole('button', { name: /^web/ })[0]!.focus();
    press(document.activeElement!, 'Tab');
    expect(document.activeElement).toBe(first);
  });

  it('archives or deletes the open chat and returns to the list', async () => {
    const { sent, props } = await openShell({ props: { activeId: 's-login', sessionTitle: 'Fix login', workspaceName: 'web' } });
    async function openChat(): Promise<void> {
      await tap(/^Fix login/);
      props['mainView'] = 'chat';
      await settle();
    }
    await openChat();
    expect(location.pathname).toBe('/sessions/s-login');
    expect(shown(['web · Office Mac', 'Add cache'])).toEqual(['web · Office Mac']);

    await tap('Options');
    await inSheet('Archive');
    await sheetGone();
    expect(shown(['Add cache'])).toEqual(['Add cache']);
    await openChat();
    await tap('Options');
    await inSheet('Rename');
    await eventually(() => expect(screen.getAllByRole('dialog')).toHaveLength(1));
    expect((within(sheet()).getByRole('textbox') as HTMLInputElement).value).toBe('Fix login');
    typeInto(within(sheet()).getByRole('textbox') as HTMLInputElement, ' ');
    press(within(sheet()).getByRole('textbox'), 'Enter');
    typeInto(within(sheet()).getByRole('textbox') as HTMLInputElement, ' Sign in ');
    press(within(sheet()).getByRole('textbox'), 'Enter');
    await sheetGone();
    await tap('Options');
    await inSheet('Delete');
    await sheetGone();

    expect(shown(['Add cache'])).toEqual(['Add cache']);
    expect(sent).toEqual([
      ['selectSession', 's-login'],
      ['archiveSession', 's-login'],
      ['selectSession', 's-login'],
      ['renameSession', 's-login', 'Sign in'],
      ['deleteSession', 's-login'],
    ]);
  });

  it('keeps the chat beside the list when the phone is unfolded', async () => {
    const { sent } = await openShell({ wide: true, props: { activeId: 's-login', sessionTitle: 'Fix login' } });
    await tap('Projects');
    await tap(/^api/);
    expect(shown(['web', 'api', 'Add cache', 'Write guide'])).toEqual(['api', 'Add cache', 'Write guide']);
    await tap(/^Add cache/);
    await tap('New Session');
    expect(shown(['web', 'api', 'Add cache'])).toEqual(['web', 'api']);

    await tap('Devices');
    await tap(/^Office Mac/);
    expect(shown(['Device details'])).toEqual(['Device details']);
    await tap('Back');
    expect(shown(['Device details'])).toEqual([]);
    expect(sent.splice(0)).toEqual([['selectSession', 's-cache'], ['createInWorkspace', 'ws-api']]);

    for (const next of [/^Add cache/, 'New Session']) {
      await tap('Devices');
      await tap(/^Office Mac/);
      await tap('Chats');
      expect(shown(['Device details'])).toEqual(['Device details']);
      await tap(next);
      expect(shown(['Device details'])).toEqual([]);
    }
    await tap('Devices');
    await tap(/^Office Mac/);
    await tap('Projects');
    await tap(/^api/);
    expect(shown(['Device details', 'web'])).toEqual(['Device details']);
    await tap('New Session');
    expect(shown(['Device details', 'web', 'api'])).toEqual(['web', 'api']);
    expect(sent).toEqual([['selectSession', 's-cache'], ['newSession'], ['createInWorkspace', 'ws-api']]);
  });
});

describe('adding a project on a phone', () => {
  async function chooseFolder(): Promise<void> {
    await tap('Projects');
    await tap(msg('workspace.addTitle'));
  }

  it('returns to the projects when the folder was added and stays when it was not', async () => {
    const answers = [false, true];
    const addWorkspaces = vi.fn(async () => answers.shift()!);
    await openShell({ props: { addWorkspaces } });
    await chooseFolder();
    expect(location.search).toBe('?mView=add');
    expect(shown(['web', 'api', msg('workspace.addTitle')])).toEqual([msg('workspace.addTitle')]);

    const add = (): HTMLElement => screen.getByRole('button', { name: msg('workspace.addCurrentFolder') });
    add().click();
    add().click();
    await settle();
    expect(addWorkspaces.mock.calls).toEqual([[['/code']]]);
    expect(location.search).toBe('?mView=add');

    add().click();
    await settle();
    expect(shown(['web', 'api'])).toEqual(['web', 'api']);
    expect(location.search).toBe('?mTab=projects');
  });

  it.each([
    ['one project', /^api/],
    ['the chats', 'Chats'],
  ])('shows all projects after a folder was added beside %s on an unfolded phone', async (_case, meanwhile) => {
    await openShell({ wide: true, props: { addWorkspaces: async () => true } });
    await chooseFolder();
    await tap(meanwhile);
    expect(shown(['Add cache', msg('workspace.addTitle')])).toEqual(['Add cache', msg('workspace.addTitle')]);
    await tap(msg('workspace.addCurrentFolder'));
    expect(shown(['web', 'api', 'Add cache', msg('workspace.addTitle')])).toEqual(['web', 'api']);
  });
});

describe('devices on a phone', () => {
  const mac = device('dev-mac', 'Office Mac');
  const windows = device('dev-pc', 'Home PC', { platform: 'win32', client_version: '', last_remote_access_at: '2026-01-05T10:00:00.000Z' });
  const old = device('dev-old', 'Attic laptop', { status: 'offline', platform: 'Ubuntu 24.04' });
  const windowsLink = 'https://code-rc.kimi.com/devices/dev-pc/?rc=1';

  function devices(overrides: Partial<KimiWebApi> = {}): Partial<KimiWebApi> {
    return { listRemoteControlDevices: vi.fn(async () => ({ devices: [old, windows, mac] })), ...overrides };
  }

  it('lists the device in use first, then the ones that can be reached', async () => {
    await openShell({ api: devices(), path: '/?mTab=devices' });

    expect(shown(['macOS · Online', 'Windows · Online', 'Linux · Offline'])).toEqual(['macOS · Online', 'Windows · Online', 'Linux · Offline']);
    expect(shown(['Current'])).toEqual(['Current']);
  });

  it('offers a retry when the devices cannot be loaded', async () => {
    const listRemoteControlDevices = vi.fn<KimiWebApi['listRemoteControlDevices']>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ devices: [mac, windows] });
    await openShell({ api: { listRemoteControlDevices }, path: '/?mTab=devices' });
    expect(screen.getByText("Couldn't load devices. Please try again")).toBeTruthy();

    await tap('Retry');
    expect(shown(['Windows · Online'])).toEqual(['Windows · Online']);
    await tap('Refresh device list');
    expect(listRemoteControlDevices).toHaveBeenCalledTimes(3);
  });

  it('keeps the newest list of devices when older requests finish late', async () => {
    const requests: Array<{ resolve: (list: { devices: RcDevice[] }) => void; reject: (reason: Error) => void }> = [];
    const listRemoteControlDevices = vi.fn<KimiWebApi['listRemoteControlDevices']>(
      () => new Promise((resolve, reject) => { requests.push({ resolve, reject }); }),
    );
    await openShell({ api: { listRemoteControlDevices }, path: '/?mTab=devices' });
    await tap('Refresh device list');
    await tap('Refresh device list');
    expect(requests).toHaveLength(3);
    requests[2]!.resolve({ devices: [mac, windows] });
    await settle();
    requests[0]!.resolve({ devices: [mac] });
    requests[1]!.reject(new Error('offline'));
    await settle();

    expect(shown(['Windows · Online'])).toEqual(['Windows · Online']);
    expect(screen.queryByText("Couldn't load devices. Please try again")).toBeNull();
  });

  it('switches only to another device that is online', async () => {
    const assign = vi.fn();
    await openShell({ api: devices(), path: '/?mTab=devices' });
    vi.stubGlobal('location', Object.assign(new URL('https://remote.test/?mTab=devices&rc=1'), { assign }));

    await tap('Switch device');
    const rows = within(sheet());
    expect((rows.getByRole('button', { name: /^Office Mac/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((rows.getByRole('button', { name: /^Attic laptop/ }) as HTMLButtonElement).disabled).toBe(true);
    rows.getByRole('button', { name: /^Home PC/ }).click();
    await sheetGone();
    expect(assign.mock.calls).toEqual([['/devices/dev-pc/?rc=1']]);
  });

  it.each([
    ['its last remote visit', 'dev-pc', new Date('2026-01-05T10:00:00.000Z').toLocaleString()],
    ['its last update when nobody has visited it', 'dev-mac', new Date('2026-01-01T00:00:00.000Z').toLocaleString()],
  ])('tells when the device was last connected from %s', async (_case, id, time) => {
    await openShell({ api: devices(), path: `/?mView=device&mId=${id}` });
    expect(shown([time])).toEqual([time]);
  });

  it.each([
    ['a dash when there is no time', '', '—'],
    ['a time it cannot read as it is', 'last week', 'last week'],
  ])('shows %s for the last connection', async (_case, updated_at, text) => {
    const quiet = device('dev-new', 'New laptop', { updated_at });
    await openShell({ api: devices({ listRemoteControlDevices: async () => ({ devices: [mac, quiet] }) }), path: '/?mView=device&mId=dev-new' });
    expect(shown(['New laptop', msg('mobile.lastConnectedLabel'), text])).toEqual(['New laptop', msg('mobile.lastConnectedLabel'), text]);
  });

  function code(): string | null {
    return document.querySelector<HTMLImageElement>(`img[alt="${msg('remoteControl.qrAlt')}"]`)?.getAttribute('src') ?? null;
  }

  it('offers the link of another device as text and as a code', async () => {
    await openShell({ api: devices(), path: '/?mView=device&mId=dev-pc' });
    expect(code()).toBe(`data:,${windowsLink}`);
    await tap('Copy link');
    expect(writeText.mock.calls).toEqual([[windowsLink]]);
  });

  it('never leaves the code of the previous device behind', async () => {
    const answers: Array<() => void> = [];
    drawn.mockImplementation((link) => new Promise((resolve) => { answers.push(() => { resolve(`data:,${link}`); }); }));
    await openShell({ wide: true, api: devices(), path: '/?mTab=devices' });
    await tap(/^Home PC/);
    await tap(/^Office Mac/);
    expect(code()).toBeNull();
    answers[1]!();
    await settle();
    answers[0]!();
    await settle();
    expect(code()).toBe('data:,https://remote.test/mac');

    await tap(/^Home PC/);
    expect(code()).toBeNull();
    answers[2]!();
    await settle();
    expect(code()).toBe(`data:,${windowsLink}`);
  });

  it('shows the details and copies the link of the device', async () => {
    await openShell({ api: devices(), path: '/?mView=device&mId=dev-mac' });
    expect(code()).toBe('data:,https://remote.test/mac');
    expect(shown(['Office Mac', 'macOS', '1.2.3', 'Online'])).toEqual(['Office Mac', 'Online', 'macOS', '1.2.3']);
    expect(shown(['Take offline', 'Delete', 'Switch to this device'])).toEqual([]);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await tap('Copy link');
    expect(writeText.mock.calls).toEqual([['https://remote.test/mac']]);
    expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy();
    await vi.advanceTimersByTimeAsync(2000);
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeTruthy();
  });

  it('says that the link was copied only when it was, until two seconds after the last copy', async () => {
    await openShell({ api: devices(), path: '/?mView=device&mId=dev-mac' });
    writeText.mockRejectedValueOnce(new Error('denied'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await tap('Copy link');
    expect(screen.queryByRole('button', { name: 'Copied' })).toBeNull();

    await tap('Copy link');
    await vi.advanceTimersByTimeAsync(1500);
    await tap('Copied');
    await vi.advanceTimersByTimeAsync(1500);
    expect(screen.queryByRole('button', { name: 'Copied' })).not.toBeNull();
    await vi.advanceTimersByTimeAsync(500);
    expect(screen.queryByRole('button', { name: 'Copy link' })).not.toBeNull();
    expect(writeText).toHaveBeenCalledTimes(3);
  });

  it('does not offer to disconnect the device in use when only the address tells which one it is', async () => {
    const getRemoteControlStatus = async () => { throw new Error('offline'); };
    await openShell({ api: devices({ getRemoteControlStatus }), path: '/devices/dev-pc/?rc=1&mView=device&mId=dev-pc' });
    expect(shown(['Home PC', 'Online'])).toEqual(['Home PC', 'Online']);
    expect(shown(['Take offline', 'Delete', 'Switch to this device'])).toEqual([]);

    await tap('Back');
    await tap('Switch device');
    expect((within(sheet()).getByRole('button', { name: /^Home PC/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(sheet()).getByRole('button', { name: /^Office Mac/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('renames a device and explains a name that was not accepted', async () => {
    let accept!: () => void;
    const renameRemoteControlDevice = vi.fn<KimiWebApi['renameRemoteControlDevice']>()
      .mockRejectedValueOnce(new Error('taken'))
      .mockImplementation(() => new Promise((resolve) => { accept = resolve; }));
    const listRemoteControlDevices = vi.fn<KimiWebApi['listRemoteControlDevices']>()
      .mockResolvedValueOnce({ devices: [windows] })
      .mockResolvedValue({ devices: [{ ...windows, alias: 'Game PC' }] });
    await openShell({ api: { renameRemoteControlDevice, listRemoteControlDevices }, path: '/?mView=device&mId=dev-pc' });
    await tap('Rename device');
    const field = (): HTMLInputElement => screen.queryAllByRole('textbox').find((input) => !hidden(input)) as HTMLInputElement;
    expect(field().value).toBe('Home PC');

    for (const refused of ['  ', 'x'.repeat(51)]) {
      typeInto(field(), refused);
      await tap('Save');
      expect(screen.getByText(msg('devices.renameFailed'))).toBeTruthy();
    }
    expect(renameRemoteControlDevice).not.toHaveBeenCalled();

    typeInto(field(), ' Game PC ');
    press(field(), 'Enter');
    await settle();
    expect(screen.getByText(msg('devices.renameFailed'))).toBeTruthy();
    expect(field().value).toBe(' Game PC ');
    await tap('Save');
    press(field(), 'Enter');
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText(msg('devices.renameFailed'))).toBeNull();
    accept();
    await settle();
    expect(renameRemoteControlDevice.mock.calls).toEqual([['dev-pc', 'Game PC'], ['dev-pc', 'Game PC']]);
    expect(shown(['Game PC'])).toEqual(['Game PC']);

    await tap('Rename device');
    typeInto(field(), ' ');
    await tap('Save');
    await tap('Cancel');
    expect(field()).toBeUndefined();
    await tap('Rename device');
    expect(field().value).toBe('Game PC');
    expect(screen.queryByText(msg('devices.renameFailed'))).toBeNull();
    expect(renameRemoteControlDevice).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['takes an online device offline', 'dev-pc', 'Take offline', 'Take Home PC offline', 'deactivateRemoteControlDevice', 'Home PC will disconnect from Remote Control. You can turn it back on from that computer'],
    ['deletes an offline device', 'dev-old', 'Delete', 'Delete Attic laptop', 'deleteRemoteControlDevice', 'Attic laptop will be removed from the device list. You can turn Remote Control back on from that computer'],
  ] as const)('%s after asking and returns to the devices', async (_case, id, action, question, method, consequence) => {
    const call = vi.fn(async () => {});
    await openShell({ api: devices({ [method]: call }), path: `/?mView=device&mId=${id}` });

    await tap(action);
    const dialog = screen.getByRole('dialog', { name: question });
    expect(within(dialog).getByText(consequence)).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' }));
    within(dialog).getByRole('button', { name: 'Cancel' }).click();
    await eventually(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(call).not.toHaveBeenCalled();
    expect(shown(['Device details'])).toEqual(['Device details']);

    await tap(action);
    within(screen.getByRole('dialog', { name: question })).getByRole('button', { name: action }).click();
    await eventually(() => expect(shown(['Device details'])).toEqual([]));
    expect(call.mock.calls).toEqual([[id]]);
    expect(location.search).toBe('?mTab=devices');
  });

  it('keeps the device page and shows the reason when an action fails', async () => {
    const deactivateRemoteControlDevice = vi.fn(async () => { throw new Error('device is busy'); });
    await openShell({ api: devices({ deactivateRemoteControlDevice }), path: '/?mView=device&mId=dev-pc' });

    await tap('Take offline');
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Take offline' }).click();

    await eventually(() => expect(screen.queryAllByRole('alert').map((el) => el.textContent)).toContain('device is busy'));
    expect(shown(['Device details'])).toEqual(['Device details']);
    await tap('Take offline');
    expect(screen.queryAllByRole('alert')).toEqual([]);
    expect(screen.getByRole('dialog', { name: 'Take Home PC offline' })).toBeTruthy();
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }).click();
    await sheetGone();
    expect(deactivateRemoteControlDevice).toHaveBeenCalledTimes(1);
  });

  it('waits for the devices before it shows a device', async () => {
    let answer!: (list: { devices: RcDevice[] }) => void;
    const listRemoteControlDevices = vi.fn<KimiWebApi['listRemoteControlDevices']>(() => new Promise((resolve) => { answer = resolve; }));
    await openShell({ api: { listRemoteControlDevices }, path: '/?mView=device&mId=dev-pc' });
    expect(shown(['Loading', 'Home PC'])).toEqual(['Loading']);
    answer({ devices: [windows] });
    await settle();
    expect(shown(['Loading', 'Home PC', 'Windows', '—'])).toEqual(['Home PC', 'Windows', '—']);
  });

  it('continues on the shown device', async () => {
    const assign = vi.fn();
    await openShell({ api: devices(), path: '/?mView=device&mId=dev-pc' });
    vi.stubGlobal('location', Object.assign(new URL('https://remote.test/?rc=1'), { assign }));
    await tap('Switch to this device');
    expect(assign.mock.calls).toEqual([['/devices/dev-pc/?rc=1']]);
    expect(screen.queryByText(containing('failed'))).toBeNull();
  });
});
