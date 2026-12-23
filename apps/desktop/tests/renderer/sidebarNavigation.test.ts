// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, settle, typeInto, within } from './features/helpers/dom';
import { openAllPluginsManager } from '../../src/renderer/client/composables/useAppDialogs';
import { useUiPlugins } from '../../src/renderer/client/plugins';
import { sessionsStore } from '../../src/renderer/client/stores';
import type { KimiWebApi } from '../../src/renderer/core/api';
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
    await typeKey('ArrowDown');
    await typeKey('ArrowDown');
    expect(selected()).toContain('Add cache');
    expect(shown.at(-1)).toContain('Add cache');
    await typeKey('ArrowUp');
    expect(selected()).toContain('Fix login');
    await typeKey('ArrowDown');
    await typeKey('Enter');

    expect(emitted).toEqual([['select', { sessionId: cache.id, source: 'search' }]]);
    await eventually(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(order(['Add cache'])).toEqual(['Add cache']);
    expect(shown.at(-1)).toBe(cache.id);
    expect(login.id).not.toBe(cache.id);
  });

  it('says when nothing matches and starts over when the text is cleared', async () => {
    const { emitted } = await openSidebar(scene());
    const field = await openSearch();

    typeInto(field, 'nothing like this');
    await settle();
    expect(hits()).toEqual([]);
    expect(titled('No matching sessions or projects')).toBeTruthy();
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

  it('has nothing to offer before the first session', async () => {
    await openSidebar({ workspaces: [] });
    await openSearch();
    expect(titled('No sessions yet')).toBeTruthy();
  });

  it('opens a project it found and shows it even when the list was flat and folded', async () => {
    const { sessions, workspaces, cache } = scene();
    const { client } = await openSidebar({ sessions, workspaces });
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
    await eventually(() => expect(client.activeSessionId.value).toBe(cache.id));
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
    const { client } = await openSidebar(finished());
    screen.getByLabel('List options').click();
    await settle();
    await choose(screen.getByRole('menu'), 'Manage Sessions');
    await menuGone();
    expect(client.mainView.value).toBe('sessionAdmin');
    client.closeSessionAdmin();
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

describe('the buttons around the list', () => {
  it('start a session, open the settings and fold the sidebar away', async () => {
    const { emitted } = await openSidebar({ workspaces: [web], sessions: [chat('Fix login', web)] });

    screen.getByRole('button', { name: /^New Session/ }).click();
    screen.getByRole('button', { name: 'Settings' }).click();
    screen.getByRole('button', { name: 'Collapse sidebar' }).click();

    expect(emitted.map(([name]) => name)).toEqual(['create', 'openSettings', 'collapse']);
  });

  it('switches to the extensions and back', async () => {
    const { client } = await openSidebar({ workspaces: [web] });
    const button = screen.getByRole('button', { name: 'Extensions' });

    button.click();
    await settle();
    expect(client.mainView.value).toBe('extensions');
    button.click();
    await settle();
    expect(client.mainView.value).not.toBe('extensions');

    openAllPluginsManager();
    await settle();
    expect(client.mainView.value).toBe('extensions');
    button.click();
    await settle();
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
    const target = await find();
    expect(activePluginPageKey.value).toBe('acme:board');

    target.click();

    expect(emitted.map(([name]) => name)).toEqual([event]);
    expect(activePluginPageKey.value).toBeNull();
  });
});

describe('dropping folders on the sidebar', () => {
  function item(name: string, isDirectory: boolean) {
    const file = new File([], name);
    return { kind: 'file', type: isDirectory ? '' : 'text/plain', getAsFile: () => file, webkitGetAsEntry: () => ({ isDirectory }) };
  }

  it('adds the dropped folders as projects in the desktop app and leaves files alone', async () => {
    vi.stubGlobal('kimiDesktop', { getPathForFile: (file: File) => `/code/${file.name}` });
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

    expect((await drag('dragover', target, folders)).defaultPrevented).toBe(false);
    await drag('drop', target, folders);

    expect(folders.dropEffect).toBe('none');
    expect(emitted).toEqual([]);
  });
});
