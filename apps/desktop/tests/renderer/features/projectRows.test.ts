// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, reactive } from 'vue';
import { afterEach, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import ProjectRows, { type SidebarProject } from '../../../src/renderer/features/sidebar/ProjectRows.vue';

const mounted: Array<() => void> = [];
afterEach(() => { while (mounted.length > 0) mounted.pop()!(); document.body.replaceChildren(); });

const projects: SidebarProject[] = [
  { id: 'atlas', name: 'Atlas Reader', color: 'indigo', waiting: 3, archived: false, coordinatorSessionId: 's-atlas' },
  { id: 'site', name: 'Website refresh', waiting: 0, archived: false },
];

function mount(initial: Record<string, unknown> = {}) {
  const on = {
    onOpen: vi.fn(), onNew: vi.fn(), onSettings: vi.fn(), onRename: vi.fn(), onArchive: vi.fn(), onDelete: vi.fn(), onSort: vi.fn(), onMove: vi.fn(), onDismissHint: vi.fn(),
  };
  const props = reactive<Record<string, unknown>>({ projects, activeProjectId: 'atlas', ...initial });
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp({ render: () => h(ProjectRows as never, { ...props, ...on }) });
  app.provide(IconResolverKey, (name: string) => defineComponent({ render: () => h('svg', { 'data-icon': name }) }));
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  mounted.push(() => { app.unmount(); host.remove(); });
  const row = (id: string) => host.querySelector<HTMLElement>(`[data-project-id="${id}"]`)!;
  const openMenu = async (id: string) => {
    row(id).querySelector<HTMLButtonElement>('.project-acts button')!.click();
    await nextTick();
  };
  const pick = async (action: string) => {
    document.querySelector<HTMLButtonElement>(`[data-project-action="${action}"]`)!.click();
    await nextTick();
    await nextTick();
  };
  return { host, props, on, row, openMenu, pick };
}

it('shows a row per project, with no dot or count for sub-sessions that wait on the user', () => {
  const { host, row } = mount();
  expect([...host.querySelectorAll('.project-name')].map((el) => el.textContent)).toEqual(['Atlas Reader', 'Website refresh']);
  expect(row('atlas').querySelector('.project-news')).toBeNull();
  expect(row('site').querySelector('.project-news')).toBeNull();
  expect(row('atlas').getAttribute('aria-current')).toBe('page');
  expect(row('site').getAttribute('aria-current')).toBeNull();
});

it('shows a blue dot without a number only while the main session is unread', () => {
  const { row } = mount({
    projects: [
      { id: 'one', name: 'One', waiting: 2, unread: true, status: 'unread', archived: false },
      { id: 'two', name: 'Two', waiting: 0, unread: false, archived: false },
    ],
  });
  expect(row('one').querySelector('.project-news')?.textContent?.trim()).toBe('');
  expect(row('one').querySelector('.kw-dot--unread')).not.toBeNull();
  expect(row('one').querySelector('.project-news')?.getAttribute('aria-label')).toBe('New messages in the main session');
  expect(row('two').querySelector('.project-news')).toBeNull();
});

it('says what projects are for in a box with a new one, which can be dismissed', async () => {
  const { host, on, props } = mount({ projects: [], loaded: true });
  const box = host.querySelector<HTMLElement>('.project-none')!;
  expect(box.textContent).toContain('For work that takes many sub-sessions.');
  expect(box.querySelector('[data-figure="projects"]')).not.toBeNull();
  expect(host.querySelector('.project-sort')).toBeNull();
  box.querySelector<HTMLButtonElement>('.project-empty-action')!.click();
  host.querySelector<HTMLButtonElement>('[data-testid="new-project"]')!.click();
  expect(on.onNew).toHaveBeenCalledTimes(2);
  box.querySelector<HTMLButtonElement>('.project-empty-dismiss')!.click();
  expect(on.onDismissHint).toHaveBeenCalledTimes(1);
  props['hintDismissed'] = true;
  await nextTick();
  expect(host.querySelector('.project-none')).toBeNull();
  expect(host.querySelector('[data-testid="new-project"]')).not.toBeNull();
});

it('shows no hint while the projects are loading or could not be loaded', async () => {
  const { host, props } = mount({ projects: [], loaded: false });
  expect(host.querySelector('.project-none')).toBeNull();
  expect(host.querySelector('[data-testid="new-project"]')).not.toBeNull();
  props['loaded'] = true;
  await nextTick();
  expect(host.querySelector('.project-none')).not.toBeNull();
});

it('offers every order in the menu of its header and marks the current one', async () => {
  const { host, on } = mount({ order: 'waiting' });
  host.querySelector<HTMLButtonElement>('.project-sort')!.click();
  await nextTick();
  const items = [...document.querySelectorAll<HTMLButtonElement>('.project-sort-menu [data-sort]')];
  expect(items.map((item) => item.textContent?.trim())).toEqual(['Recent activity', 'Waiting on you first', 'Name', 'Date created', 'Manual']);
  expect(items.filter((item) => item.getAttribute('aria-checked') === 'true').map((item) => item.dataset['sort'])).toEqual(['waiting']);
  expect(items.every((item) => item.querySelector('.status-dot, .kw-dot, .kw-dot--unread') === null)).toBe(true);
  expect(items.map((item) => item.querySelector('.ui-menu-item > svg')?.getAttribute('data-icon'))).toEqual([
    'clock', 'check-list', 'typography', 'calendar-schedule', 'grip',
  ]);
  const waitingItem = items.find((item) => item.dataset['sort'] === 'waiting')!;
  expect(waitingItem.querySelector('.anchored-menu-check svg')?.getAttribute('data-icon')).toBe('check');
  expect(items.find((item) => item.dataset['sort'] === 'recent')!.querySelector('.anchored-menu-check svg')).toBeNull();
  items[2]!.click();
  await nextTick();
  expect(on.onSort.mock.calls).toEqual([['name']]);
});

function drag(target: Element, type: string, clientY = 0): Event {
  const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
    clientY,
    dataTransfer: { effectAllowed: '', dropEffect: '', setData: () => {}, types: [] },
  });
  target.dispatchEvent(event);
  return event;
}

it('moves a project by dragging it, or with Alt and the arrow keys', async () => {
  const { row, on } = mount();
  drag(row('site'), 'dragstart');
  drag(row('atlas'), 'dragover', -1);
  await nextTick();
  expect(row('atlas').classList.contains('drop-before')).toBe(true);
  drag(row('atlas'), 'drop', -1);
  await nextTick();
  expect(row('atlas').classList.contains('drop-before')).toBe(false);
  row('atlas').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }));
  row('atlas').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }));
  expect(on.onMove.mock.calls).toEqual([['site', 'atlas', 'before'], ['atlas', 'site', 'after']]);
  expect(on.onOpen).not.toHaveBeenCalled();
});

it('opens a project by click and by keyboard, but not when its menu button is used', async () => {
  const { row, on, openMenu } = mount();
  row('site').click();
  row('atlas').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await openMenu('site');
  expect(on.onOpen.mock.calls).toEqual([['site'], ['atlas']]);
});

it('sends settings, archive and delete for the project whose menu is open', async () => {
  const { openMenu, pick, on } = mount();
  await openMenu('site');
  expect([...document.querySelectorAll('.project-menu [data-project-action]')].map((el) => el.textContent?.trim())).toEqual([
    'Tower Project settings', 'Rename', 'Archive', 'Delete',
  ]);
  await pick('settings');
  await openMenu('atlas');
  await pick('archive');
  await openMenu('site');
  await pick('delete');
  expect(on.onSettings).toHaveBeenCalledWith('site');
  expect(on.onArchive).toHaveBeenCalledWith('atlas');
  expect(on.onDelete).toHaveBeenCalledWith('site');
});

it('renames in place: Enter saves once, Escape and an empty name change nothing', async () => {
  const { row, openMenu, pick, on } = mount();
  const edit = async (value: string, key: string) => {
    await openMenu('site');
    await pick('rename');
    const input = row('site').querySelector<HTMLInputElement>('.project-rename')!;
    expect(input.value).toBe('Website refresh');
    input.value = value;
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    await nextTick();
    expect(row('site').querySelector('.project-rename')).toBeNull();
  };
  await edit('Ignored', 'Escape');
  await edit('   ', 'Enter');
  expect(on.onRename).not.toHaveBeenCalled();
  await edit('  New site ', 'Enter');
  expect(on.onRename.mock.calls).toEqual([['site', 'New site']]);
  expect(on.onOpen).not.toHaveBeenCalled();
});
