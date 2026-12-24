// @vitest-environment jsdom
import { createApp, h, nextTick, reactive } from 'vue';
import { afterEach, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import ProjectRows, { type SidebarProject } from '../src/sidebar/ProjectRows.vue';

const mounted: Array<() => void> = [];
afterEach(() => { while (mounted.length > 0) mounted.pop()!(); document.body.replaceChildren(); });

const projects: SidebarProject[] = [
  { id: 'atlas', name: 'Atlas Reader', color: 'indigo', waiting: 3, archived: false, coordinatorSessionId: 's-atlas' },
  { id: 'site', name: 'Website refresh', waiting: 0, archived: false },
];

function mount(initial: Record<string, unknown> = {}) {
  const on = {
    onOpen: vi.fn(), onNew: vi.fn(), onSettings: vi.fn(), onRename: vi.fn(), onArchive: vi.fn(), onDelete: vi.fn(),
  };
  const props = reactive<Record<string, unknown>>({ projects, activeProjectId: 'atlas', ...initial });
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp({ render: () => h(ProjectRows as never, { ...props, ...on }) });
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

it('shows a row per project, with a count only where threads wait on the user', () => {
  const { host, row } = mount();
  expect([...host.querySelectorAll('.project-name')].map((el) => el.textContent)).toEqual(['Atlas Reader', 'Website refresh']);
  expect(row('atlas').querySelector('.project-waiting')?.textContent?.trim()).toBe('3');
  expect(row('atlas').querySelector('.project-waiting')?.getAttribute('aria-label')).toBe('3 threads are waiting on you');
  expect(row('site').querySelector('.project-waiting')).toBeNull();
  expect(row('atlas').getAttribute('aria-current')).toBe('page');
  expect(row('site').getAttribute('aria-current')).toBeNull();
});

it('says that there are no projects and offers a new one', () => {
  const { host, on } = mount({ projects: [] });
  expect(host.querySelector('.project-none')?.textContent).toBe('No projects yet');
  host.querySelector<HTMLButtonElement>('[data-testid="new-project"]')!.click();
  expect(on.onNew).toHaveBeenCalledTimes(1);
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
