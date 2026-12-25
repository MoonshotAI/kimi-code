// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, press, screen, settle, typeInto, within } from './features/helpers/dom';
import { useSidebarSessionLists } from '../../src/renderer/client/composables';
import { DaemonApiError, type AppSession, type KimiWebApi } from '../../src/renderer/core/api';
import {
  animationsDone,
  buttonNear,
  chat,
  choose,
  closeSidebar,
  drag,
  dragOnto,
  DragPayload,
  entries,
  eventually,
  menuGone,
  openSidebar,
  order,
  project,
  projectHeader,
  rightClick,
  titled,
  typeKey,
} from './sidebarRig';

const web = project('web');
const api = project('api');

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
});

afterEach(() => {
  closeSidebar();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function twoProjects() {
  return { workspaces: [web, api], sessions: [chat('Fix login', web), chat('Add cache', api)] };
}

const everything = ['web', 'Fix login', 'api', 'Add cache'];

async function viewMenu(): Promise<HTMLElement> {
  screen.getByLabel('List options').click();
  await settle();
  return screen.getByRole('menu');
}

function ticked(menu: HTMLElement): string[] {
  return within(menu)
    .getAllByRole('menuitem')
    .filter((item) => item.querySelector('[data-icon="check"]') !== null)
    .map((item) => (item.textContent ?? '').trim());
}

describe('folding projects', () => {
  it('hides the sessions of a folded project and keeps it folded the next time', async () => {
    const scene = twoProjects();
    await openSidebar(scene);
    expect(order(everything)).toEqual(everything);

    titled('web').click();
    await settle();
    expect(order(everything)).toEqual(['web', 'api', 'Add cache']);

    cleanup();
    await openSidebar(scene);
    expect(order(everything)).toEqual(['web', 'api', 'Add cache']);
    titled('web').click();
    await settle();
    expect(order(everything)).toEqual(everything);

    cleanup();
    await openSidebar(scene);
    expect(order(everything)).toEqual(everything);
  });

  it('folds and unfolds all projects with one button', async () => {
    const scene = twoProjects();
    await openSidebar(scene);

    screen.getByLabel('Collapse all projects').click();
    await settle();
    expect(order(everything)).toEqual(['web', 'api']);
    expect(screen.queryAllByLabel('Collapse all projects')).toEqual([]);

    titled('api').click();
    await settle();
    expect(order(everything)).toEqual(['web', 'api', 'Add cache']);
    screen.getByLabel('Collapse all projects').click();
    await settle();

    cleanup();
    await openSidebar(scene);
    expect(order(everything)).toEqual(['web', 'api']);
    screen.getByLabel('Expand all projects').click();
    await settle();
    expect(order(everything)).toEqual(everything);
    cleanup();
    await openSidebar(scene);
    expect(order(everything)).toEqual(everything);
  });

  it('opens the folded section again when all projects are folded or unfolded', async () => {
    await openSidebar(twoProjects());
    for (const [action, listed] of [['Collapse all projects', ['web', 'api']], ['Expand all projects', everything]] as const) {
      screen.getByRole('button', { name: 'Collapse projects' }).click();
      await settle();
      expect(order(everything)).toEqual([]);
      screen.getByLabel(action).click();
      await settle();
      expect(order(everything)).toEqual(listed);
    }
  });

  it('folds the whole section, remembers it, and opens it again when another view is chosen', async () => {
    const scene = twoProjects();
    await openSidebar(scene);
    screen.getByRole('button', { name: 'Collapse projects' }).click();
    await settle();
    expect(order(everything)).toEqual([]);

    cleanup();
    await openSidebar(scene);
    expect(order(everything)).toEqual([]);
    expect(screen.getByRole('button', { name: 'Expand projects' }).getAttribute('aria-expanded')).toBe('false');

    await choose(await viewMenu(), 'Flat list');
    expect(order(['Fix login', 'Add cache'])).toEqual(['Fix login', 'Add cache']);
    expect(screen.getByRole('button', { name: 'Collapse sessions' }).getAttribute('aria-expanded')).toBe('true');
  });
});

describe('longer lists', () => {
  function answer(sessions: AppSession[], nextPageToken: string | null) {
    return { items: sessions, hasMore: nextPageToken !== null, nextPageToken, total: sessions.length };
  }

  function sixAndMore() {
    const listed = Array.from({ length: 5 }, (_, index) => chat(`Recent ${index}`, web));
    const older = Array.from({ length: 5 }, (_, index) => chat(`Older ${index}`, web));
    return { listed, older, names: [...listed, ...older].map((session) => session.title) };
  }

  it('fetches older sessions of a project on demand and folds them away again', async () => {
    const { listed, older, names } = sixAndMore();
    const answers: Array<() => void> = [];
    const listSessions = vi.fn<KimiWebApi['listSessions']>(async (input) => {
      if (input?.workspaceId === undefined) return { items: listed, hasMore: false, nextPageToken: null, total: 5 };
      await new Promise<void>((resolve) => { answers.push(resolve); });
      return { items: older, hasMore: false, nextPageToken: null, total: 10 };
    });
    await openSidebar({ workspaces: [web], sessions: listed, totals: { [web.id]: 10 }, api: { listSessions } });
    expect(order(names)).toEqual(names.slice(0, 5));
    listSessions.mockClear();

    screen.getByRole('button', { name: 'Show more' }).click();
    await settle();
    expect(listSessions.mock.calls).toEqual([
      [{ workspaceId: web.id, pageSize: 5, beforeId: listed[4]!.id, hasPrompt: true }],
    ]);
    const loadingMore = screen.getByRole('button', { name: 'Show more' }) as HTMLButtonElement;
    expect(loadingMore.disabled).toBe(true);
    expect(loadingMore.getAttribute('aria-busy')).toBe('true');
    answers[0]!();
    await eventually(() => expect(order(names)).toEqual(names));
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();

    screen.getByRole('button', { name: 'Show less' }).click();
    await settle();
    expect(order(names)).toEqual(names.slice(0, 5));
    expect(screen.queryByRole('button', { name: 'Show less' })).toBeNull();
    screen.getByRole('button', { name: 'Show more' }).click();
    await settle();
    expect(order(names)).toEqual(names);
    expect(listSessions).toHaveBeenCalledTimes(1);
  });

  it('shows more of one project and leaves the others as they are', async () => {
    const chatsOf = (workspace: typeof web, count: number) => Array.from({ length: count }, (_, at) => chat(`${workspace.name} ${at}`, workspace));
    const all = { [web.id]: chatsOf(web, 7), [api.id]: chatsOf(api, 12) };
    const listSessions = vi.fn<KimiWebApi['listSessions']>(async (input) => {
      const own = all[input?.workspaceId ?? ''] ?? [];
      const from = own.findIndex((session) => session.id === input?.beforeId) + 1;
      return { items: own.slice(from, from + 5), hasMore: from + 5 < own.length, nextPageToken: null, total: own.length };
    });
    const names = Object.values(all).flat().map((session) => session.title);
    async function click(index: number, name: string): Promise<number[]> {
      screen.getAllByRole('button', { name })[index]!.click();
      await settle();
      return ['web', 'api'].map((project) => order(names).filter((title) => title.startsWith(project)).length);
    }
    await openSidebar({
      workspaces: [web, api],
      sessions: Object.values(all).flatMap((own) => own.slice(0, 5)),
      totals: { [web.id]: 7, [api.id]: 12 },
      api: { listSessions },
    });
    listSessions.mockClear();

    expect(await click(1, 'Show more')).toEqual([5, 10]);
    expect(await click(1, 'Show more')).toEqual([5, 12]);
    expect(await click(0, 'Show more')).toEqual([7, 12]);
    expect(await click(0, 'Show less')).toEqual([5, 12]);
    expect(await click(0, 'Show more')).toEqual([7, 12]);
    expect(listSessions.mock.calls.map(([input]) => input?.workspaceId)).toEqual([api.id, api.id, web.id]);
  });

  it('keeps a session that needs attention in the flat list however old it is', async () => {
    const many = Array.from({ length: 53 }, (_, index) => chat(`Chat ${index}`, web, index === 51 ? { pendingInteraction: 'approval' } : {}));
    const names = many.map((session) => session.title);
    await openSidebar({
      workspaces: [web],
      sessions: many,
      api: { listSessionGroups: async () => ({ groups: [], hasMore: false, nextPageToken: null, total: 0 }) },
    });
    titled('web').click();
    await useSidebarSessionLists().ensureSidebarFlatSessions();
    expect(useSidebarSessionLists().sidebarFlatSessions.value.map((session) => session.title)).toEqual(names.slice(0, 52));
    expect(useSidebarSessionLists().sidebarFlatSessionsHasMore.value).toBe(true);
    useSidebarSessionLists().loadMoreSidebarFlatSessions();
    expect(useSidebarSessionLists().sidebarFlatSessions.value.map((session) => session.title)).toEqual(names);
    expect(useSidebarSessionLists().sidebarFlatSessionsHasMore.value).toBe(false);
  });

  it('asks for the next page when everything that was loaded is on screen', async () => {
    const pages: AppSession[][] = [];
    const page = (number: number): AppSession[] => {
      while (pages.length <= number) {
        const start = pages.length * 50;
        pages.push(Array.from({ length: 50 }, (_, index) => chat(`Chat ${start + index}`, web)));
      }
      return pages[number]!;
    };
    const listSessions = vi.fn<KimiWebApi['listSessions']>(async (input) => {
      if (input?.archived === true) return answer([], null);
      const number = Number(input?.pageToken ?? 0);
      return answer(page(number), String(number + 1));
    });
    const listSessionGroups = async () => ({ groups: [], hasMore: false, nextPageToken: null, total: 0 });
    await openSidebar({ workspaces: [web], sessions: page(0), api: { listSessions, listSessionGroups } });
    titled('web').click();
    await useSidebarSessionLists().ensureSidebarFlatSessions();
    const shown = useSidebarSessionLists().sidebarFlatSessions.value.length;
    listSessions.mockClear();

    useSidebarSessionLists().loadMoreSidebarFlatSessions();

    await eventually(() => expect(useSidebarSessionLists().sidebarFlatSessions.value).toHaveLength(shown + 50));
    expect(listSessions.mock.calls.map(([input]) => input?.pageToken)).toEqual([String(Math.ceil(shown / 50))]);
  });

  it('looks further when the newest sessions all belong to a pinned project', async () => {
    const pinned = chat('Pinned project chat', api);
    const other = chat('Other chat', web);
    const listSessions: KimiWebApi['listSessions'] = async (input) => {
      if (input?.archived === true) return answer([], null);
      return input?.pageToken === undefined ? answer([pinned], 'older') : answer([other], null);
    };
    const scene = { workspaces: [web, api], sessions: [pinned], pinnedProjects: [api.id], api: { listSessions } };
    await openSidebar(scene);
    await choose(await viewMenu(), 'Flat list');
    cleanup();
    const { reopen } = await openSidebar(scene);
    expect(order(['Other chat'])).toEqual([]);

    await reopen();

    await eventually(() => expect(order(['Pinned project chat', 'Other chat'])).toEqual(['Pinned project chat', 'Other chat']));
  });

  it('loads the next page of the flat list and of the finished sessions', async () => {
    const first = chat('First page', web);
    const second = chat('Second page', web);
    const doneFirst = chat('Finished one', web, { archived: true });
    const doneSecond = chat('Finished two', web, { archived: true });
    const answers: Array<() => void> = [];
    const listSessions = vi.fn<KimiWebApi['listSessions']>(async (input) => {
      const items = input?.archived === true ? [doneFirst, doneSecond] : [first, second];
      if (input?.pageToken === undefined) return { items: [items[0]!], hasMore: true, nextPageToken: 'next', total: 2 };
      await new Promise<void>((resolve) => { answers.push(resolve); });
      return { items: [items[1]!], hasMore: false, nextPageToken: null, total: 2 };
    });
    await openSidebar({ workspaces: [web], sessions: [first], tabs: true, api: { listSessions } });
    await choose(await viewMenu(), 'Flat list');
    await eventually(() => expect(answers).toHaveLength(1));
    const loadingFlat = screen.getByRole('button', { name: 'Load more' }) as HTMLButtonElement;
    expect(loadingFlat.disabled).toBe(true);
    expect(loadingFlat.getAttribute('aria-busy')).toBe('true');
    answers.shift()!();
    await eventually(() => expect(order(['First page', 'Second page'])).toEqual(['First page', 'Second page']));
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();

    screen.getByRole('tab', { name: 'Done' }).click();
    await settle();
    expect(order(['Finished one', 'Finished two'])).toEqual(['Finished one']);
    listSessions.mockClear();
    screen.getByRole('button', { name: 'Load more' }).click();
    await settle();
    expect(listSessions.mock.calls.map(([input]) => input)).toEqual([
      { pageSize: 50, pageToken: 'next', include: 'git', archived: true },
    ]);
    const loadingDone = screen.getByRole('button', { name: 'Load more' }) as HTMLButtonElement;
    expect(loadingDone.disabled).toBe(true);
    expect(loadingDone.getAttribute('aria-busy')).toBe('true');
    answers.shift()!();
    await eventually(() => expect(order(['Finished one', 'Finished two'])).toEqual(['Finished one', 'Finished two']));
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });
});

describe('choosing how the list is arranged', () => {
  it('switches between projects and one flat list and remembers the choice', async () => {
    const scene = { workspaces: [web, api], sessions: [chat('Newest', web), chat('Middle', api), chat('Oldest', web)] };
    const names = ['Newest', 'Middle', 'Oldest'];
    await openSidebar(scene);
    expect(order(names)).toEqual(['Newest', 'Oldest', 'Middle']);
    expect(screen.getByRole('button', { name: 'Collapse projects' })).toBeTruthy();

    const menu = await viewMenu();
    expect(ticked(menu)).toEqual(['Group by project', 'Recent activity']);
    await choose(menu, 'Flat list');
    await menuGone();
    expect(order(names)).toEqual(names);
    expect(screen.queryAllByLabel('Collapse all projects')).toEqual([]);

    cleanup();
    await openSidebar(scene);
    expect(order(names)).toEqual(names);
    const again = await viewMenu();
    expect(ticked(again)).toEqual(['Flat list']);
    expect(entries(again)).not.toContain('Manual');
    await choose(again, 'Group by project');
    expect(order(names)).toEqual(['Newest', 'Oldest', 'Middle']);
  });

  it('lets projects be dragged into place only in manual order and remembers it', async () => {
    const docs = project('docs');
    const scene = {
      workspaces: [web, api, docs],
      sessions: [chat('Fix login', web), chat('Add cache', api), chat('Write guide', docs)],
    };
    const names = ['web', 'api', 'docs'];
    await openSidebar({ ...scene, projectOrder: names.map((name) => `ws-${name}`) });
    await dragOnto(projectHeader('docs'), projectHeader('web'), 'before');
    expect(order(names)).toEqual(names);
    expect(localStorage.getItem('kimi-web.workspace-order')).toBe(JSON.stringify(['ws-web', 'ws-api', 'ws-docs']));

    await choose(await viewMenu(), 'Manual');
    await menuGone();
    await dragOnto(projectHeader('docs'), projectHeader('web'), 'before');
    expect(order(names)).toEqual(['docs', 'web', 'api']);
    await dragOnto(projectHeader('docs'), projectHeader('api'), 'after');
    expect(order(names)).toEqual(['web', 'api', 'docs']);
    await dragOnto(projectHeader('api'), projectHeader('docs'), 'after');
    await dragOnto(projectHeader('web'), projectHeader('web'), 'after');
    expect(order(names)).toEqual(['web', 'docs', 'api']);
    expect(localStorage.getItem('kimi-web.workspace-order')).toBe(JSON.stringify(['ws-web', 'ws-docs', 'ws-api']));

    const menu = await viewMenu();
    expect(ticked(menu)).toEqual(['Group by project', 'Manual']);
    await choose(menu, 'Recent activity');
    expect(order(names)).toEqual(names);
  });
});

describe('the menu of a project', () => {
  async function options(name: string): Promise<HTMLElement> {
    buttonNear(name, 'Options').click();
    await settle();
    return screen.getByRole('menu');
  }

  it('hands the chosen project to the edit and remove dialogs', async () => {
    const { emitted } = await openSidebar(twoProjects());

    const menu = await options('api');
    expect(entries(menu)).toEqual(['Pin', 'Copy path', 'Rename', 'Edit project', 'Remove project']);
    await choose(menu, 'Edit project');
    await menuGone();
    await choose(await rightClick(titled('api')), 'Remove project');
    await menuGone();

    expect(emitted).toEqual([
      ['editWorkspace', expect.objectContaining({ id: api.id, root: api.root })],
      ['deleteWorkspace', api.id],
    ]);
    expect(order(everything)).toEqual(everything);
  });

  it('closes with Escape, with a second click on its button, and moves to the project clicked next', async () => {
    const { emitted } = await openSidebar(twoProjects());
    await options('api');
    expect(buttonNear('api', 'Options').getAttribute('aria-expanded')).toBe('true');
    expect(buttonNear('web', 'Options').getAttribute('aria-expanded')).toBe('false');
    press(document.body, 'Escape');
    await menuGone();
    expect(buttonNear('api', 'Options').getAttribute('aria-expanded')).toBe('false');

    await options('api');
    buttonNear('api', 'Options').click();
    await menuGone();
    expect(emitted).toEqual([]);

    await options('api');
    await choose(await options('web'), 'Remove project');
    expect(emitted).toEqual([['deleteWorkspace', web.id]]);
  });

  it('copies the folder of the project', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { clipboard: { writeText }, userAgent: navigator.userAgent });
    await openSidebar(twoProjects());

    await choose(await options('api'), 'Copy path');

    expect(writeText.mock.calls).toEqual([[api.root]]);
  });

  describe('renaming the project in place', () => {
    const updateWorkspace = vi.fn<KimiWebApi['updateWorkspace']>();

    beforeEach(() => {
      updateWorkspace.mockReset().mockImplementation(async (id, input) => ({ ...api, id, ...input }) as never);
    });

    async function field(name = 'api'): Promise<HTMLInputElement> {
      await choose(await options(name), 'Rename');
      return screen.getByRole('textbox') as HTMLInputElement;
    }

    it('keeps the old name after Escape, for an empty name and for the same name', async () => {
      await openSidebar({ ...twoProjects(), api: { updateWorkspace } });
      const first = await field();
      expect(first.value).toBe('api');
      expect(document.activeElement).toBe(first);
      first.click();
      await settle();
      expect(order(['Add cache'])).toEqual(['Add cache']);
      typeInto(first, 'gateway');
      await typeKey('Enter', { isComposing: true });
      await typeKey('Escape', { isComposing: true });
      expect(screen.getByRole('textbox')).toBe(first);
      await typeKey('Escape');
      expect(screen.queryByRole('textbox')).toBeNull();

      await menuGone();
      expect((await field()).value).toBe('api');
      typeInto(screen.getByRole('textbox') as HTMLInputElement, '   ');
      await typeKey('Enter');
      await menuGone();
      await field();
      await typeKey('Enter');
      expect(updateWorkspace).not.toHaveBeenCalled();
      expect(order(everything)).toEqual(everything);
    });

    it('saves the new name with Enter or by leaving the field', async () => {
      await openSidebar({ ...twoProjects(), api: { updateWorkspace } });
      typeInto(await field(), ' gateway ');
      await typeKey('Enter');
      await eventually(() => expect(order(['web', 'gateway', 'api'])).toEqual(['web', 'gateway']));
      await menuGone();
      const again = await field('gateway');
      typeInto(again, 'edge');
      again.blur();
      await eventually(() => expect(order(['web', 'gateway', 'edge'])).toEqual(['web', 'edge']));
      expect(updateWorkspace.mock.calls).toEqual([
        [api.id, { name: 'gateway' }],
        [api.id, { name: 'edge' }],
      ]);
    });
  });

  it('starts sessions in the right project and asks for a new project', async () => {
    const { emitted } = await openSidebar(twoProjects());

    buttonNear('api', 'New session in this project').click();
    screen.getByLabel('New Project').click();
    titled('Add cache').click();
    await settle();

    expect(emitted.map(([name, value]) => [name, name === 'addWorkspace' ? undefined : value])).toEqual([
      ['createInWorkspace', api.id],
      ['addWorkspace', undefined],
      ['select', { sessionId: expect.stringMatching(/^chat-/), source: 'sidebar' }],
    ]);
    expect(order(everything)).toEqual(everything);
  });

  it.each([
    ['there is no project', { workspaces: [] }, 'No project'],
    ['a project has no session', { workspaces: [web] }, 'No conversations yet'],
  ])('says so when %s', async (_case, scene, text) => {
    await openSidebar(scene);
    expect(screen.getByText(text)).toBeTruthy();
  });
});

describe('the pinned section', () => {
  const names = ['Pinned', 'Projects', 'First', 'Second', 'Third'];

  function threeChats() {
    const first = chat('First', web);
    const second = chat('Second', web);
    const third = chat('Third', api);
    return { first, second, third, scene: { workspaces: [web, api], sessions: [first, second, third] } };
  }

  it.each([
    ['its button', async (name: string, action: string) => { buttonNear(name, action).click(); await settle(); }],
    ['its menu', async (name: string, action: string) => choose(await rightClick(titled(name)), action)],
  ])('takes a session from %s, keeps it for the next start and gives it back', async (_case, use) => {
    const { scene } = threeChats();
    await openSidebar(scene);
    expect(order(names)).toEqual(['Projects', 'First', 'Second', 'Third']);

    await use('Second', 'Pin');
    await menuGone();
    expect(order(names)).toEqual(['Pinned', 'Second', 'Projects', 'First', 'Third']);
    const kept = JSON.parse(localStorage.getItem('kimi-web.pinned-sessions')!) as string[];
    expect(kept).toEqual([scene.sessions[1]!.id]);

    await use('Second', 'Unpin');
    await menuGone();
    expect(order(names)).toEqual(['Projects', 'First', 'Second', 'Third']);
  });

  it('opens again when something is pinned while it is folded', async () => {
    const { first, scene } = threeChats();
    await openSidebar({ ...scene, pinnedSessions: [first.id] });
    screen.getByRole('button', { name: 'Collapse pinned' }).click();
    await settle();
    expect(order(names)).toEqual(['Pinned', 'Projects', 'Second', 'Third']);
    cleanup();
    await openSidebar({ ...scene, pinnedSessions: [first.id] });
    expect(order(names)).toEqual(['Pinned', 'Projects', 'Second', 'Third']);

    buttonNear('api', 'Options').click();
    await settle();
    await choose(screen.getByRole('menu'), 'Pin');
    await menuGone();

    expect(order([...names, 'web', 'api'])).toEqual(['Pinned', 'First', 'api', 'Third', 'Projects', 'web', 'Second']);
    buttonNear('api', 'Options').click();
    await settle();
    expect(entries(screen.getByRole('menu'))[0]).toBe('Unpin');
    await choose(screen.getByRole('menu'), 'Unpin');
    await menuGone();
    expect(order([...names, 'web', 'api'])).toEqual(['Pinned', 'First', 'Projects', 'web', 'Second', 'api', 'Third']);

    screen.getByRole('button', { name: 'Collapse pinned' }).click();
    await settle();
    expect(order(names)).toEqual(['Pinned', 'Projects', 'Second', 'Third']);
    buttonNear('Third', 'Pin').click();
    await settle();
    expect(order(names).slice(0, 3).toSorted()).toEqual(['First', 'Pinned', 'Third']);
  });

  it('opens again when something is dropped on it while it is folded', async () => {
    const { first, scene } = threeChats();
    await openSidebar({ ...scene, pinnedSessions: [first.id] });
    screen.getByRole('button', { name: 'Collapse pinned' }).click();
    await settle();
    await dragOnto(titled('Second').closest('[draggable="true"]')!, titled('Pinned'), 'after');
    expect(order(names).slice(0, 3).toSorted()).toEqual(['First', 'Pinned', 'Second']);

    screen.getByRole('button', { name: 'Collapse pinned' }).click();
    await settle();
    await dragOnto(projectHeader('api'), titled('Pinned'), 'after');
    expect(order([...names, 'api']).slice(0, 5).toSorted()).toEqual(['First', 'Pinned', 'Second', 'Third', 'api']);
  });

  it('is arranged by dragging and gives sessions back when they are dragged out', async () => {
    const { first, second, third, scene } = threeChats();
    await openSidebar({ ...scene, pinnedSessions: [first.id, second.id] });
    function row(name: string): Element {
      return titled(name).closest('[draggable="true"]')!;
    }
    expect(order(names)).toEqual(['Pinned', 'First', 'Second', 'Projects', 'Third']);

    await dragOnto(row('Second'), row('First'), 'before');
    expect(order(names)).toEqual(['Pinned', 'Second', 'First', 'Projects', 'Third']);
    await dragOnto(row('Third'), row('First'), 'before');
    expect(order(names)).toEqual(['Pinned', 'Second', 'Third', 'First', 'Projects']);
    await dragOnto(projectHeader('api'), row('Second'), 'before');
    expect(order([...names, 'web', 'api'])).toEqual(['Pinned', 'api', 'Second', 'Third', 'First', 'Projects', 'web']);
    expect(third.workspaceId).toBe(api.id);

    await dragOnto(row('First'), projectHeader('web'), 'after');
    expect(order([...names, 'web', 'api'])).toEqual(['Pinned', 'api', 'Second', 'Third', 'Projects', 'web', 'First']);
  });

  it('stays as it is when something is dropped where it already was', async () => {
    const { first, scene } = threeChats();
    await openSidebar({ ...scene, pinnedSessions: [first.id], pinnedProjects: [api.id] });
    const shown = ['Pinned', 'First', 'api', 'Third', 'Projects', 'web', 'Second'];
    const row = (): Element => titled('First').closest('[draggable="true"]')!;
    await dragOnto(row(), projectHeader('api'), 'before');
    expect(order(shown)).toEqual(shown);
    await dragOnto(row(), projectHeader('api'), 'before');
    expect(order(shown)).toEqual(shown);
    await dragOnto(projectHeader('api'), projectHeader('api'), 'after');
    expect(order(shown)).toEqual(shown);
  });

  it('keeps its order when a pinned session was deleted elsewhere', async () => {
    const { first, scene } = threeChats();
    const getSession: KimiWebApi['getSession'] = async (id) => {
      if (id === first.id) return first;
      throw new DaemonApiError({ code: 40401, msg: 'session does not exist', requestId: 'req-1', details: undefined });
    };
    await openSidebar({
      ...scene,
      pinnedSessions: [first.id, 'chat-gone'],
      pinnedProjects: [api.id],
      pinnedOrder: [`session:${first.id}`, `ws:${api.id}`, 'session:chat-gone'],
      api: { getSession },
    });

    await eventually(() => expect(JSON.parse(localStorage.getItem('kimi-web.pinned-sessions')!)).toEqual([first.id]));
    await settle();
    expect(order(['Pinned', 'First', 'api', 'Third', 'Projects'])).toEqual(['Pinned', 'First', 'api', 'Third', 'Projects']);
  });

  it('puts what is dropped on its title first', async () => {
    const { first, second, scene } = threeChats();
    await openSidebar({ ...scene, pinnedSessions: [first.id, second.id] });
    buttonNear('api', 'Options').click();
    await settle();
    await choose(screen.getByRole('menu'), 'Pin');
    await menuGone();
    expect(order(['First', 'Second', 'api'])).toEqual(['First', 'Second', 'api']);

    await dragOnto(projectHeader('api'), titled('Pinned'), 'after');
    expect(order(['First', 'Second', 'api'])).toEqual(['api', 'First', 'Second']);
    await dragOnto(titled('Second').closest('[draggable="true"]')!, titled('Pinned'), 'after');
    expect(order(['First', 'Second', 'api'])).toEqual(['Second', 'api', 'First']);
  });

  it('forgets a drag that was given up or that took the session out', async () => {
    const { first, scene } = threeChats();
    await openSidebar({ ...scene, pinnedSessions: [first.id] });
    const row = (name: string): Element => titled(name).closest('[draggable="true"]')!;
    const dimmed = (name: string): boolean => row(name).classList.contains('dragging');
    const payload = new DragPayload();
    await drag('dragstart', row('First'), payload);
    expect(dimmed('First')).toBe(true);
    await drag('dragend', row('First'), payload);
    expect(dimmed('First')).toBe(false);
    await dragOnto(row('Third'), row('First'), 'before');
    expect(order(names)).toEqual(['Pinned', 'Third', 'First', 'Projects', 'Second']);

    await drag('dragstart', row('First'), payload);
    await drag('dragover', projectHeader('web'), payload);
    await drag('drop', projectHeader('web'), payload);
    expect(order(names)).toEqual(['Pinned', 'Third', 'Projects', 'First', 'Second']);
    buttonNear('First', 'Pin').click();
    await settle();
    expect(order(names)).toEqual(['Pinned', 'Third', 'First', 'Projects', 'Second']);
    expect(dimmed('First')).toBe(false);
  });

  it('gives a session back when it is dragged into the flat list', async () => {
    const { first, scene } = threeChats();
    await openSidebar({ ...scene, pinnedSessions: [first.id] });
    await choose(await viewMenu(), 'Flat list');
    await menuGone();
    const names = ['Pinned', 'sessions', 'First', 'Second', 'Third'];
    expect(order(names)).toEqual(['Pinned', 'First', 'sessions', 'Second', 'Third']);

    await dragOnto(titled('First').closest('[draggable="true"]')!, titled('Third'), 'after');

    expect(order(names)).toEqual(['sessions', 'First', 'Second', 'Third']);
  });

  it('shows the project next to each pinned session when asked to and remembers it', async () => {
    const { first, scene } = threeChats();
    await openSidebar({ ...scene, pinnedSessions: [first.id] });
    async function pinnedMenu(): Promise<HTMLElement> {
      screen.getByLabel('Pinned options').click();
      await settle();
      return screen.getByRole('menu');
    }
    function chosen(menu: HTMLElement): string[] {
      return within(menu)
        .getAllByRole('menuitemradio')
        .filter((item) => item.getAttribute('aria-checked') === 'true')
        .map((item) => (item.textContent ?? '').trim());
    }
    expect(order(['web'])).toEqual(['web']);

    const menu = await pinnedMenu();
    expect(chosen(menu)).toEqual(['Compact']);
    screen.getByLabel('Pinned options').click();
    await menuGone();
    within(await pinnedMenu()).getByRole('menuitemradio', { name: 'Show project' }).click();
    await menuGone();
    expect(order(['Pinned', 'web', 'Projects'])).toEqual(['Pinned', 'web', 'Projects', 'web']);

    cleanup();
    await openSidebar({ ...scene, pinnedSessions: [first.id] });
    expect(order(['Pinned', 'web', 'Projects'])).toEqual(['Pinned', 'web', 'Projects', 'web']);
    const again = await rightClick(titled('Pinned'));
    expect(chosen(again)).toEqual(['Show project']);
    within(again).getByRole('menuitemradio', { name: 'Compact' }).click();
    await menuGone();
    expect(order(['Pinned', 'web', 'Projects'])).toEqual(['Pinned', 'Projects', 'web']);

    expect(entries(await rightClick(titled('First')))).toContain('Unpin');
  });
});

describe('resting the pointer on a project', () => {
  function hover(target: Element, type: 'mouseenter' | 'mouseleave'): void {
    target.dispatchEvent(new MouseEvent(type));
  }

  function card(): HTMLElement | null {
    return screen.queryByRole('dialog');
  }

  it('shows its folders after a moment in the desktop app and hides them when the pointer leaves', async () => {
    vi.stubGlobal('kimiDesktop', { getPathForFile: () => '', getUpdateStatus: async () => ({ state: 'idle' }), onUpdateStatus: () => () => {} });
    await openSidebar({ ...twoProjects(), workspaces: [web, project('api', { additionalDirs: ['/code/shared'] })] });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const apiHeader = projectHeader('api');

    hover(projectHeader('web'), 'mouseenter');
    await vi.advanceTimersByTimeAsync(400);
    hover(projectHeader('web'), 'mouseleave');
    hover(apiHeader, 'mouseenter');
    await vi.advanceTimersByTimeAsync(400);
    expect(card()).toBeNull();
    await vi.advanceTimersByTimeAsync(100);
    expect(card()!.getAttribute('aria-label')).toBe('api');
    expect(order(['/code/api', '/code/shared', '/code/web'])).toEqual(['/code/api', '/code/shared']);

    hover(apiHeader, 'mouseleave');
    hover(card()!, 'mouseenter');
    await vi.advanceTimersByTimeAsync(400);
    await animationsDone();
    expect(card()).not.toBeNull();
    hover(card()!, 'mouseleave');
    await vi.advanceTimersByTimeAsync(400);
    expect(card()).toBeNull();

    hover(apiHeader, 'mouseenter');
    await vi.advanceTimersByTimeAsync(500);
    apiHeader.click();
    await settle();
    expect(card()).toBeNull();

    hover(apiHeader, 'mouseenter');
    await vi.advanceTimersByTimeAsync(500);
    expect(card()).not.toBeNull();
    hover(apiHeader, 'mouseleave');
    await vi.advanceTimersByTimeAsync(400);
    expect(card()).toBeNull();

    hover(apiHeader, 'mouseenter');
    await vi.advanceTimersByTimeAsync(500);
    expect(card()).not.toBeNull();
    const payload = new DragPayload();
    await drag('dragstart', apiHeader, payload);
    await vi.advanceTimersByTimeAsync(400);
    expect(card()).toBeNull();
    await drag('dragend', apiHeader, payload);
    hover(apiHeader, 'mouseenter');
    await vi.advanceTimersByTimeAsync(500);
    expect(card()).not.toBeNull();
    hover(apiHeader, 'mouseleave');
    await vi.advanceTimersByTimeAsync(400);

    buttonNear('web', 'Options').click();
    await settle();
    hover(apiHeader, 'mouseenter');
    await vi.advanceTimersByTimeAsync(500);
    expect(card()).toBeNull();
  });

  it('shows nothing on the Web page', async () => {
    await openSidebar(twoProjects());
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    hover(projectHeader('web'), 'mouseenter');
    await vi.advanceTimersByTimeAsync(1000);
    expect(card()).toBeNull();
  });
});
