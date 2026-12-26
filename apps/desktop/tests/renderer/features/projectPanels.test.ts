// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type Component, type Ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { projectsStore, warningsStore } from '../../../src/renderer/client/stores';
import { resetProjectPanes, useConfirmDialog } from '../../../src/renderer/client/composables';
import {
  atlasProjectFixture,
  createFakeKimiWebApi,
  emptyProjectFixture,
  PROJECT_FIXTURE_ID,
} from '../../../src/renderer/client/testing';
import type { KimiWebApi } from '../../../src/renderer/core/api';
import NewProjectDialog from '../../../src/renderer/features/projects/NewProjectDialog.vue';
import ProjectDetailsPane from '../../../src/renderer/features/projects/ProjectDetailsPane.vue';
import { clearProjectDrafts } from '../../../src/renderer/features/projects/settings/drafts';
import { projectActions } from '../../../src/renderer/client/composables/projectActions';

const cleanups: Array<() => void> = [];

interface Exposed {
  editRole: (roleId: string) => void;
}

function mount(component: Component, props: Record<string, unknown>, locale: 'en' | 'zh' = 'en') {
  const host = document.createElement('div');
  document.body.append(host);
  const exposed: Ref<Exposed | null> = ref(null);
  const app = createApp({ setup: () => () => h(component, { ref: exposed, ...props }) });
  app.use(createKimiI18n({ locale }));
  app.mount(host);
  cleanups.push(() => {
    app.unmount();
    host.remove();
  });
  return { host, exposed };
}

let api: KimiWebApi;
let scripted: Partial<KimiWebApi> = {};

beforeEach(() => {
  scripted = {};
  api = createFakeKimiWebApi(scripted, { projects: true });
  initClientApi(api);
  localStorage.clear();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
});

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
  clearProjectDrafts(PROJECT_FIXTURE_ID);
  projectActions().resetProjects();
  resetClientApi();
  resetProjectPanes();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function details(locale: 'en' | 'zh' = 'en', extra: Record<string, unknown> = {}) {
  const mounted = mount(ProjectDetailsPane, { projectId: PROJECT_FIXTURE_ID, ...extra }, locale);
  await vi.waitFor(() => expect(mounted.host.querySelector('.ds')).not.toBeNull());
  return mounted;
}

function button(scope: ParentNode, name: string): HTMLButtonElement {
  const found = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === name || b.getAttribute('aria-label') === name,
  );
  if (!found) throw new Error(`No button "${name}"`);
  return found;
}

async function choose(scope: ParentNode, trigger: string, item: string): Promise<void> {
  button(scope, trigger).click();
  await vi.waitFor(() => button(document.querySelector('.more-menu')!, item).click());
  await vi.waitFor(() => expect(document.querySelector('.more-menu')).toBeNull());
}

const editor = (host: HTMLElement): HTMLElement | null => host.querySelector('[role="textbox"]');

function type(input: HTMLElement, value: string): void {
  if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) input.value = value;
  else input.textContent = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

const dialog = (): HTMLElement | null => document.querySelector('.ui-dialog');

function rowOf(host: HTMLElement, name: string): HTMLElement {
  const row = host.querySelector<HTMLElement>(`.dt-row[data-hint^="${name}"]`);
  if (!row) throw new Error(`No row "${name}"`);
  return row;
}

const titles = (host: HTMLElement): (string | undefined)[] =>
  [...host.querySelectorAll('.ds-title')].map((el) => el.textContent?.replaceAll(/\s+/g, ' ').trim());

describe('project details', () => {
  it('shows instructions, files, roles and memory', async () => {
    const { host } = await details();
    expect(titles(host)).toEqual(['Not in main yet 4', 'Instructions', 'Associated Files 27', 'Outcome 3', 'Roles 4', 'Memory 3']);
    expect(host.textContent).toContain('Use strict TypeScript');
    expect(rowOf(host, 'Reviewer').textContent).toContain('kimi-k2.5');
    expect(rowOf(host, 'MEMORY.md')).toBeTruthy();
  });

  it('says what the memory is for before the first note', async () => {
    const { host } = await details();
    const store = projectsStore();
    store.detailById = { ...store.detailById, [PROJECT_FIXTURE_ID]: { ...store.detailById[PROJECT_FIXTURE_ID]!, memory: [] } };
    await vi.waitFor(() => expect(host.querySelector('[data-empty="memory"]')).not.toBeNull());
    host.querySelector<HTMLElement>('[data-empty="memory"] button')!.click();
    await vi.waitFor(() => expect(dialog()?.querySelector('.note-name')).toBeTruthy());
  });

  it('is fully translated', async () => {
    const { host } = await details('zh');
    expect(titles(host)).toEqual(['还没进入 main 4', '指令', '关联文件 27', '成果 3', '角色 4', '记忆 3']);
    expect(host.innerHTML).not.toContain('projectDetails.');
  });

  it('saves edited instructions and returns to reading them', async () => {
    const { host } = await details();
    button(host, 'Edit instructions').click();
    await vi.waitFor(() => expect(document.activeElement).toBe(editor(host)));
    type(editor(host)!, 'Write short sentences.');
    button(host, 'Save').click();
    await vi.waitFor(() => expect(editor(host)).toBeNull());
    expect(host.textContent).toContain('Write short sentences.');
    expect((await api.getProject(PROJECT_FIXTURE_ID)).instructions).toBe('Write short sentences.');
  });

  it('keeps the draft and says why when saving fails', async () => {
    scripted.updateProjectInstructions = () => Promise.reject(new Error('disk full'));
    const push = vi.spyOn(warningsStore(), 'pushWarning');
    const { host } = await details();
    button(host, 'Edit instructions').click();
    await nextTick();
    type(editor(host)!, 'New text');
    button(host, 'Save').click();
    await vi.waitFor(() => expect(push).toHaveBeenCalled());
    expect(push.mock.calls[0]![0].title).toContain('disk full');
    expect(editor(host)!.textContent).toBe('New text');
  });

  it('shows both versions of instructions that were changed elsewhere, and saves the chosen one', async () => {
    const { host } = await details();
    const stored = async () => (await api.getProject(PROJECT_FIXTURE_ID)).instructions;
    button(host, 'Edit instructions').click();
    await nextTick();
    type(editor(host)!, 'mine');
    await api.updateProjectInstructions(PROJECT_FIXTURE_ID, 'theirs');
    button(host, 'Save').click();
    await vi.waitFor(() => expect(host.querySelector('.conflict-text')?.textContent?.trim()).toBe('theirs'));
    expect(editor(host)!.textContent).toBe('mine');
    expect(button(host, 'Save').disabled).toBe(true);
    button(host, 'Keep mine').click();
    await nextTick();

    await api.updateProjectInstructions(PROJECT_FIXTURE_ID, 'theirs again');
    button(host, 'Save').click();
    await vi.waitFor(() => expect(host.querySelector('.conflict-text')?.textContent?.trim()).toBe('theirs again'));
    expect(await stored()).toBe('theirs again');
    button(host, 'Keep mine').click();
    await nextTick();
    button(host, 'Save').click();
    await vi.waitFor(async () => expect(await stored()).toBe('mine'));
  });

  it('opens unsaved instructions again when the pane comes back, and forgets them on Cancel', async () => {
    let { host } = await details();
    button(host, 'Edit instructions').click();
    await nextTick();
    type(editor(host)!, 'half a page');
    await nextTick();
    cleanups.pop()!();
    ({ host } = await details());
    expect(editor(host)?.textContent).toBe('half a page');
    button(host, 'Cancel').click();
    await vi.waitFor(() => expect(editor(host)).toBeNull());
    cleanups.pop()!();
    ({ host } = await details());
    expect(editor(host)).toBeNull();
  });

  it('takes the other version of a note when that is chosen', async () => {
    const { host } = await details();
    rowOf(host, 'ci-quirks.md').querySelector<HTMLElement>('.dt-main')!.click();
    await vi.waitFor(() => expect(dialog()?.querySelector('textarea')?.value).toBeTruthy());
    type(dialog()!.querySelector('textarea')!, 'mine');
    await api.putProjectMemory(PROJECT_FIXTURE_ID, 'ci-quirks.md', 'theirs');
    await nextTick();
    button(dialog()!, 'Save').click();
    await vi.waitFor(() => button(dialog()!, 'Use this version').click());
    await nextTick();
    expect(dialog()!.querySelector('textarea')!.value).toBe('theirs');
    expect(dialog()!.querySelector('.conflict')).toBeNull();
    expect(button(dialog()!, 'Save').disabled).toBe(true);
  });

  it('does not write a new note over one that appeared meanwhile', async () => {
    const { host } = await details();
    button(host, 'Add a note').click();
    await vi.waitFor(() => expect(dialog()?.querySelector('.note-name')).toBeTruthy());
    type(dialog()!.querySelector<HTMLInputElement>('.note-name')!, 'releases');
    type(dialog()!.querySelector('textarea')!, 'mine');
    await api.putProjectMemory(PROJECT_FIXTURE_ID, 'releases.md', 'theirs');
    await nextTick();
    button(dialog()!, 'Save').click();
    await vi.waitFor(() => expect(dialog()!.textContent).toContain('There is already a note with this name.'));
    expect((await api.getProjectMemory(PROJECT_FIXTURE_ID, 'releases.md')).content).toBe('theirs');
  });

  it('asks for a role in words, or for a change to one', async () => {
    const asked: unknown[] = [];
    const { host } = await details('en', { onRequestRolePrompt: (request: unknown) => asked.push(request) });
    await choose(host, 'Add a role', 'Have the coordinator create it');
    const reviewer = atlasProjectFixture().detail.roles.find((role) => role.name === 'Reviewer')!;
    await choose(rowOf(host, 'Reviewer'), 'More', 'Change with a prompt');
    expect(asked).toEqual([{ mode: 'describe' }, { roleId: reviewer.id, mode: 'change' }]);
  });

  it('adds a role with the form', async () => {
    const { host } = await details();
    await choose(host, 'Add a role', 'Create it yourself');
    await vi.waitFor(() => expect(dialog()?.textContent).toContain('New role'));
    type(dialog()!.querySelector<HTMLInputElement>('.role-name-input')!, 'Designer');
    await nextTick();
    button(dialog()!, 'Save').click();
    await vi.waitFor(() => expect(dialog()).toBeNull());
    await vi.waitFor(() => rowOf(host, 'Designer'));
  });

  it('deletes a role only after it is confirmed', async () => {
    const { host } = await details();
    const { current, settle } = useConfirmDialog();
    await choose(rowOf(host, 'Writer'), 'More', 'Delete');
    await vi.waitFor(() => expect(current.value?.title).toBe('Delete the role “Writer”?'));
    settle(false);
    await nextTick();
    expect(rowOf(host, 'Writer')).toBeTruthy();
    await choose(rowOf(host, 'Writer'), 'More', 'Delete');
    await vi.waitFor(() => expect(current.value?.title).toBe('Delete the role “Writer”?'));
    settle(true);
    await vi.waitFor(() => expect(host.querySelector('.dt-row[data-hint^="Writer"]')).toBeNull());
  });

  it('opens a role when asked, also before the project has loaded', async () => {
    const { exposed } = mount(ProjectDetailsPane, { projectId: PROJECT_FIXTURE_ID });
    const role = atlasProjectFixture().detail.roles[1]!;
    exposed.value!.editRole(role.id);
    await vi.waitFor(() => expect(dialog()?.querySelector<HTMLInputElement>('.role-name-input')?.value).toBe(role.name));
    button(dialog()!, 'Cancel').click();
    await vi.waitFor(() => expect(dialog()).toBeNull());
  });

  it('edits a memory note and adds one under a free name', async () => {
    const { host } = await details();
    rowOf(host, 'ci-quirks.md').querySelector<HTMLElement>('.dt-main')!.click();
    await vi.waitFor(() => expect(dialog()?.querySelector('textarea')?.value).toBeTruthy());
    expect(button(dialog()!, 'Save').disabled).toBe(true);
    type(dialog()!.querySelector('textarea')!, 'CI runs in UTC.');
    await nextTick();
    button(dialog()!, 'Save').click();
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect((await api.getProjectMemory(PROJECT_FIXTURE_ID, 'ci-quirks.md')).content).toBe('CI runs in UTC.');

    button(host, 'Add a note').click();
    await vi.waitFor(() => expect(dialog()?.querySelector('.note-name')).toBeTruthy());
    const name = dialog()!.querySelector<HTMLInputElement>('.note-name')!;
    type(name, 'CI-quirks');
    await nextTick();
    expect(dialog()!.textContent).toContain('There is already a note with this name.');
    expect(button(dialog()!, 'Save').disabled).toBe(true);
    type(name, 'releases');
    type(dialog()!.querySelector('textarea')!, 'Fridays only.');
    await nextTick();
    button(dialog()!, 'Save').click();
    await vi.waitFor(() => rowOf(host, 'releases.md'));
  });

  it.each([
    ['empty', () => api.putProjectMemory(PROJECT_FIXTURE_ID, 'MEMORY.md', '')],
    ['missing', () => api.deleteProjectMemory(PROJECT_FIXTURE_ID, 'MEMORY.md')],
  ])('opens and writes MEMORY.md while it is %s', async (_name, prepare) => {
    await prepare();
    const { host } = await details();
    expect(rowOf(host, 'MEMORY.md').textContent).toContain('Empty');
    rowOf(host, 'MEMORY.md').querySelector<HTMLElement>('.dt-main')!.click();
    await vi.waitFor(() => expect(dialog()?.querySelector('textarea')).toBeTruthy());
    type(dialog()!.querySelector('textarea')!, '# Atlas');
    await nextTick();
    button(dialog()!, 'Save').click();
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect((await api.getProjectMemory(PROJECT_FIXTURE_ID, 'MEMORY.md')).content).toBe('# Atlas');
  });

  it('writes a new note named MEMORY.md into the empty index, and only adds to one that has content', async () => {
    await api.putProjectMemory(PROJECT_FIXTURE_ID, 'MEMORY.md', '');
    const { host } = await details();
    const add = async (text: string): Promise<void> => {
      button(host, 'Add a note').click();
      await vi.waitFor(() => expect(dialog()?.querySelector('.note-name')).toBeTruthy());
      type(dialog()!.querySelector<HTMLInputElement>('.note-name')!, 'memory');
      type(dialog()!.querySelector('textarea')!, text);
      await nextTick();
      button(dialog()!, 'Save').click();
    };
    await add('First fact');
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect((await api.getProjectMemory(PROJECT_FIXTURE_ID, 'MEMORY.md')).content).toBe('First fact');
    await add('Second fact');
    await vi.waitFor(() => expect(dialog()?.querySelector('.note-name')).toBeNull());
    await vi.waitFor(() => expect(dialog()?.querySelector('textarea')?.value).toBe('First fact\n\nSecond fact'));
    expect((await api.getProjectMemory(PROJECT_FIXTURE_ID, 'MEMORY.md')).content).toBe('First fact');
    button(dialog()!, 'Save').click();
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect((await api.getProject(PROJECT_FIXTURE_ID)).memory.filter((entry) => /^memory/i.test(entry.file)).length).toBe(1);
  });

  it('says that the project did not load, and tries again', async () => {
    const load = vi.fn().mockRejectedValue(new Error('offline'));
    scripted.getProject = load;
    const { host } = mount(ProjectDetailsPane, { projectId: PROJECT_FIXTURE_ID });
    await vi.waitFor(() => expect(host.textContent).toContain('Couldn’t load this project.'));
    load.mockResolvedValue(emptyProjectFixture({ id: PROJECT_FIXTURE_ID }).detail);
    button(host, 'Retry now').click();
    await vi.waitFor(() => expect(host.textContent).toContain('Files here are shared with every sub-session.'));
  });
});

describe('new project', () => {
  it('needs a name and a folder, and creates the project', async () => {
    const created: string[] = [];
    let closed = 0;
    mount(NewProjectDialog, {
      open: true,
      onPickWorkspaceFolder: async () => '/home/user/Developer/reading-lists',
      onCreated: (project: { name: string; workspacePath?: string }) =>
        created.push(`${project.name} ${project.workspacePath}`),
      onClose: () => (closed += 1),
    });
    await vi.waitFor(() => expect(document.activeElement).toBe(dialog()!.querySelector('.np-name')));
    expect(button(dialog()!, 'Create').disabled).toBe(true);
    type(dialog()!.querySelector<HTMLInputElement>('.np-name')!, '  Reading lists ');
    await nextTick();
    expect(button(dialog()!, 'Create').disabled).toBe(true);
    dialog()!.querySelector<HTMLElement>('.np-folder')!.click();
    await vi.waitFor(() => expect(document.querySelector('.pfm-menu')).not.toBeNull());
    [...document.querySelectorAll<HTMLElement>('.pfm-menu .ui-menu-item')].find((item) => item.textContent?.includes('Add folder'))!.click();
    await vi.waitFor(() => expect(dialog()!.textContent).toContain('~/Developer/reading-lists'));
    await vi.waitFor(() => expect(button(dialog()!, 'Create').disabled).toBe(false));
    button(dialog()!, 'Create').click();
    await vi.waitFor(() => expect(created).toEqual(['Reading lists /home/user/Developer/reading-lists']));
    expect(closed).toBe(1);
  });

  it('sends the language, so the first roles are written in it', async () => {
    const create = vi.spyOn(projectActions(), 'createProject').mockResolvedValue(atlasProjectFixture().detail);
    mount(NewProjectDialog, { open: true, defaultFolder: '/home/user/a' }, 'zh');
    await nextTick();
    type(dialog()!.querySelector<HTMLInputElement>('.np-name')!, '阅读');
    await nextTick();
    button(dialog()!, '创建').click();
    expect(create).toHaveBeenCalledWith({ name: '阅读', workspacePath: '/home/user/a', locale: 'zh' });
  });

  async function cloneSide(): Promise<HTMLElement> {
    button(dialog()!, 'Clone a repository').click();
    await vi.waitFor(() => expect(dialog()!.querySelector('.np-address input, input.np-address')).not.toBeNull());
    return dialog()!.querySelector<HTMLElement>('.np-address input, input.np-address')!;
  }

  it('clones first and only then creates the project on the cloned folder', async () => {
    const created: string[] = [];
    const create = vi.spyOn(projectActions(), 'createProject');
    mount(NewProjectDialog, {
      open: true,
      defaultFolder: '/home/user/Developer/notes',
      onCreated: (project: { name: string; workspacePath?: string }) =>
        created.push(`${project.name} ${project.workspacePath}`),
    });
    type(await cloneSide(), 'atlas-labs/atlas-reader');
    await vi.waitFor(() => expect(dialog()!.textContent).toContain('Found on github.com'), { timeout: 3000 });
    const target = dialog()!.querySelector<HTMLElement>('.np-target')!;
    expect(target.textContent).toContain('New folder:');
    expect(target.textContent).toContain('~/Developer/atlas-reader');
    expect(target.dataset.hint).toBe('/home/user/Developer/atlas-reader');
    expect(dialog()!.querySelector<HTMLInputElement>('.np-name input, input.np-name')!.value).toBe('atlas-reader');
    button(dialog()!, 'Create').click();
    await vi.waitFor(() => expect(dialog()!.querySelector('.np-progress [role="progressbar"]')).not.toBeNull());
    expect(create).not.toHaveBeenCalled();
    expect(dialog()!.querySelector<HTMLInputElement>('.np-address input, input.np-address')!.disabled).toBe(true);
    await vi.waitFor(() => expect(created).toEqual(['atlas-reader /home/user/Developer/atlas-reader']), { timeout: 5000 });
  });

  it('cancel stops the clone and keeps the form filled in, without a project', async () => {
    const create = vi.spyOn(projectActions(), 'createProject');
    const cancel = vi.fn(async (id: string) => ({ ...(await api.getProjectClone(id)), status: 'cancelled' as const }));
    scripted.cancelProjectClone = cancel;
    mount(NewProjectDialog, { open: true, defaultFolder: '/home/user/Developer/notes' });
    type(await cloneSide(), 'atlas-labs/atlas-reader');
    await vi.waitFor(() => expect(dialog()!.textContent).toContain('Found on github.com'), { timeout: 3000 });
    button(dialog()!, 'Create').click();
    await vi.waitFor(() => expect(dialog()!.querySelector('.np-progress')).not.toBeNull());
    button(dialog()!, 'Cancel').click();
    await vi.waitFor(() => expect(dialog()!.querySelector('.np-progress')).toBeNull());
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(dialog()!.querySelector<HTMLInputElement>('.np-address input, input.np-address')!.value).toBe('atlas-labs/atlas-reader');
    expect(create).not.toHaveBeenCalled();
  });

  it('says plainly when the repository cannot be opened, with the sign-in command', async () => {
    mount(NewProjectDialog, { open: true, defaultFolder: '/home/user/Developer/notes' });
    type(await cloneSide(), 'atlas-labs/missing-reader');
    await vi.waitFor(() => expect(dialog()!.querySelector('[role="alert"]')).not.toBeNull(), { timeout: 3000 });
    expect(dialog()!.textContent).toContain("Git can't open this repository. If it's private, sign in to github.com once in a terminal.");
    expect(dialog()!.textContent).toContain('gh auth login');
    expect(button(dialog()!, 'Create').disabled).toBe(true);
    expect(dialog()!.querySelector('.np-target')).toBeNull();
  });

  it('picks any of thousands of branches with the worktree branch selector, which closes on its own', async () => {
    const branches = ['main', ...Array.from({ length: 1499 }, (_, index) => `branch-${index + 1}`)];
    scripted.checkProjectClone = async () => ({
      status: 'found',
      repository: { address: 'https://github.com/atlas-labs/atlas-reader.git', host: 'github.com', path: 'atlas-labs/atlas-reader', name: 'atlas-reader', ssh: false },
      branches,
      defaultBranch: 'main',
      branch: 'main',
    });
    mount(NewProjectDialog, { open: true, defaultFolder: '/home/user/Developer/notes' });
    type(await cloneSide(), 'atlas-labs/atlas-reader');
    await vi.waitFor(() => expect(dialog()!.textContent).toContain('Found on github.com'), { timeout: 3000 });
    const panel = () => document.querySelector<HTMLElement>('.cp-panel.wsb-panel');
    const search = () => panel()!.querySelector<HTMLInputElement>('input')!;
    const options = () => [...panel()!.querySelectorAll<HTMLElement>('[role="option"]')];
    const chip = () => button(dialog()!, 'Branch: main');

    chip().click();
    await vi.waitFor(() => expect(document.activeElement).toBe(search()));
    expect(dialog()!.contains(panel())).toBe(false);
    expect(options()).toHaveLength(150);
    expect(options()[0]!.getAttribute('aria-selected')).toBe('true');
    panel()!.querySelector<HTMLElement>('[role="listbox"]')!.dispatchEvent(new Event('scroll'));
    await nextTick();
    expect(options()).toHaveLength(300);
    search().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    await nextTick();
    expect(search().getAttribute('aria-activedescendant')).toBe(options().at(-1)!.id);
    expect(options().at(-1)!.textContent).toBe('branch-1499');

    search().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(panel()).toBeNull());
    expect(dialog()).not.toBeNull();
    expect(document.activeElement).toBe(chip());

    chip().click();
    await vi.waitFor(() => expect(panel()).not.toBeNull());
    document.querySelector('.ui-dialog__overlay')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(panel()).toBeNull());
    expect(dialog()).not.toBeNull();

    chip().click();
    await vi.waitFor(() => expect(panel()).not.toBeNull());
    type(search(), 'BRANCH-1234');
    await nextTick();
    expect(options().map((option) => option.textContent)).toEqual(['branch-1234']);
    type(search(), 'no-such-branch');
    await nextTick();
    expect(options()).toEqual([]);
    expect(panel()!.textContent).toContain('No matching branches');
    type(search(), 'branch-1234');
    await nextTick();
    search().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(panel()).toBeNull());
    expect(button(dialog()!, 'Branch: branch-1234')).toBeTruthy();
  });

  it('stays open with the reason when creating fails', async () => {
    vi.spyOn(projectActions(), 'createProject').mockRejectedValue(new Error('The folder does not exist'));
    mount(NewProjectDialog, { open: true, defaultFolder: '/home/user/a' });
    await nextTick();
    type(dialog()!.querySelector<HTMLInputElement>('.np-name')!, 'A');
    await nextTick();
    button(dialog()!, 'Create').click();
    await vi.waitFor(() =>
      expect(dialog()!.querySelector('[role="alert"]')?.textContent).toBe('The folder does not exist'),
    );
  });
});
