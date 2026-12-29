// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, containing, msg, screen, settle, typeInto, within } from './features/helpers/dom';
import { openAllPluginsManager, useAppDialogs } from '../../src/renderer/client/composables/useAppDialogs';
import { clearMarketplaceFocus, getRequestedMarketplaceFocus } from '../../src/renderer/client/composables/plugins/pluginDetailsFocus';
import { useActiveSession, useSessionRoute, useWorkspaceNavigation } from '../../src/renderer/client/composables';
import { toastWithManage } from '../../src/renderer/client/composables/useWorktreeManageDialogs';
import { useUiPlugins } from '../../src/renderer/client/plugins';
import { hostsStore, sessionShellStore, sessionsStore } from '../../src/renderer/client/stores';
import { DaemonApiError, type KimiWebApi } from '../../src/renderer/core/api';
import {
  animationsDone,
  buttonNear,
  chat,
  choose,
  closeSidebar,
  drag,
  DragPayload,
  entries,
  eventually,
  menuGone,
  openSidebar,
  order,
  project,
  rightClick,
  titled,
  typeKey,
} from './sidebarRig';

const web = project('web');
const api = project('api');

let shown: string[] = [];

beforeEach(() => {
  shown = [];
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    value(this: HTMLElement) {
      shown.push(this.dataset['sessionId'] ?? this.dataset['wsId'] ?? this.textContent!.trim());
    },
  });
});

afterEach(() => {
  sessionShellStore().mainView = 'chat';
  useUiPlugins().activePluginPageKey.value = null;
  closeSidebar();
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('searching sessions and projects', () => {
  function scene() {
    const login = chat('Fix login', web);
    const cache = chat('Add cache', api, { lastPrompt: 'please speed up the login page' });
    const docs = chat('Write guide', api);
    return { login, cache, docs, sessions: [login, cache, docs], workspaces: [web, api] };
  }

  async function openSearch(): Promise<HTMLInputElement> {
    screen.getByRole('button', { name: /^Search/ }).click();
    await settle();
    return within(screen.getByRole('dialog')).getByRole('textbox') as HTMLInputElement;
  }

  function hits(): string[] {
    return within(screen.getByRole('dialog'))
      .queryAllByRole('option')
      .map((option) => ['web', 'api', 'Fix login', 'Add cache', 'Write guide'].find((name) => option.textContent!.startsWith(name))!);
  }

  function selected(): string {
    const option = within(screen.getByRole('dialog'))
      .getAllByRole('option')
      .filter((candidate) => candidate.getAttribute('aria-selected') === 'true');
    expect(option).toHaveLength(1);
    return option[0]!.textContent!;
  }

  it('opens the highlighted conversation after filtering a project search to sessions', async () => {
    const { docs, ...rest } = scene();
    const { emitted } = await openSidebar(rest);
    const field = await openSearch();
    typeInto(field, 'api');
    await settle();
    expect(hits()).toEqual(['api', 'Add cache', 'Write guide']);

    await typeKey('ArrowDown');
    expect(selected()).toContain('Add cache');
    await typeKey('Tab', { shiftKey: true });
    expect(hits()).toEqual(['Add cache', 'Write guide']);
    expect(selected()).toContain('Add cache');
    await typeKey('ArrowDown');
    expect(selected()).toContain('Write guide');
    await typeKey('Enter');

    expect(emitted).toEqual([['select', { sessionId: docs.id, source: 'search' }]]);
    await eventually(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('finds sessions by name or last message and opens the one chosen with the arrow keys', async () => {
    const { login, cache, ...rest } = scene();
    const { emitted, listSessions } = await openSidebar(rest);
    titled('api').click();
    await settle();
    listSessions.mockClear();

    const field = await openSearch();
    expect(document.activeElement).toBe(field);
    expect(listSessions).toHaveBeenCalled();
    expect(hits()).toEqual(['web', 'api', 'Fix login', 'Add cache', 'Write guide']);
    typeInto(field, 'LOGIN');
    await settle();
    expect(hits()).toEqual(['Fix login', 'Add cache']);
    expect(selected()).toContain('Fix login');
    await typeKey('ArrowUp');
    expect(selected()).toContain('Fix login');
    await typeKey('ArrowDown', { isComposing: true });
    await typeKey('Enter', { isComposing: true });
    expect(selected()).toContain('Fix login');
    expect((await typeKey('ArrowDown')).defaultPrevented).toBe(true);
    expect(shown.at(-1)).toContain('Add cache');
    await typeKey('ArrowDown');
    expect(selected()).toContain('Add cache');
    expect(shown.at(-1)).toContain('Add cache');
    expect((await typeKey('ArrowUp')).defaultPrevented).toBe(true);
    expect(selected()).toContain('Fix login');
    expect(shown.at(-1)).toContain('Fix login');
    expect((await typeKey('ArrowLeft')).defaultPrevented).toBe(false);
    await typeKey('ArrowDown');
    expect((await typeKey('Enter')).defaultPrevented).toBe(true);

    expect(emitted).toEqual([['select', { sessionId: cache.id, source: 'search' }]]);
    await eventually(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(order(['Add cache'])).toEqual(['Add cache']);
    expect(shown.at(-1)).toBe(cache.id);
    expect(login.id).not.toBe(cache.id);
  });

  it('lists the four most recently used projects first even when the sidebar is sorted by hand', async () => {
    const names = ['p1', 'p2', 'p3', 'p4', 'p5'];
    const workspaces = names.map((name) => project(name));
    const sessions = workspaces.map((workspace) => chat(`Chat in ${workspace.name}`, workspace));
    await openSidebar({ workspaces, sessions, sort: 'manual', projectOrder: workspaces.map((w) => w.id).toReversed() });
    await openSearch();

    const rows = within(screen.getByRole('dialog')).getAllByRole('option').map((option) => option.textContent!.trim());
    expect(rows.slice(0, 5).map((row) => names.find((name) => row.startsWith(name)) ?? 'session')).toEqual(['p1', 'p2', 'p3', 'p4', 'session']);
  });

  it('offers clear while there is text and close once it is empty', async () => {
    await openSidebar(scene());
    const field = await openSearch();
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.queryAllByLabel('Clear search')).toEqual([]);

    typeInto(field, 'login');
    await settle();
    expect(dialog.queryAllByLabel('Close')).toEqual([]);
    dialog.getByLabel('Clear search').click();
    await settle();
    expect(field.value).toBe('');
    expect(document.activeElement).toBe(field);

    dialog.getByLabel('Close').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
    await settle();
    expect(screen.queryByRole('dialog')).not.toBeNull();
    dialog.getByLabel('Close').click();
    await eventually(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('says when nothing matches and starts over when the text is cleared', async () => {
    const { emitted } = await openSidebar(scene());
    const field = await openSearch();

    typeInto(field, 'nothing like this');
    await settle();
    expect(hits()).toEqual([]);
    expect(titled('No results for “nothing like this”')).toBeTruthy();
    await typeKey('ArrowDown');
    await typeKey('Enter');
    expect(emitted).toEqual([]);

    field.blur();
    screen.getByLabel('Clear search').click();
    await settle();
    expect(field.value).toBe('');
    expect(document.activeElement).toBe(field);
    expect(hits()).toHaveLength(5);

    await typeKey('Escape', { isComposing: true });
    await animationsDone();
    expect(screen.getByRole('dialog')).toBeTruthy();
    await typeKey('Escape');
    await eventually(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(emitted).toEqual([]);
  });

  it.each([
    ['project', '/code/api', '[data-ws-id]', 'ws-locate-flash', 'api', {}],
    ['pinned project', '/code/api', '[data-ws-id]', 'ws-locate-flash', 'api', { pinnedProjects: [api.id] }],
    ['session', 'Write guide', '[data-session-id]', 'se-locate-flash', 'Write guide', {}],
  ])('highlights the %s it went to for a moment', async (_case, text, holder, mark, name, extra) => {
    const style = document.createElement('style');
    style.textContent = '[data-ws-id], [data-session-id] { --duration-flash: 1s; }';
    document.body.append(style);
    const { docs, ...rest } = scene();
    await openSidebar({ ...rest, ...extra });
    const marked = (): boolean => titled(name).closest(holder)!.classList.contains(mark);
    async function find(): Promise<void> {
      typeInto(await openSearch(), text);
      await settle();
      await typeKey('Enter');
      await animationsDone();
    }
    expect(docs.title).toBe('Write guide');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    expect(marked()).toBe(false);

    await find();
    expect(marked()).toBe(true);
    await vi.advanceTimersByTimeAsync(600);
    await find();
    await vi.advanceTimersByTimeAsync(600);
    expect(marked()).toBe(true);
    await vi.advanceTimersByTimeAsync(400);
    expect(marked()).toBe(false);
  });

  it('has nothing to offer before the first session', async () => {
    await openSidebar({ workspaces: [] });
    await openSearch();
    expect(titled('No sessions yet')).toBeTruthy();
  });

  it('opens a project it found and shows it even when the list was flat and folded', async () => {
    const { sessions, workspaces, cache } = scene();
    await openSidebar({ sessions, workspaces });
    titled('api').click();
    await settle();
    screen.getByLabel('List options').click();
    await settle();
    await choose(screen.getByRole('menu'), 'Flat list');
    screen.getByRole('button', { name: 'Collapse sessions' }).click();
    await settle();
    expect(order(['web', 'api', 'Add cache'])).toEqual([]);

    typeInto(await openSearch(), '/code/api');
    await settle();
    expect(hits()).toEqual(['api']);
    within(screen.getByRole('dialog')).getByRole('option').click();
    await eventually(() => expect(screen.queryByRole('dialog')).toBeNull());

    expect(order(['web', 'api', 'Fix login', 'Add cache'])).toEqual(['web', 'Fix login', 'api', 'Add cache']);
    expect(shown.at(-1)).toBe(api.id);
    await eventually(() => expect(useActiveSession().activeSessionId.value).toBe(cache.id));
  });

  it('unfolds the pinned section for a pinned project', async () => {
    const { sessions, workspaces } = scene();
    await openSidebar({ sessions, workspaces, pinnedProjects: [api.id] });
    screen.getByRole('button', { name: 'Collapse pinned' }).click();
    await settle();
    expect(order(['web', 'api', 'Add cache'])).toEqual(['web']);

    typeInto(await openSearch(), '/code/api');
    await settle();
    await typeKey('Enter');
    await eventually(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(order(['web', 'api', 'Add cache'])).toEqual(['api', 'Add cache', 'web']);
    expect(shown.at(-1)).toBe(api.id);
  });

  it.each([
    ['the finished sessions are on screen', () => screen.getByRole('tab', { name: 'Done' }).click()],
    ['the projects are folded away', () => screen.getByRole('button', { name: 'Collapse projects' }).click()],
  ])('shows a project it found while %s', async (_case, leave) => {
    const { sessions, workspaces } = scene();
    await openSidebar({ sessions, workspaces, tabs: true });
    leave();
    await settle();
    expect(order(['web', 'api'])).toEqual([]);

    typeInto(await openSearch(), '/code/api');
    await settle();
    await typeKey('Enter');
    await eventually(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('tab', { name: 'Open' }).getAttribute('aria-selected')).toBe('true');
    expect(order(['web', 'api', 'Add cache'])).toEqual(['web', 'api', 'Add cache']);
  });

  it('unfolds the pinned section for a pinned session', async () => {
    const { login, sessions, workspaces } = scene();
    await openSidebar({ sessions, workspaces, pinnedSessions: [login.id] });
    screen.getByRole('button', { name: 'Collapse pinned' }).click();
    await settle();
    expect(order(['Fix login'])).toEqual([]);

    typeInto(await openSearch(), 'Fix');
    await typeKey('Enter');
    await eventually(() => expect(order(['Fix login'])).toEqual(['Fix login']));

    expect(shown.at(-1)).toBe(login.id);
  });

  it('opens the session that is clicked', async () => {
    const { docs, ...rest } = scene();
    const { emitted } = await openSidebar(rest);
    await openSearch();
    const hit = within(screen.getByRole('dialog')).getAllByRole('option').find((option) => option.textContent!.startsWith('Write guide'))!;
    hit.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    await settle();
    expect(selected()).toContain('Write guide');
    hit.click();
    expect(emitted).toEqual([['select', { sessionId: docs.id, source: 'search' }]]);
  });

  it('closes when the shortcut is used again', async () => {
    const { sidebar } = await openSidebar(scene());
    sidebar().toggleSearch();
    await settle();
    expect(sidebar().isSearchOpen()).toBe(true);
    expect(screen.getByRole('dialog')).toBeTruthy();
    sidebar().toggleSearch();
    await eventually(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sidebar().isSearchOpen()).toBe(false);
  });
});

describe('stepping to the next session', () => {
  it('follows the order on screen, wraps around and unfolds what it lands in', async () => {
    const [first, second, third] = [chat('First', web), chat('Second', web), chat('Third', api)];
    const { sidebar, emitted } = await openSidebar({
      workspaces: [web, api],
      sessions: [first!, second!, third!],
      pinnedSessions: [second!.id],
      active: third!.id,
    });
    screen.getByRole('button', { name: 'Collapse pinned' }).click();
    await settle();
    expect(order(['First', 'Second', 'Third'])).toEqual(['First', 'Third']);

    sidebar().selectSibling(1);
    await settle();
    expect(order(['First', 'Second', 'Third'])).toEqual(['Second', 'First', 'Third']);
    sidebar().selectSibling(-1);

    expect(emitted).toEqual([
      ['select', { sessionId: second!.id, source: 'sidebar' }],
      ['select', { sessionId: first!.id, source: 'sidebar' }],
    ]);
  });

  it('leaves folded projects alone when it lands on a pinned session', async () => {
    const [first, second, third] = [chat('First', web), chat('Second', web), chat('Third', api)];
    const { sidebar, emitted } = await openSidebar({
      workspaces: [web, api],
      sessions: [first!, second!, third!],
      pinnedSessions: [second!.id],
      active: third!.id,
    });
    titled('web').click();
    await settle();
    sidebar().selectSibling(1);
    await settle();
    expect(order(['First', 'Second', 'Third'])).toEqual(['Second', 'Third']);

    screen.getByRole('button', { name: 'Collapse projects' }).click();
    await settle();
    sidebar().selectSibling(1);
    await settle();
    expect(order(['First', 'Second', 'Third'])).toEqual(['Second']);
    expect(emitted.map(([, value]) => value)).toEqual(Array.from({ length: 2 }, () => ({ sessionId: second!.id, source: 'sidebar' })));
  });

  it('keeps the projects folded when it lands in a pinned project', async () => {
    const [first, second] = [chat('First', web), chat('Second', api)];
    const { sidebar } = await openSidebar({
      workspaces: [web, api],
      sessions: [first!, second!],
      pinnedProjects: [api.id],
      active: first!.id,
    });
    titled('api').click();
    await settle();
    screen.getByRole('button', { name: 'Collapse projects' }).click();
    await settle();
    expect(order(['web', 'First', 'Second'])).toEqual([]);

    sidebar().selectSibling(-1);
    await settle();

    expect(order(['web', 'First', 'Second'])).toEqual(['Second']);
  });

  it('goes through a pinned project first and then through the flat list', async () => {
    const [first, second, third] = [chat('First', web), chat('Second', web), chat('Third', api)];
    const { sidebar, emitted } = await openSidebar({
      workspaces: [web, api],
      sessions: [first!, second!, third!],
      pinnedProjects: [api.id],
      active: second!.id,
    });
    screen.getByLabel('List options').click();
    await settle();
    await choose(screen.getByRole('menu'), 'Flat list');
    titled('api').click();
    await settle();
    expect(order(['First', 'Second', 'Third'])).toEqual(['First', 'Second']);
    screen.getByRole('button', { name: 'Collapse pinned' }).click();
    await settle();

    sidebar().selectSibling(1);
    await settle();
    expect(order(['First', 'Second', 'Third'])).toEqual(['Third', 'First', 'Second']);
    sessionsStore().activeSessionId = third!.id;
    sidebar().selectSibling(1);
    expect(emitted.map(([, value]) => value)).toEqual([
      { sessionId: third!.id, source: 'sidebar' },
      { sessionId: first!.id, source: 'sidebar' },
    ]);
  });

  it.each([[1, 'First'], [-1, 'Third']] as const)('starts at the end facing the step %s when no session is open', async (step, title) => {
    const sessions = [chat('First', web), chat('Second', web), chat('Third', api)];
    const { sidebar, emitted } = await openSidebar({ workspaces: [web, api], sessions });

    sidebar().selectSibling(step);

    expect(emitted).toEqual([['select', { sessionId: sessions.find((session) => session.title === title)!.id, source: 'sidebar' }]]);
  });

  it('unfolds a folded project it steps into and does nothing in an empty list', async () => {
    const sessions = [chat('First', web), chat('Second', web), chat('Third', api)];
    const { sidebar, emitted } = await openSidebar({ workspaces: [web, api], sessions, active: sessions[2]!.id });
    titled('web').click();
    await settle();
    expect(order(['First', 'Second', 'Third'])).toEqual(['Third']);
    sidebar().selectSibling(1);
    await settle();
    expect(emitted).toEqual([['select', { sessionId: sessions[0]!.id, source: 'sidebar' }]]);
    expect(order(['First', 'Second', 'Third'])).toEqual(['First', 'Second', 'Third']);

    cleanup();
    const empty = await openSidebar({ workspaces: [web] });
    empty.sidebar().selectSibling(1);
    expect(empty.emitted).toEqual([]);
  });
});

describe('the tabs for open sessions, finished sessions and projects', () => {
  function finished() {
    return {
      workspaces: [web, api],
      sessions: [chat('Fix login', web)],
      archived: [chat('Old login', web, { archived: true }), chat('Old cache', api, { archived: true })],
      tabs: true,
    };
  }

  async function showTab(name: string): Promise<void> {
    screen.getByRole('tab', { name }).click();
    await settle();
  }

  function marked(): string[] {
    return screen.getAllByRole('tab').filter((tab) => tab.querySelector('[style*="--color-accent"]') !== null).map((tab) => tab.textContent!.trim());
  }

  it('marks the tab that holds something unread or waiting for an answer', async () => {
    const scene = finished();
    const waiting = chat('Needs approval', api, { pendingInteraction: 'approval' });
    await openSidebar(scene);
    expect(marked()).toEqual([]);
    await showTab('Done');
    await choose(await rightClick(titled('Old cache')), 'Mark as unread');
    await menuGone();
    expect(marked()).toEqual(['Done']);
    await choose(await rightClick(titled('Old cache')), 'Mark as read');
    await menuGone();
    await showTab('Open');
    await choose(await rightClick(titled('Fix login')), 'Mark as unread');
    await menuGone();
    expect(marked()).toEqual(['Open']);

    cleanup();
    await openSidebar({ ...scene, sessions: [waiting] });
    expect(marked()).toEqual(['Open']);
  });

  it.each([
    ['Open', 'a session beyond the first ones of its project', false, ['Needs approval']],
    ['Done', 'a finished session that was not looked at yet', true, []],
  ])('marks the tab "%s" for %s as soon as the sidebar is shown', async (tab, _case, archived, listed) => {
    const waiting = chat('Needs approval', api, { pendingInteraction: 'approval', archived });
    const { reopen } = await openSidebar({
      ...finished(),
      api: {
        listSessions: async (input) => ({
          items: (input?.archived === true) === archived ? [waiting] : [],
          hasMore: false,
          nextPageToken: null,
          total: 1,
        }),
      },
    });
    await reopen();

    await eventually(() => expect(marked()).toEqual([tab]));
    expect(order(['Needs approval'])).toEqual(listed);
  });

  it.each([
    ['changes the tab with the shortcut', true, ['Old login', 'Old cache']],
    ['ignores the shortcut for a tab while there are no tabs', false, ['Fix login']],
  ])('%s', async (_case, tabs, listed) => {
    const { sidebar } = await openSidebar({ ...finished(), tabs });
    sidebar().setStatusTab('done');
    await settle();
    expect(order(['Fix login', 'Old login', 'Old cache'])).toEqual(listed);
  });

  it('adds a session that is marked as done to the ones that were done before', async () => {
    const archiveSession = vi.fn<KimiWebApi['archiveSession']>(async () => ({ archived: true }) as never);
    await openSidebar({ ...finished(), api: { archiveSession } });
    await showTab('Done');
    await showTab('Open');
    await choose(await rightClick(titled('Fix login')), 'Mark as done');
    await eventually(() => expect(order(['Fix login'])).toEqual([]));

    await showTab('Done');
    expect(order(['Fix login', 'Old login', 'Old cache'])).toEqual(['Fix login', 'Old login', 'Old cache']);
  });

  it('keeps a finished session and shows the reason when it cannot be reopened', async () => {
    const restoreSession = async () => { throw new DaemonApiError({ code: 50001, msg: 'session is locked', requestId: 'req-1', details: undefined }); };
    await openSidebar({ ...finished(), api: { restoreSession } });
    await showTab('Done');

    await choose(await rightClick(titled('Old cache')), 'Mark as open');
    await menuGone();

    await eventually(() => expect(screen.getByText(containing('session is locked'))).toBeTruthy());
    expect(order(['Old login', 'Old cache'])).toEqual(['Old login', 'Old cache']);
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('marks the current project in the list of projects', async () => {
    await openSidebar(finished());
    await showTab('Projects');
    const current = (): string[] => ['web', 'api'].filter((name) => titled(name).closest('.ws-dir')!.classList.contains('on'));
    useWorkspaceNavigation().openWorkspace(api.id);
    await settle();
    expect(current()).toEqual(['api']);
    useWorkspaceNavigation().openWorkspace(web.id);
    await settle();
    expect(current()).toEqual(['web']);
  });

  it('lists finished sessions by project and offers what can be done with them', async () => {
    await openSidebar(finished());
    await showTab('Done');
    expect(order(['Fix login', 'web', 'Old login', 'api', 'Old cache'])).toEqual(['web', 'Old login', 'api', 'Old cache']);
    titled('web').click();
    await settle();
    expect(order(['web', 'Old login', 'api', 'Old cache'])).toEqual(['web', 'api', 'Old cache']);

    expect(entries(await rightClick(titled('Old cache')))).toEqual([
      'Set Emoji…', 'Mark as unread', 'Fork session', 'Mark as open', 'Rename', 'Copy session ID', 'Export session', 'Delete',
    ]);
  });

  it('reopens a finished session and lets the user take that back', async () => {
    const scene = finished();
    const cache = scene.archived[1]!;
    const restoreSession = vi.fn<KimiWebApi['restoreSession']>(async () => ({ ...cache, archived: false }));
    const archiveSession = vi.fn<KimiWebApi['archiveSession']>(async () => ({ archived: true }) as never);
    await openSidebar({ ...scene, api: { restoreSession, archiveSession } });
    await showTab('Done');

    await choose(await rightClick(titled('Old cache')), 'Mark as open');
    await eventually(() => expect(order(['Old cache'])).toEqual([]));
    expect(restoreSession.mock.calls).toEqual([[cache.id]]);
    await showTab('Open');
    expect(order(['Fix login', 'Old cache', 'Old login'])).toEqual(['Fix login', 'Old cache']);
    const toast = (): string => screen.getByRole('button', { name: 'Undo' }).parentElement!.textContent!;
    expect(toast()).toContain('Back to open');

    screen.getByRole('button', { name: 'Undo' }).click();
    await eventually(() => expect(order(['Old cache'])).toEqual([]));
    await eventually(() => expect(toast()).toContain('Done'));
    expect(archiveSession.mock.calls).toEqual([[cache.id]]);
    await showTab('Done');
    expect(order(['Old cache'])).toEqual(['Old cache']);
  });

  it('steps through finished sessions and through projects', async () => {
    const scene = finished();
    const { sidebar, emitted } = await openSidebar({ ...scene, active: scene.archived[0]!.id });
    await showTab('Done');
    sidebar().selectSibling(1);
    await showTab('Projects');
    expect(order(['web', '/code/web', 'api', '/code/api'])).toEqual(['web', '/code/web', 'api', '/code/api']);
    emitted.push(['now in projects']);
    screen.getByRole('button', { name: 'Collapse projects' }).click();
    await settle();
    expect(order(['web', 'api'])).toEqual([]);
    sidebar().selectSibling(1);
    await settle();
    titled('/code/web').click();

    expect(emitted).toEqual([
      ['select', { sessionId: scene.archived[1]!.id, source: 'sidebar' }],
      ['now in projects'],
      ['createInWorkspace', api.id],
      ['createInWorkspace', web.id],
    ]);
  });

  it.each([
    ['by project', 'Group by project', ['Old login', 'Old guide', 'Old cache']],
    ['in one list', 'Flat list', ['Old login', 'Old cache', 'Old guide']],
  ])('steps through finished sessions in the order on screen when they are shown %s', async (_case, view, titles) => {
    const archived = [chat('Old login', web), chat('Old cache', api), chat('Old guide', web)].map((session) => ({ ...session, archived: true }));
    const idOf = (title: string) => archived.find((session) => session.title === title)!.id;
    const { sidebar, emitted } = await openSidebar({ workspaces: [web, api], archived, tabs: true, active: idOf(titles[0]!) });
    screen.getByLabel('List options').click();
    await settle();
    await choose(screen.getByRole('menu'), view);
    await menuGone();
    await showTab('Done');
    expect(order(titles)).toEqual(titles);
    screen.getByRole('button', { name: 'Collapse sessions' }).click();
    await settle();
    expect(order(titles)).toEqual([]);

    sidebar().selectSibling(1);
    await settle();
    expect(order(titles)).toEqual(titles);
    sidebar().selectSibling(-1);
    expect(emitted.map(([, value]) => value)).toEqual([titles[1]!, titles[2]!].map((title) => ({ sessionId: idOf(title), source: 'sidebar' })));
  });

  it('unfolds the project of the finished session it steps into', async () => {
    const scene = finished();
    const { sidebar } = await openSidebar({ ...scene, active: scene.archived[1]!.id });
    await showTab('Done');
    titled('web').click();
    await settle();
    expect(order(['Old login', 'Old cache'])).toEqual(['Old cache']);
    sidebar().selectSibling(1);
    await settle();
    expect(order(['Old login', 'Old cache'])).toEqual(['Old login', 'Old cache']);
  });

  it('renames a project from the projects tab', async () => {
    const updateWorkspace = vi.fn<KimiWebApi['updateWorkspace']>(async (id, input) => ({ ...api, id, ...input }) as never);
    const { emitted } = await openSidebar({ ...finished(), api: { updateWorkspace } });
    await showTab('Projects');
    async function field(): Promise<HTMLInputElement> {
      await choose(await rightClick(titled('/code/api')), 'Rename');
      await menuGone();
      return screen.getByRole('textbox') as HTMLInputElement;
    }

    const first = await field();
    expect(document.activeElement).toBe(first);
    typeInto(first, 'gateway');
    first.click();
    await typeKey('Enter', { isComposing: true });
    expect(screen.getByRole('textbox')).toBe(first);
    await typeKey('Escape');
    expect(updateWorkspace).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(order(['gateway', 'api'])).toEqual(['api']);

    expect((await field()).value).toBe('api');
    typeInto(screen.getByRole('textbox') as HTMLInputElement, 'gateway');
    await typeKey('Enter');
    await eventually(() => expect(order(['gateway', 'api'])).toEqual(['gateway']));
    expect(updateWorkspace.mock.calls).toEqual([[api.id, { name: 'gateway' }]]);
    expect(emitted).toEqual([]);

    buttonNear('gateway', 'Options').click();
    await settle();
    await choose(screen.getByRole('menu'), 'Remove project');
    expect(emitted).toEqual([['deleteWorkspace', api.id]]);
  });

  it('opens the session management from the list options', async () => {
    await openSidebar(finished());
    screen.getByLabel('List options').click();
    await settle();
    await choose(screen.getByRole('menu'), 'Manage Sessions');
    await menuGone();
    expect(sessionShellStore().mainView).toBe('sessionAdmin');
    useSessionRoute().closeSessionAdmin();
  });

  it('says that nothing is finished yet and that there is no project', async () => {
    const { emitted } = await openSidebar({ workspaces: [], tabs: true });
    await showTab('Done');
    expect(titled('No completed sessions yet')).toBeTruthy();
    await showTab('Projects');
    expect(titled('No project')).toBeTruthy();
    screen.getByLabel('New Project').click();
    expect(emitted.map(([name]) => name)).toEqual(['addWorkspace']);
  });
});

describe('opening the app at a running session', () => {
  it('writes down why the state of the session could not be read', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const running = chat('Fix login', web, { busy: true });
    history.replaceState(null, '', `/sessions/${running.id}`);

    await openSidebar({ workspaces: [web], sessions: [running], api: { getSession: async () => { throw new Error('index is busy'); } } });

    const noted = errors.mock.calls.filter(([text]) => text === '[boot] session.hydrate error').map(([, detail]) => detail);
    errors.mockRestore();
    history.replaceState(null, '', '/');
    expect(noted).toEqual([expect.objectContaining({ message: 'index is busy' })]);
  });
});

describe('the buttons around the list', () => {
  it('start a session, open the settings and fold the sidebar away', async () => {
    const { emitted } = await openSidebar({ workspaces: [web], sessions: [chat('Fix login', web)] });

    screen.getByRole('button', { name: /^New Session/ }).click();
    screen.getByRole('button', { name: 'Settings' }).click();
    screen.getByRole('button', { name: 'Collapse sidebar' }).click();

    expect(emitted.map(([name]) => name)).toEqual(['create', 'openSettings', 'collapse']);
  });

  it('switches to the extensions and back', async () => {
    await openSidebar({ workspaces: [web] });
    const button = screen.getByRole('button', { name: 'Extensions' });

    button.click();
    await settle();
    expect(sessionShellStore().mainView).toBe('extensions');
    button.click();
    await settle();
    expect(sessionShellStore().mainView).not.toBe('extensions');

    openAllPluginsManager();
    await settle();
    expect(sessionShellStore().mainView).toBe('extensions');
    button.click();
    await settle();
  });

  it('asks for the marketplace home each time the extensions entry opens it', async () => {
    await openSidebar({ workspaces: [web] });
    const button = screen.getByRole('button', { name: 'Extensions' });
    clearMarketplaceFocus();

    button.click();
    await settle();
    expect(getRequestedMarketplaceFocus().value).toBe(true);

    clearMarketplaceFocus();
    button.click();
    await settle();
    expect(sessionShellStore().mainView).toBe('chat');
    expect(getRequestedMarketplaceFocus().value).toBe(false);

    button.click();
    await settle();
    expect(getRequestedMarketplaceFocus().value).toBe(true);
    clearMarketplaceFocus();
    window.history.replaceState(null, '', '/');
  });

  it('hands the list selection to the extensions page, session admin or a plugin page and takes it back on return', async () => {
    const login = chat('Fix login', web);
    await openSidebar({ workspaces: [web, api], sessions: [login], active: login.id });
    const selectedTitles = () => [...document.querySelectorAll('.se.on')].map((row) => row.textContent?.trim());
    const button = screen.getByRole('button', { name: 'Extensions' });

    expect(selectedTitles()).toEqual([expect.stringContaining('Fix login')]);

    button.click();
    await settle();
    expect(button.getAttribute('aria-current')).toBe('page');
    expect(selectedTitles()).toEqual([]);

    screen.getByRole('button', { name: /^Search/ }).click();
    await settle();
    expect(screen.getByRole('dialog').querySelectorAll('.sd-row.active')).toHaveLength(0);
    screen.getByRole('button', { name: /^Search/ }).click();
    await settle();

    button.click();
    await settle();
    expect(selectedTitles()).toEqual([expect.stringContaining('Fix login')]);

    sessionShellStore().mainView = 'sessionAdmin';
    await settle();
    expect(selectedTitles()).toEqual([]);

    sessionShellStore().mainView = 'chat';
    useUiPlugins().activePluginPageKey.value = 'acme:board';
    await settle();
    expect(selectedTitles()).toEqual([]);

    useUiPlugins().activePluginPageKey.value = null;
    await settle();
    expect(selectedTitles()).toEqual([expect.stringContaining('Fix login')]);
  });

  it('drops the highlighted project header while the extensions page is showing', async () => {
    await openSidebar({ workspaces: [web, api] });
    const highlightedHeaders = () => [...document.querySelectorAll('.gh.on')].map((el) => el.textContent?.trim());

    expect(highlightedHeaders()).toHaveLength(1);

    screen.getByRole('button', { name: 'Extensions' }).click();
    await settle();
    expect(highlightedHeaders()).toEqual([]);

    screen.getByRole('button', { name: 'Extensions' }).click();
    await settle();
    expect(highlightedHeaders()).toHaveLength(1);
  });
});

describe('the settings page that opens', () => {
  function opened(): [boolean, string | undefined] {
    const { showSettings, settingsInitialTab } = useAppDialogs();
    return [showSettings.value, settingsInitialTab.value];
  }

  afterEach(() => {
    const { showSettings, settingsInitialTab } = useAppDialogs();
    showSettings.value = false;
    settingsInitialTab.value = undefined;
  });

  it('is the one for machines when it is chosen for a project on another machine', async () => {
    await openSidebar({ workspaces: [web, project('gpu', { hostId: 'host-acme' })] });
    useAppDialogs().settingsInitialTab.value = 'agent';
    expect(entries(await rightClick(titled('web')))).not.toContain(msg('workspace.hostNotice.settings'));

    await choose(await rightClick(titled('gpu')), msg('workspace.hostNotice.settings'));

    expect(opened()).toEqual([true, 'hosts']);
    expect(hostsStore().focusHostId).toBe('host-acme');
  });

  it('is the one for worktrees when a worktree result is managed', async () => {
    await openSidebar({ workspaces: [web] });
    useAppDialogs().settingsInitialTab.value = 'agent';
    toastWithManage('1 worktree could not be deleted');
    await settle();

    screen.getByRole('button', { name: msg('worktreeManage.manage') }).click();

    expect(opened()).toEqual([true, 'worktrees']);
  });
});

describe('a plugin page that is open', () => {
  const { activePluginPageKey } = useUiPlugins();

  it.each([
    ['a session is clicked', 'select', async () => titled('Fix login')],
    ['a new session is started', 'create', async () => screen.getByRole('button', { name: /^New Session/ })],
    ['a session is opened from the search', 'select', async () => {
      screen.getByRole('button', { name: /^Search/ }).click();
      await settle();
      return within(screen.getByRole('dialog')).getByRole('option', { name: /^Fix login/ });
    }],
  ])('makes way when %s', async (_case, event, find) => {
    const { emitted } = await openSidebar({ workspaces: [web], sessions: [chat('Fix login', web)] });
    activePluginPageKey.value = 'acme:board';
    history.pushState(null, '', '/plugins/acme/board');
    const target = await find();
    expect(activePluginPageKey.value).toBe('acme:board');
    const visited = [history.length, location.pathname];

    target.click();

    const left = [history.length, location.pathname];
    history.replaceState(null, '', '/');
    expect(emitted.map(([name]) => name)).toEqual([event]);
    expect(activePluginPageKey.value).toBeNull();
    expect(left).toEqual(visited);
  });
});

describe('dropping folders on the sidebar', () => {
  function item(name: string, isDirectory: boolean) {
    const file = new File([], name);
    return { kind: 'file', type: isDirectory ? '' : 'text/plain', getAsFile: () => file, webkitGetAsEntry: () => ({ isDirectory }) };
  }

  const desktop = {
    getPathForFile: (file: File) => `/code/${file.name}`,
    getUpdateStatus: async () => ({ state: 'idle' }),
    onUpdateStatus: () => () => {},
  };

  function highlighted(): boolean {
    return document.querySelector('.ui-drop-overlay')!.classList.contains('ui-drop-overlay--active');
  }

  it('is offered only while a folder is held over the sidebar and never reaches the prompt', async () => {
    vi.stubGlobal('kimiDesktop', desktop);
    await openSidebar({ workspaces: [web] });
    const inner = screen.getByRole('button', { name: /^New Session/ });
    const outer = inner.parentElement!;
    const elsewhere: string[] = [];
    const page = new AbortController();
    for (const type of ['dragenter', 'dragover', 'drop']) {
      document.addEventListener(type, () => { elsewhere.push(type); }, { signal: page.signal });
    }

    const files = new DragPayload([item('notes.txt', false)]);
    expect((await drag('dragenter', inner, files)).defaultPrevented).toBe(false);
    expect(highlighted()).toBe(false);
    await drag('dragover', inner, files);
    await drag('drop', inner, files);
    expect(elsewhere.splice(0)).toEqual(['dragenter', 'dragover', 'drop']);

    const folders = new DragPayload([item('docs', true)]);
    await drag('dragenter', outer, folders);
    expect(highlighted()).toBe(true);
    expect(document.querySelector('.ui-drop-overlay')!.textContent!.trim()).toBe(msg('sidebar.dropToAddWorkspace'));
    await drag('dragenter', inner, folders);
    await drag('dragleave', outer, folders);
    expect(highlighted()).toBe(true);
    await drag('dragleave', inner, folders);
    expect(highlighted()).toBe(false);

    await drag('dragenter', outer, folders);
    await drag('dragenter', inner, folders);
    await drag('dragover', inner, folders);
    await drag('drop', inner, folders);
    expect(highlighted()).toBe(false);
    await drag('dragenter', outer, folders);
    expect(highlighted()).toBe(true);
    await drag('dragleave', outer, folders);
    expect(highlighted()).toBe(false);
    page.abort();
    expect(elsewhere).toEqual([]);
  });

  it('adds the dropped folders as projects in the desktop app and leaves files alone', async () => {
    vi.stubGlobal('kimiDesktop', desktop);
    const { emitted } = await openSidebar({ workspaces: [web] });
    const target = screen.getByRole('button', { name: /^New Session/ });

    const folders = new DragPayload([item('docs', true), item('notes.txt', false), item('tools', true)]);
    expect((await drag('dragenter', target, folders)).defaultPrevented).toBe(true);
    expect((await drag('dragover', target, folders)).defaultPrevented).toBe(true);
    expect(folders.dropEffect).toBe('copy');
    expect((await drag('drop', target, folders)).defaultPrevented).toBe(true);
    expect(emitted).toEqual([['addWorkspacePaths', ['/code/docs', '/code/tools']]]);

    const files = new DragPayload([item('notes.txt', false)]);
    expect((await drag('dragover', target, files)).defaultPrevented).toBe(false);
    await drag('drop', target, files);
    expect(emitted).toHaveLength(1);
  });

  it('does not take folders on the Web page', async () => {
    const { emitted } = await openSidebar({ workspaces: [web] });
    const folders = new DragPayload([item('docs', true)]);
    const target = screen.getByRole('button', { name: /^New Session/ });

    expect((await drag('dragenter', target, folders)).defaultPrevented).toBe(false);
    expect(highlighted()).toBe(false);
    expect((await drag('dragover', target, folders)).defaultPrevented).toBe(false);
    await drag('drop', target, folders);

    expect(folders.dropEffect).toBe('none');
    expect(emitted).toEqual([]);
  });
});
