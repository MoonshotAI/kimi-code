// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, reactive } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppProjectSummary } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { clientPinia, projectsStore, sidebarOrderStore } from '../../../src/renderer/client/stores';
import { createFakeKimiWebApi, projectDetailFixture, projectSummaryOf } from '../../../src/renderer/client/testing';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import TowerProjectsView from '../../../src/renderer/features/projects/TowerProjectsView.vue';
import { projectActions } from '../../../src/renderer/client/composables/projectActions';

const cleanups: Array<() => void> = [];
const MINUTE = 60_000;
const COUNTS = { waitingOnYou: 0, working: 0, queued: 0, idle: 0, done: 0, failed: 0 };
const ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE).toISOString();

function project(id: string, name: string, overrides: Partial<AppProjectSummary> = {}): AppProjectSummary {
  return {
    ...projectSummaryOf(projectDetailFixture({ id, name })),
    description: '', workspacePath: `/work/${id}`, threadCounts: COUNTS,
    createdAt: ago(100_000), updatedAt: ago(60), lastActivityAt: ago(60), ...overrides,
  };
}

const four = (): AppProjectSummary[] => [
  project('atlas', 'Atlas Reader', { lastActivityAt: ago(30), description: 'A calm place to read papers.', createdAt: ago(9_000) }),
  project('site', 'Website', { lastActivityAt: ago(2), workspacePath: '/work/landing-page', threadCounts: { ...COUNTS, working: 2, queued: 1 }, createdAt: ago(8_000) }),
  project('billing', 'Billing', { lastActivityAt: ago(120), threadCounts: { ...COUNTS, waitingOnYou: 3 }, createdAt: ago(7_000) }),
  project('design', 'Colours', { lastActivityAt: ago(300), createdAt: ago(6_000) }),
];
const winter = () => project('winter', 'Winter campaign', { archivedAt: '2026-12-12T09:00:00.000Z' });

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  sidebarOrderStore().setPageOrder('recent');
  projectsStore().$patch({ listLoaded: true });
});
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
  document.body.replaceChildren();
  projectActions().resetProjects();
  localStorage.clear();
  vi.unstubAllGlobals();
});

function mount(projects: AppProjectSummary[] | null, locale: 'en' | 'zh' = 'en', embedded = false, withIcons = false) {
  if (projects !== null) projectsStore().$patch({ projects });
  const on = {
    onOpen: vi.fn(), onNew: vi.fn(), onSettings: vi.fn(), onRename: vi.fn(),
    onArchive: vi.fn(), onRestore: vi.fn(), onLocate: vi.fn(), onDelete: vi.fn(),
  };
  const props = reactive({ active: true, embedded });
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp({ render: () => h(TowerProjectsView, { ...props, ...on }) });
  app.use(createKimiI18n({ locale }));
  app.use(clientPinia);
  if (withIcons) app.provide(IconResolverKey, () => defineComponent({ setup: () => () => h('svg') }));
  app.mount(host);
  cleanups.push(() => app.unmount());
  const cards = () => [...host.querySelectorAll<HTMLElement>('[data-project-card]')];
  const card = (id: string) => host.querySelector<HTMLElement>(`[data-project-card="${id}"]`)!;
  const search = async (text: string) => {
    const input = host.querySelector<HTMLInputElement>('.find input')!;
    input.value = text;
    input.dispatchEvent(new Event('input'));
    await nextTick();
  };
  const menu = async (id: string) => {
    card(id).querySelector<HTMLButtonElement>('.acts button')!.click();
    await nextTick();
    return [...document.querySelectorAll<HTMLButtonElement>('[data-project-action]')];
  };
  const pick = async (id: string, action: string) => {
    (await menu(id)).find((item) => item.dataset['projectAction'] === action)!.click();
    await nextTick();
    await nextTick();
  };
  return { host, props, on, ids: () => cards().map((item) => item.dataset['projectCard']), card, search, menu, pick };
}

it('shows every project with its folder, goal, threads and last activity, the most recent first', () => {
  const { host, ids, card } = mount([...four(), winter()]);
  expect(host.querySelector('h2')?.textContent).toBe('Tower Projects');
  expect(ids()).toEqual(['site', 'atlas', 'billing', 'design']);
  expect(card('atlas').querySelector('.goal')?.textContent).toBe('A calm place to read papers.');
  expect(card('site').querySelector('.place')?.textContent).toBe('landing-page');
  expect(card('site').querySelector('.foot')?.textContent).toBe('3 working2m');
  expect(card('billing').querySelector('.foot')?.textContent).toBe('3 waiting on you2h');
  expect(card('billing').querySelector('.kw-dot--unread')).not.toBeNull();
  expect(card('design').querySelector('.kw-dot--unread')).toBeNull();
  expect(host.querySelector('.archived-link')?.textContent).toBe('Archived1');
});

it('says how many sub-sessions are unread, unless one waits for you', () => {
  const later = new Date(Date.now() + MINUTE).toISOString();
  const finishes = [{ threadId: 'a', at: later }, { threadId: 'a', at: later }, { threadId: 'b', at: later }, { threadId: 'c', at: ago(9_999) }];
  const { card } = mount([
    project('p', 'P', { recentFinishes: finishes }),
    project('q', 'Q', { recentFinishes: finishes, threadCounts: { ...COUNTS, waitingOnYou: 1 } }),
  ]);
  expect(card('p').querySelector('.news')?.textContent).toBe('2 unread');
  expect(card('q').querySelector('.news')?.textContent).toBe('1 waiting on you');
});

it('opens a project by click or with its button, which screen readers hear with the folder, goal and state', () => {
  const { card, on } = mount(four());
  card('atlas').click();
  const button = card('site').querySelector<HTMLButtonElement>('button.open')!;
  button.click();
  expect(on.onOpen.mock.calls).toEqual([['atlas'], ['site']]);
  expect(button.textContent).toBe('Website');
  const described = button.getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)?.textContent);
  expect(described).toEqual(['landing-page', '', '3 working2m']);
  expect(card('site').querySelector('button button')).toBeNull();
});

it('offers search and sorting from the fourth project on', () => {
  const few = mount(four().slice(0, 3));
  expect(few.host.querySelector('.tools')).toBeNull();
  cleanups.pop()!();
  const { host } = mount(four());
  expect(host.querySelector<HTMLInputElement>('.find input')?.placeholder).toBe('Search 4 Tower Projects');
  expect(host.querySelector('.sort')?.textContent?.trim()).toBe('Recent activity');
});

it('finds projects by name, folder and goal, points to matches in the archive, and clears with Escape', async () => {
  const { host, ids, search } = mount([...four(), winter()]);
  await search('WEBS');
  expect(ids()).toEqual(['site']);
  expect(host.querySelector('mark')?.textContent).toBe('Webs');
  await search('landing');
  expect(ids()).toEqual(['site']);
  await search('calm place');
  expect(ids()).toEqual(['atlas']);
  await search('/work');
  expect(ids()).toEqual([]);
  await search('winter');
  expect(host.querySelector('.nothing-found')?.textContent).toContain('No Tower Projects match “winter”.');
  host.querySelector<HTMLButtonElement>('.archived-link')!.click();
  await nextTick();
  expect(ids()).toEqual(['winter']);
  host.querySelector('.find input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await nextTick();
  expect(host.querySelector<HTMLInputElement>('.find input') ?? { value: '' }).toMatchObject({ value: '' });
  expect(host.querySelector('h2')?.textContent).toBe('Archived Tower Projects');
});

it('sorts the way you choose and remembers it', async () => {
  const { host, ids } = mount(four());
  const choose = async (order: string) => {
    host.querySelector<HTMLButtonElement>('.sort')!.click();
    await nextTick();
    const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
    expect(items.map((item) => item.dataset['sort'])).toEqual(['recent', 'waiting', 'name', 'created']);
    items.find((item) => item.dataset['sort'] === order)!.click();
    await nextTick();
  };
  await choose('waiting');
  expect(ids()).toEqual(['billing', 'site', 'atlas', 'design']);
  projectsStore().$patch({ projects: four().map((item) => (item.id === 'design' ? { ...item, recentFinishes: [{ threadId: 't', at: new Date(Date.now() + MINUTE).toISOString() }] } : item)) });
  await nextTick();
  expect(ids()).toEqual(['billing', 'design', 'site', 'atlas']);
  await choose('name');
  expect(ids()).toEqual(['atlas', 'billing', 'design', 'site']);
  await choose('created');
  expect(ids()).toEqual(['design', 'billing', 'site', 'atlas']);
  expect(host.querySelector('.sort')?.textContent?.trim()).toBe('Date created');
  expect(sidebarOrderStore().pageOrder).toBe('created');
});

it('has the menu of the sidebar on every card, and renames in place without opening the project', async () => {
  const { menu, pick, card, on } = mount(four());
  expect((await menu('atlas')).map((item) => item.dataset['projectAction'])).toEqual(['settings', 'rename', 'archive', 'delete']);
  document.querySelector<HTMLButtonElement>('[data-project-action="settings"]')!.click();
  await nextTick();
  await pick('site', 'archive');
  await pick('billing', 'delete');
  await pick('atlas', 'rename');
  const input = card('atlas').querySelector<HTMLInputElement>('.rename')!;
  expect(document.activeElement).toBe(input);
  input.click();
  input.value = 'Atlas 2';
  input.dispatchEvent(new Event('input'));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await nextTick();
  await nextTick();
  expect(on.onRename.mock.calls).toEqual([['atlas', 'Atlas 2']]);
  expect(document.activeElement).toBe(card('atlas').querySelector('button.open'));
  expect(on.onSettings).toHaveBeenCalledWith('atlas');
  expect(on.onArchive).toHaveBeenCalledWith('site');
  expect(on.onDelete).toHaveBeenCalledWith('billing');
  expect(on.onOpen).not.toHaveBeenCalled();
});

it('says when the folder is gone and offers to locate it', async () => {
  const { card, pick, on } = mount([project('p', 'P', { folderMissing: true })]);
  expect(card('p').querySelector('.place')?.textContent).toBe('Folder not found');
  await pick('p', 'locate');
  expect(on.onLocate).toHaveBeenCalledWith('p');
});

it('keeps archived projects on a page of their own, where they can only be restored or deleted', async () => {
  const { host, ids, card, menu, on } = mount([...four(), winter()]);
  host.querySelector<HTMLButtonElement>('.archived-link')!.click();
  await nextTick();
  await nextTick();
  expect(ids()).toEqual(['winter']);
  expect(document.activeElement).toBe(host.querySelector('.back'));
  expect(card('winter').querySelector('.foot')?.textContent).toContain('Archived Dec 12');
  card('winter').click();
  expect(on.onOpen).not.toHaveBeenCalled();
  expect((await menu('winter')).map((item) => item.dataset['projectAction'])).toEqual(['restore', 'delete']);
  card('winter').querySelector<HTMLButtonElement>('.restore')!.click();
  expect(on.onRestore).toHaveBeenCalledWith('winter');
  projectsStore().$patch({ projects: four() });
  await nextTick();
  await nextTick();
  expect(host.querySelector('h2')?.textContent).toBe('Tower Projects');
});

it('explains a Tower Project when there is none, in both languages, and offers the first one', () => {
  const { host, on } = mount([]);
  expect(host.querySelector('.first')?.textContent).toContain('Give a larger piece of work to one agent.');
  const add = [...host.querySelectorAll('button')].filter((button) => button.textContent?.trim() === 'New Tower Project');
  expect(add).toHaveLength(1);
  add[0]!.click();
  expect(on.onNew).toHaveBeenCalledTimes(1);
  cleanups.pop()!();
  const chinese = mount([], 'zh').host;
  expect(chinese.querySelector('h2')?.textContent).toBe('Tower 项目');
  expect(chinese.textContent).toContain('把一件较大的工作交给智能体');
  expect(chinese.textContent).toContain('新建 Tower 项目');
});

it('loads the projects itself when nothing has yet, and can try again', async () => {
  projectActions().resetProjects();
  const listProjects = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue([project('p', 'P')]);
  initClientApi(createFakeKimiWebApi({ listProjects }));
  cleanups.push(() => resetClientApi());
  const { host, ids } = mount(null);
  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain('Couldn’t load your Tower Projects.'));
  expect(host.querySelector('.first')).toBeNull();
  host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
  await vi.waitFor(() => expect(ids()).toEqual(['p']));
});

it('draws nothing while it is not on screen and comes back with the search as it was', async () => {
  const { host, props, ids, search } = mount(four());
  await search('web');
  props.active = false;
  await nextTick();
  expect(host.querySelector('.scroll')).toBeNull();
  props.active = true;
  await nextTick();
  expect(ids()).toEqual(['site']);
});

it('shows 200 projects with one shared menu', () => {
  const { host, ids } = mount(Array.from({ length: 200 }, (_, n) => project(`p${n}`, `Project ${n}`)));
  expect(ids()).toHaveLength(200);
  expect(host.querySelector<HTMLInputElement>('.find input')?.placeholder).toBe('Search 200 Tower Projects');
  expect(document.querySelectorAll('.ui-menu')).toHaveLength(0);
});


it('keeps the sort button labelled and offers a compact icon when embedded in a narrow column', async () => {
  const { host } = mount(four(), 'en', true, true);
  const sort = host.querySelector<HTMLButtonElement>('.is-embedded .tools .sort')!;
  expect(sort.getAttribute('aria-label')).toBe('Sort Tower Projects: Recent activity');
  expect(sort.querySelector('.sort-label')?.textContent).toBe('Recent activity');
  expect(sort.querySelector('.sort-icon')).not.toBeNull();
  sort.click();
  await nextTick();
  expect(sort.getAttribute('aria-expanded')).toBe('true');
});
