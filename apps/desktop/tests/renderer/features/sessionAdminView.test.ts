// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h } from 'vue';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { startKimiClient } from '../../../src/renderer/client/client/startKimiClient';
import { useSessionAdmin, useSessionRoute } from '../../../src/renderer/client/composables';
import { sessionShellStore, warningsStore, workspacesStore } from '../../../src/renderer/client/stores';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { appSession, appWorkspace } from '../../../src/renderer/client/testing/worktreeFixtures';
import { DaemonApiError, type AppSession, type KimiWebApi } from '../../../src/renderer/core/api';
import AppToasts from '../../../src/renderer/features/AppToasts.vue';
import WorkspaceRecentSessions from '../../../src/renderer/features/chat/WorkspaceRecentSessions.vue';
import SessionAdminView from '../../../src/renderer/features/admin/SessionAdminView.vue';
import { cleanup, containing, msg, pointerDown, press, queryAllByText, render, screen, settle, typeInto, within } from './helpers/dom';

const projects = ['web', 'api', 'docs', 'tools'].map((name) => appWorkspace(`ws-${name}`, { name, root: `/code/${name}` }));
const open = appSession({ id: 'open-1', title: 'Fix login', workspaceId: 'ws-web' });
const done = appSession({ id: 'done-1', title: 'Old cache', workspaceId: 'ws-api', archived: true });

let rows: AppSession[];
let total: number;
let listSessions: ReturnType<typeof vi.fn<KimiWebApi['listSessions']>>;
let listSessionIds: ReturnType<typeof vi.fn<KimiWebApi['listSessionIds']>>;
let emitted: Array<[string, unknown]>;

function showPage(): void {
  render({
    setup: () => () => [
      h(SessionAdminView, {
        batchRunning: null,
        onArchiveSessions: (ids: string[]) => { emitted.push(['archive', ids]); },
        onRestoreSessions: (ids: string[]) => { emitted.push(['restore', ids]); },
      }),
      h(AppToasts),
    ],
  });
}

async function openPage(): Promise<void> {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: new Date(2026, 2, 10, 12) });
  rows = [open, done];
  total = 2;
  emitted = [];
  listSessions = vi.fn<KimiWebApi['listSessions']>(async () => ({ items: rows, hasMore: false, nextPageToken: null, total }));
  listSessionIds = vi.fn<KimiWebApi['listSessionIds']>();
  initClientApi(createFakeKimiWebApi({ listSessions, listSessionIds }));
  setKimiClientDeps({ t: msg });
  startKimiClient();
  warningsStore().setWarnings([]);
  workspacesStore().workspaces = projects;
  workspacesStore().storedActiveWorkspaceId = null;
  showPage();
  screen.getByRole('button', { name: 'Reset' }).click();
  await settle();
  listSessions.mockClear();
}

afterEach(() => {
  useSessionAdmin().clearSelection();
  useSessionAdmin().setPageSize(20);
  useSessionRoute().closeSessionAdmin();
  cleanup();
  resetClientApi();
  vi.useRealTimers();
});

function eventually(check: () => void): Promise<void> {
  return vi.waitFor(check, { interval: 5, timeout: 4000 });
}

async function click(name: string): Promise<void> {
  screen.getByRole('button', { name }).click();
  await settle();
}

async function pick(filter: string, option: string): Promise<void> {
  await click(filter);
  within(screen.getByRole('menu')).getByRole('menuitem', { name: option }).click();
  await eventually(() => expect(screen.queryByRole('menu')).toBeNull());
}

async function openProjects(): Promise<HTMLElement> {
  await click('Project');
  return screen.getByRole('dialog');
}

function projectFilter(): string {
  return screen.getByLabel('Project').textContent!.trim();
}

function filters(): string[] {
  return ['Project', 'Status', 'Updated'].map((name) => screen.getByLabel(name).textContent!.trim());
}

function ticked(): string[] {
  return within(screen.getByRole('menu'))
    .getAllByRole('menuitem')
    .filter((item) => item.querySelector('[data-icon="check"]') !== null)
    .map((item) => item.textContent!.trim());
}

function asked(): Array<Record<string, unknown>> {
  return listSessions.mock.calls.map(([input]) => input as Record<string, unknown>);
}

describe('filtering in the session management page', () => {
  beforeEach(openPage);

  it('asks only after Query, for the chosen projects, status and age', async () => {
    const menu = await openProjects();
    within(menu).getByRole('button', { name: 'docs' }).click();
    await settle();
    within(menu).getByRole('button', { name: 'web' }).click();
    press(document.body, 'Escape');
    await eventually(() => expect(screen.queryByRole('dialog')).toBeNull());
    await pick('Status', 'Done');
    await pick('Updated', '7 days ago');
    expect(screen.getByLabel('Status').textContent).toContain('Done');
    expect(screen.getByLabel('Updated').textContent).toContain('7 days ago');
    expect(listSessions).not.toHaveBeenCalled();

    await click('Query');

    expect(asked()).toEqual([{
      workspaceIds: ['ws-web', 'ws-docs'],
      archived: true,
      excludeProjectChats: true,
      updatedAfter: undefined,
      updatedBefore: new Date(2026, 2, 3, 23, 59, 59, 999).toISOString(),
      sort: 'updated_at_desc',
      page: 1,
      pageSize: 20,
    }]);

    listSessions.mockClear();
    await click('Reset');
    expect(projectFilter()).toBe('All projects');
    expect(screen.getByLabel('Status').textContent).toContain('All statuses');
    expect(screen.getByLabel('Updated').textContent).toContain('Any time');
    expect(asked()).toEqual([expect.objectContaining({ workspaceIds: undefined, archived: 'all', updatedBefore: undefined })]);
  });

  it('applies the filters with Enter, but not while a menu is open', async () => {
    await pick('Status', 'Open');
    await click('Status');
    press(screen.getByLabel('Status'), 'Enter');
    await settle();
    expect(listSessions).not.toHaveBeenCalled();
    screen.getByLabel('Status').click();
    await eventually(() => expect(screen.queryByRole('menu')).toBeNull());

    press(screen.getByLabel('Status'), 'Enter');
    await settle();
    expect(asked()).toEqual([expect.objectContaining({ archived: false })]);
  });

  it.each([
    ['Project', 'dialog', () => within(screen.getByRole('dialog')).getByRole('textbox')],
    ['Status', 'menu', () => screen.getByLabel('Status')],
    ['Updated', 'menu', () => screen.getByLabel('Updated')],
  ])('waits with the query while the menu "%s" is open and closes it with a click elsewhere', async (name, role, focused) => {
    await click(name);
    press(focused(), 'Enter');
    await settle();
    expect(listSessions).not.toHaveBeenCalled();

    pointerDown(within(screen.getByRole(role)).getAllByRole(role === 'dialog' ? 'button' : 'menuitem')[0]!);
    await settle();
    expect(screen.getByLabel(name).className).toContain('is-open');
    pointerDown(document.body);
    await eventually(() => expect(screen.queryByRole(role)).toBeNull());
    expect(screen.getByLabel(name).className).not.toContain('is-open');

    press(screen.getByLabel('Status'), 'Enter');
    await settle();
    expect(listSessions).toHaveBeenCalledTimes(1);
  });

  it('starts with every session of one project when it is opened from the recent sessions of that project', async () => {
    await pick('Status', 'Done');
    await pick('Updated', '3 days ago');
    await click('Query');
    listSessions.mockClear();
    workspacesStore().storedActiveWorkspaceId = 'ws-api';
    render(WorkspaceRecentSessions, { sessions: [] });

    await click('View more');

    expect(asked()).toEqual([expect.objectContaining({ workspaceIds: ['ws-api'], archived: 'all', updatedBefore: undefined, page: 1 })]);
    expect(filters()).toEqual(['api', 'All statuses', 'Any time']);
  });

  it('finds, picks and drops projects in the project menu', async () => {
    const menu = await openProjects();
    const search = within(menu).getByRole('textbox') as HTMLInputElement;
    expect(search.placeholder).toBe('Search projects');
    expect(document.activeElement).toBe(search);
    typeInto(search, ' DO ');
    await settle();
    expect([...menu.querySelectorAll('.ui-menu-item')].map((item) => item.textContent!.trim())).toEqual(['Select all', 'docs']);
    typeInto(search, 'nothing');
    await settle();
    expect(within(menu).getByText('No matching projects')).toBeTruthy();
    typeInto(search, '');
    await settle();

    within(menu).getByRole('button', { name: 'Select all' }).click();
    await settle();
    expect(screen.queryAllByLabel(/^Remove /).map((item) => item.getAttribute('aria-label'))).toEqual(['Remove web', 'Remove api']);
    expect(projectFilter()).toContain('+2');
    within(menu).getByRole('button', { name: 'tools' }).click();
    await settle();
    expect(projectFilter()).toContain('+1');
    within(menu).getByRole('button', { name: 'Select all' }).click();
    await settle();
    expect(projectFilter()).toContain('+2');
    within(menu).getByRole('button', { name: 'Select all' }).click();
    await settle();
    expect(projectFilter()).toBe('All projects');

    within(menu).getByRole('button', { name: 'api' }).click();
    await settle();
    within(menu).getByRole('button', { name: 'web' }).click();
    press(document.body, 'Escape');
    await eventually(() => expect(screen.queryByRole('dialog')).toBeNull());
    screen.getByLabel('Remove web').click();
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    await click('Query');
    expect(asked()).toEqual([expect.objectContaining({ workspaceIds: ['ws-api'] })]);
  });

  it.each(['Enter', ' '])('opens the project menu with the key "%s" and starts with an empty search', async (key) => {
    const trigger = screen.getByLabel('Project');
    press(trigger, key);
    await settle();
    typeInto(within(screen.getByRole('dialog')).getByRole('textbox') as HTMLInputElement, 'web');
    press(document.body, 'Escape');
    await eventually(() => expect(screen.queryByRole('dialog')).toBeNull());
    press(trigger, key);
    await settle();
    expect((within(screen.getByRole('dialog')).getByRole('textbox') as HTMLInputElement).value).toBe('');
    expect(listSessions).not.toHaveBeenCalled();
  });

  it('forgets choices that were never applied when the page is opened again', async () => {
    useSessionAdmin().openSessionAdmin();
    within(await openProjects()).getByRole('button', { name: 'docs' }).click();
    press(document.body, 'Escape');
    await eventually(() => expect(screen.queryByRole('dialog')).toBeNull());
    await pick('Status', 'Done');
    await pick('Updated', '30 days ago');
    await click('Query');
    expect(asked()).toEqual([expect.objectContaining({ updatedBefore: new Date(2026, 1, 8, 23, 59, 59, 999).toISOString() })]);
    await pick('Status', 'Open');
    await pick('Updated', '3 days ago');
    await click('Remove docs');

    await click('Back');
    expect(sessionShellStore().mainView).toBe('chat');
    useSessionAdmin().openSessionAdmin();
    await settle();
    expect(filters()).toEqual(['docs', 'Done', '30 days ago']);

    cleanup();
    showPage();
    await settle();
    expect(filters()).toEqual(['docs', 'Done', '30 days ago']);

    await pick('Updated', '3 days ago');
    await click('Query');
    expect(asked().at(-1)).toMatchObject({ updatedBefore: new Date(2026, 2, 7, 23, 59, 59, 999).toISOString() });
    cleanup();
    showPage();
    await settle();
    expect(filters()).toEqual(['docs', 'Done', '3 days ago']);
    await click('Reset');
    cleanup();
    showPage();
    await settle();
    expect(filters()).toEqual(['All projects', 'All statuses', 'Any time']);
  });

  it.each([
    ['Status', ['All statuses', 'Open', 'Done']],
    ['Updated', ['Any time', '3 days ago', '7 days ago', '30 days ago']],
    ['20 / page', ['10 / page', '20 / page', '50 / page', '100 / page']],
  ])('offers every choice of the filter "%s" and shows the one in use', async (name, choices) => {
    const used = screen.getByLabel(name).textContent!.trim();
    await click(name);
    expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map((item) => item.textContent!.trim())).toEqual(choices);
    expect(choices).toContain(used);
    expect(ticked()).toEqual([used]);
  });

  it('says when nothing matches and keeps the list when a query fails', async () => {
    expect(screen.getByText('Fix login')).toBeTruthy();
    listSessions.mockRejectedValueOnce(new DaemonApiError({ code: 50001, msg: 'index is busy', requestId: 'r', details: undefined }));
    await click('Query');
    expect(screen.getByText(containing('index is busy'))).toBeTruthy();
    expect(screen.getByText('Fix login')).toBeTruthy();

    rows = [];
    total = 0;
    await click('Query');
    expect(screen.queryByText('Fix login')).toBeNull();
    expect(screen.getByText('No sessions match the current filters')).toBeTruthy();
    expect(screen.getByText('0 total')).toBeTruthy();
    expect(screen.queryAllByLabel('Next page')).toEqual([]);

    let answer = (): void => {};
    listSessions.mockImplementationOnce(() => new Promise((resolve) => {
      answer = () => resolve({ items: [open], hasMore: false, nextPageToken: null, total: 1 });
    }));
    await click('Query');
    expect(screen.queryByText('No sessions match the current filters')).toBeNull();
    expect(screen.getByLabel(msg('admin.loading'))).toBeTruthy();
    answer();
    await settle();
    expect(screen.queryAllByLabel(msg('admin.loading'))).toEqual([]);
    expect(screen.getByText('Fix login')).toBeTruthy();
  });
});

describe('choosing sessions in the session management page', () => {
  beforeEach(openPage);

  function tick(name: string): Promise<void> {
    screen.getByRole('checkbox', { name }).click();
    return settle();
  }

  it('finishes the open ones and reopens the finished ones of a selection', async () => {
    await tick('open-1');
    expect(screen.getByText('1 selected')).toBeTruthy();
    const bar = within(screen.getByText('1 selected').parentElement!);
    expect((bar.getByRole('button', { name: 'Mark as open' }) as HTMLButtonElement).disabled).toBe(true);
    await tick('Select all on this page');
    expect(screen.getByText('2 selected')).toBeTruthy();
    bar.getByRole('button', { name: 'Mark as done' }).click();
    bar.getByRole('button', { name: 'Mark as open' }).click();
    expect(emitted).toEqual([['archive', ['open-1']], ['restore', ['done-1']]]);

    await tick('open-1');
    expect(screen.getByText('1 selected')).toBeTruthy();
    expect((bar.getByRole('button', { name: 'Mark as done' }) as HTMLButtonElement).disabled).toBe(true);
    await tick('done-1');
    expect(screen.queryByText(containing('selected'))).toBeNull();
  });

  it('extends the selection to every matching session and clears it', async () => {
    total = 3;
    let answer = (): void => {};
    listSessionIds.mockImplementation(() => new Promise((resolve) => {
      answer = () => resolve({
        items: [{ id: 'open-1', archived: false }, { id: 'done-1', archived: true }, { id: 'open-2', archived: false }],
        hasMore: false,
        nextPageToken: null,
      } as never);
    }));
    await pick('Status', 'All statuses');
    await click('Query');
    await tick('Select all on this page');

    await click('Select all 3 matching sessions');
    expect((screen.getByRole('button', { name: msg('admin.materializingAll') }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('2 selected')).toBeTruthy();
    answer();
    await settle();
    expect(listSessionIds).toHaveBeenCalledTimes(1);
    expect(screen.getByText('All 3 selected')).toBeTruthy();
    within(screen.getByText('All 3 selected').parentElement!).getByRole('button', { name: 'Mark as done' }).click();
    expect(emitted).toEqual([['archive', ['open-1', 'open-2']]]);

    await click('Clear selection');
    expect(screen.queryByText('All 3 selected')).toBeNull();
    expect(screen.queryAllByRole('checkbox').filter((box) => (box as HTMLInputElement).checked || box.getAttribute('aria-checked') === 'true')).toEqual([]);
  });
});

describe('paging in the session management page', () => {
  beforeEach(openPage);

  function pageAsked(): Array<[unknown, unknown]> {
    return asked().map((input) => [input['page'], input['pageSize']]);
  }

  function numbers(): string[] {
    return queryAllByText(document.body, /^(\d+|…)$/).map((item) => item.textContent!.trim());
  }

  async function wait(): Promise<void> {
    await vi.advanceTimersByTimeAsync(400);
    await settle();
  }

  it('moves by one, jumps to a number and starts over when the page size changes', async () => {
    total = 190;
    await click('Query');
    listSessions.mockClear();
    expect(screen.getByText('190 total')).toBeTruthy();
    expect((screen.getByLabel('Previous page') as HTMLButtonElement).disabled).toBe(true);

    await click('Next page');
    await wait();
    await click('10');
    await wait();
    expect((screen.getByLabel('Next page') as HTMLButtonElement).disabled).toBe(true);
    expect(numbers()).toEqual(['1', '…', '6', '7', '8', '9', '10']);
    await click('Previous page');
    await wait();
    await click('6');
    await wait();
    expect(numbers()).toEqual(['1', '…', '5', '6', '7', '…', '10']);
    expect(pageAsked()).toEqual([[2, 20], [10, 20], [9, 20], [6, 20]]);

    listSessions.mockClear();
    await pick('20 / page', '50 / page');
    await wait();
    expect(pageAsked()).toEqual([[1, 50]]);
    expect(screen.getByLabel('50 / page').textContent!.trim()).toBe('50 / page');
    await click('50 / page');
    expect(ticked()).toEqual(['50 / page']);
    expect(screen.queryByRole('button', { name: '5' })).toBeNull();
    expect(screen.getByRole('button', { name: '4' })).toBeTruthy();
  });
});
