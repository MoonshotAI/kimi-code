// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KimiWebApi } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import {
  modelsStore,
  notificationsStore,
} from '../../../src/renderer/client/stores';
import { handleProjectPushEvent, useConfirmDialog } from '../../../src/renderer/client/composables';
import { createFakeKimiWebApi, createFakeProjects, type FakeProjects } from '../../../src/renderer/client/testing';
import DeleteProjectDialog from '../../../src/renderer/features/projects/DeleteProjectDialog.vue';
import ProjectSettings from '../../../src/renderer/features/projects/ProjectSettings.vue';
import { clearProjectDrafts } from '../../../src/renderer/features/projects/settings/drafts';
import { cleanup, containing, msg, press, render, screen, settle, textOf, within, type Rendered } from './helpers/dom';
import { projectActions } from '../../../src/renderer/client/composables/projectActions';
import { projectWorktreeActions } from '../../../src/renderer/client/composables/projectWorktreeActions';

vi.mock('../../../src/renderer/markdown', () => ({ Markdown: { template: '<div />' } }));

let fake: FakeProjects;
let api: KimiWebApi;
let calls: { [K in keyof KimiWebApi]?: ReturnType<typeof vi.fn> };

function spy<K extends keyof KimiWebApi>(name: K, replacement?: unknown): ReturnType<typeof vi.fn> {
  const original = (fake.api as Record<string, (...args: unknown[]) => unknown>)[name as string];
  const mock = vi.fn((replacement ?? original) as (...args: unknown[]) => unknown);
  (fake.api as Record<string, unknown>)[name as string] = mock;
  calls[name] = mock;
  return mock;
}

function start(): void {
  api = createFakeKimiWebApi({}, { projects: fake });
  initClientApi(api);
  fake.onEvent((event) => handleProjectPushEvent(event));
}

const atlas = () => fake.projects.get('atlas')!;

async function open(props: Record<string, unknown> = {}, locale: 'en' | 'zh' = 'en'): Promise<Rendered> {
  const rendered = render(ProjectSettings, { projectId: 'atlas', ...props }, { locale });
  await settle(12);
  return rendered;
}

function field<T extends HTMLElement>(selector: string): T {
  const found = document.querySelector<T>(selector);
  if (found === null) throw new Error(`missing ${selector}`);
  return found;
}

function type(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

async function choose(label: string, option: string): Promise<void> {
  screen.getByLabel(label).click();
  await settle();
  screen.getByRole('option', { name: option }).click();
  await settle(8);
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  vi.stubGlobal('CSS', { escape: (value: string) => value.replaceAll('.', '\\.') });
  fake = createFakeProjects();
  calls = {};
  notificationsStore().notifyEnabled = true;
  notificationsStore().notifyPermission = 'granted';
  modelsStore().models = [
    { id: 'kimi-k2.5', model: 'kimi-k2.5', displayName: 'kimi-k2.5', provider: 'k', capabilities: ['thinking'], supportEfforts: ['low', 'medium', 'high'] },
    { id: 'plain', model: 'plain', displayName: 'plain', provider: 'k', capabilities: [] },
  ] as never;
});

afterEach(() => {
  cleanup();
  clearProjectDrafts('atlas');
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetClientApi();
  projectActions().resetProjects();
  projectWorktreeActions().reset();
  modelsStore().models = [];
});

describe('general', () => {
  it('saves the goal while the user types, one save at a time, and never puts an old answer back in the field', async () => {
    const releases: (() => void)[] = [];
    const update = fake.api.updateProject!;
    const save = spy('updateProject', async (...args: Parameters<typeof update>) => {
      await new Promise<void>((resolve) => { releases.push(resolve); });
      return update(...args);
    });
    start();
    await open();
    vi.useFakeTimers();
    const goal = field<HTMLTextAreaElement>('[data-field="goal"]');
    goal.dispatchEvent(new FocusEvent('focus'));
    type(goal, 'Read');
    await vi.advanceTimersByTimeAsync(300);
    type(goal, 'Read papers');
    await vi.advanceTimersByTimeAsync(599);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(save.mock.calls.map((call) => call[1])).toEqual([{ description: 'Read papers' }]);

    type(goal, 'Read papers calmly ');
    await vi.advanceTimersByTimeAsync(700);
    expect(save).toHaveBeenCalledTimes(1);
    releases.shift()!();
    await vi.advanceTimersByTimeAsync(0);
    expect(goal.value).toBe('Read papers calmly ');
    expect(save.mock.calls.at(-1)![1]).toEqual({ description: 'Read papers calmly ' });
    releases.shift()!();
    await vi.advanceTimersByTimeAsync(0);
    expect(goal.value).toBe('Read papers calmly ');
    expect(atlas().detail.description).toBe('Read papers calmly ');
  });

  it('does not save half-typed Chinese, and saves what is left when the dialog closes', async () => {
    const save = spy('updateProject');
    start();
    const rendered = await open({}, 'zh');
    vi.useFakeTimers();
    const goal = field<HTMLTextAreaElement>('[data-field="goal"]');
    goal.dispatchEvent(new CompositionEvent('compositionstart'));
    type(goal, 'yue du');
    await vi.advanceTimersByTimeAsync(2000);
    expect(save).not.toHaveBeenCalled();
    type(goal, '阅读');
    goal.dispatchEvent(new CompositionEvent('compositionend'));
    rendered.unmount();
    await vi.advanceTimersByTimeAsync(0);
    expect(save.mock.calls.map((call) => call[1])).toEqual([{ description: '阅读' }]);
  });

  it('saves the name when the field is left and keeps the old one when it is emptied', async () => {
    const save = spy('updateProject');
    start();
    await open();
    const name = field<HTMLInputElement>('[data-field="name"]');
    name.focus();
    type(name, '   ');
    name.blur();
    await settle(8);
    expect(save).not.toHaveBeenCalled();
    expect(name.value).toBe('Atlas Reader');
    name.focus();
    type(name, 'Atlas 2');
    press(name, 'Enter');
    await settle(8);
    expect(save.mock.calls.map((call) => call[1])).toEqual([{ name: 'Atlas 2' }]);
  });

  it('keeps unsaved instructions over a tab change and a closed dialog, then saves them', async () => {
    const save = spy('updateProjectInstructions');
    start();
    const first = await open();
    type(field('[data-field="instructions"]'), 'Write in English.');
    await settle();
    expect(screen.queryByText(msg('projectSettings.notSaved'))).not.toBeNull();
    field('[data-tab="usage"]').click();
    await settle(8);
    first.unmount();
    expect(save).not.toHaveBeenCalled();
    await open();
    expect(field<HTMLTextAreaElement>('[data-field="instructions"]').value).toBe('Write in English.');
    screen.getByRole('button', { name: msg('projectSettings.save') }).click();
    await settle(12);
    expect(save).toHaveBeenCalledWith('atlas', 'Write in English.');
    expect(screen.queryByText(msg('projectSettings.saved'))).not.toBeNull();
  });

  it('warns before it replaces instructions that someone else changed meanwhile', async () => {
    const save = spy('updateProjectInstructions');
    start();
    await open();
    type(field('[data-field="instructions"]'), 'Mine');
    await settle();
    atlas().detail.instructions = 'Theirs';
    const button = () => screen.getByRole('button', { name: msg('projectSettings.save') });
    button().click();
    await settle(12);
    expect(save).not.toHaveBeenCalled();
    expect(screen.queryByText(msg('projectSettings.changedElsewhere'))).not.toBeNull();
    button().click();
    await settle(12);
    expect(save).toHaveBeenCalledWith('atlas', 'Mine');
  });

  it('shows a folder for a project without an icon of its own', async () => {
    atlas().detail.icon = undefined;
    start();
    await open();
    expect(field('.icb-button .folder')).toBeTruthy();
    expect(document.querySelector('.icb-button .role-icon')).toBeNull();
  });

  const group = (name: string): HTMLElement => screen.getByRole('group', { name });
  const names = (element: HTMLElement): (string | null)[] => [...element.querySelectorAll('.model .name, .same .name')].map((item) => item.textContent);
  const spoken = (element: HTMLElement): (string | null)[] => [...element.querySelectorAll('.range')].map((item) => item.getAttribute('aria-label') ?? item.textContent);
  async function fromMenu(element: HTMLElement, button: string, pick: () => HTMLElement): Promise<void> {
    (element.querySelector<HTMLElement>(`[aria-label^="${button}"]`) ?? [...element.querySelectorAll('button')].find((item) => textOf(item) === button))!.click();
    await settle();
    pick().click();
    await settle(8);
  }
  const addModel = (element: HTMLElement, id: string) => fromMenu(element, 'Add a model', () => field(`[data-model="${id}"]`));

  it('shows a project with one model each as lists, and saves what is added, moved and removed', async () => {
    const save = spy('updateProject');
    start();
    await open();
    const coordinator = group('Models of the coordinator');
    const threads = group('Models of the sub-sessions');
    expect(names(coordinator)).toEqual(['kimi-k2.5']);
    expect(spoken(coordinator)).toEqual(['Thinking always High']);
    expect(spoken(threads)).toEqual(['Thinking always Medium']);

    await addModel(threads, 'plain');
    expect(names(threads)).toEqual(['kimi-k2.5', 'plain']);
    await fromMenu(threads, 'More for plain', () => screen.getByRole('menuitem', { name: 'Move up' }));
    expect(names(threads)).toEqual(['plain', 'kimi-k2.5']);
    await fromMenu(threads, 'More for plain', () => screen.getByRole('menuitem', { name: 'Remove' }));
    await fromMenu(threads, 'More for kimi-k2.5', () => screen.getByRole('menuitem', { name: 'Remove' }));
    const k2 = { model: 'kimi-k2.5', from: 'medium', to: 'medium' };
    expect(save.mock.calls.map((call) => call[1])).toEqual([
      { defaultThreadModels: [k2, { model: 'plain' }] },
      { defaultThreadModels: [{ model: 'plain' }, k2] },
      { defaultThreadModels: [k2] },
      { defaultThreadModels: [] },
    ]);
    expect(textOf(threads)).toContain('Same as the coordinator');
    expect(textOf(threads)).toContain('Now kimi-k2.5 · High');
  });

  it('reads the lists of a project that has them, and names the default model when nothing is chosen', async () => {
    Object.assign(atlas().detail, { coordinatorModels: [], coordinatorModel: undefined, coordinatorThinking: undefined, defaultThreadModels: [{ model: 'gone' }, { model: 'kimi-k2.5', from: 'low', to: 'high' }] });
    modelsStore().defaultModel = 'plain';
    start();
    await open({}, 'zh');
    expect(names(group('子会话的模型'))).toEqual(['gone', 'kimi-k2.5']);
    expect(textOf(group('子会话的模型'))).toContain('已不可用');
    expect(textOf(group('协调者的模型'))).toContain('应用的默认模型');
    expect(textOf(group('协调者的模型'))).toContain('目前是 plain');
  });

  it('saves limits, switches and the icon through the store', async () => {
    const save = spy('updateProject');
    start();
    await open();
    await choose('Sub-sessions at once', '4');
    await choose('Sub-sessions at once', 'No limit');
    screen.getByRole('switch', { name: msg('projectSettings.threads.continueAfterLimit') }).click();
    await settle(8);
    expect(save.mock.calls.map((call) => call[1])).toEqual([
      { maxConcurrentThreads: 4 },
      { maxConcurrentThreads: null },
      { continueAfterLimitReset: false },
    ]);
  });

  it('shows why a folder change was refused', async () => {
    const { DaemonApiError } = await import('../../../src/renderer/core/api');
    spy('updateProject', async () => { throw new DaemonApiError({ code: 40901, msg: 'busy', requestId: 'r' }); });
    start();
    await open({ onPickFolder: async () => '/Users/me/other' });
    screen.getByRole('button', { name: msg('projectSettings.folders.change') }).click();
    await settle();
    const folders = screen.getByRole('dialog', { name: msg('projectSettings.folders.change') });
    within(folders).getByRole('button', { name: 'Add folder' }).click();
    await settle(12);
    await vi.waitFor(() => expect(folders.isConnected).toBe(false));
    expect(textOf(screen.getByRole('alert'))).toBe(msg('projectSettings.errors.busy'));
    expect(calls.updateProject!.mock.calls[0]![1]).toEqual({ workspacePath: '/Users/me/other' });
  });

  it('adds and removes readable folders and archives the project', async () => {
    const grant = spy('grantProjectFileAccess');
    const revoke = spy('revokeProjectFileAccess');
    const archived = vi.fn();
    start();
    await open({ onPickFolder: async () => '/Users/me/docs', onArchived: archived });
    screen.getByRole('button', { name: msg('projectSettings.folders.add') }).click();
    await settle(12);
    expect(grant).toHaveBeenCalledWith('atlas', '/Users/me/docs');
    screen.getByRole('button', { name: msg('projectSettings.folders.removeNamed', { path: '/Users/me/docs' }) }).click();
    await settle(12);
    expect(revoke).toHaveBeenCalledWith('atlas', '/Users/me/docs');
    field('[data-action="archive"]').click();
    await settle(12);
    expect(archived).toHaveBeenCalledOnce();
    expect(atlas().detail.archivedAt).toBeDefined();
  });

  it('closes on Escape', async () => {
    const close = vi.fn();
    start();
    await open({ onClose: close });
    press(field('[data-tab="general"]'), 'Escape');
    expect(close).toHaveBeenCalledOnce();
  });
});

describe('sub-session templates', () => {
  const roleDialog = (): HTMLElement | null => document.querySelector('.role-dialog');
  const row = (name: string): HTMLElement => field(`.templates .dt-row[data-hint^="${name}"]`);

  async function pick(trigger: HTMLElement, item: string): Promise<void> {
    trigger.click();
    await settle();
    within([...document.querySelectorAll<HTMLElement>('.more-menu')].at(-1)!).getByText(item).click();
    await settle(8);
  }

  async function openRowMenu(target: HTMLElement): Promise<HTMLElement> {
    target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 120 }));
    await vi.waitFor(() => expect(document.querySelector('.role-row-menu')).not.toBeNull());
    return field('.role-row-menu');
  }

  async function pickFromRow(name: string, item: string): Promise<void> {
    within(await openRowMenu(row(name))).getByText(item).click();
    await vi.waitFor(() => expect(document.querySelector('.role-row-menu')).toBeNull());
    await settle(8);
  }

  it('lists the templates on their own page without a row menu button, and asks the coordinator for a new one or a change', async () => {
    const asked = vi.fn();
    start();
    await open({ tab: 'subSessions', onRolePrompt: asked });
    expect(textOf(field('[data-tab="subSessions"]'))).toBe('Sub-sessions');
    expect(textOf(row('Review'))).toContain('kimi-k2.5');
    expect(row('Review').querySelector('.dt-acts')).toBeNull();
    expect(within(row('Review')).queryByRole('button', { name: 'More' })).toBeNull();
    await pick(screen.getByRole('button', { name: 'Add a template' }), 'Have the coordinator create it');
    await pickFromRow('Review', 'Change with a prompt');
    expect(asked.mock.calls).toEqual([[{ mode: 'describe' }], [{ roleId: 'reviewer', mode: 'change' }]]);
  });

  it('opens a template from its model area too, and opens its actions menu from the keyboard', async () => {
    start();
    await open({ tab: 'subSessions' });
    row('Review').querySelector<HTMLElement>('.dt-meta')!.click();
    await settle(8);
    expect(roleDialog()!.querySelector<HTMLInputElement>('.role-name-input input')!.value).toBe('Review');
    press(roleDialog()!.querySelector('.role-name-input')!, 'Escape');
    await settle(8);
    expect(roleDialog()).toBeNull();

    const main = row('Review').querySelector<HTMLElement>('.dt-main')!;
    main.focus();
    main.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }));
    await settle();
    const menu = field('.role-row-menu');
    expect(textOf(menu)).toContain('Change with a prompt');
    press(menu, 'Escape');
    await vi.waitFor(() => expect(document.querySelector('.role-row-menu')).toBeNull());
    expect(document.activeElement).toBe(main);

    row('Review').querySelector<HTMLElement>('.dt-name')!.click();
    await settle(8);
    expect(roleDialog()!.querySelector<HTMLInputElement>('.role-name-input input')!.value).toBe('Review');
  });

  it('adds a template with the form', async () => {
    start();
    await open({ tab: 'subSessions' });
    await pick(screen.getByRole('button', { name: 'Add a template' }), 'Create it yourself');
    expect(textOf(roleDialog()!)).toContain('New template');
    type(roleDialog()!.querySelector<HTMLInputElement>('.role-name-input input')!, 'Designer');
    await settle();
    within(roleDialog()!).getByRole('button', { name: 'Save' }).click();
    await settle(12);
    expect(roleDialog()).toBeNull();
    expect(row('Designer')).toBeTruthy();
  });

  it('deletes a template only after it is confirmed', async () => {
    start();
    await open({ tab: 'subSessions' });
    const { current, settle: answer } = useConfirmDialog();
    await pickFromRow('Writing', 'Delete');
    expect(current.value?.title).toBe('Delete the template “Writing”?');
    answer(false);
    await settle(8);
    expect(row('Writing')).toBeTruthy();
    await pickFromRow('Writing', 'Delete');
    answer(true);
    await settle(12);
    expect(document.querySelector('.templates .dt-row[data-hint^="Writing"]')).toBeNull();
  });

  it('opens a template asked for, and Escape closes only that template', async () => {
    const close = vi.fn();
    start();
    await open({ tab: 'subSessions', roleId: 'reviewer', onClose: close });
    expect(roleDialog()!.querySelector<HTMLInputElement>('.role-name-input input')!.value).toBe('Review');
    press(roleDialog()!.querySelector('.role-name-input input')!, 'Escape');
    await settle(8);
    expect(roleDialog()).toBeNull();
    expect(close).not.toHaveBeenCalled();
  });

  it('says what a template is for when there is none', async () => {
    atlas().detail.roles = [];
    start();
    await open({ tab: 'subSessions' });
    expect(document.querySelector('.templates [data-empty="roles"]')).not.toBeNull();
  });

  it('sends a template request with current template context from the bottom bar and ignores empty input', async () => {
    const submit = vi.fn(async () => ({ promptId: 'p', userMessageId: 'm' }));
    (fake.api as Record<string, unknown>).submitPrompt = submit;
    start();
    await open({ tab: 'subSessions' });

    const input = field<HTMLInputElement>('.page-foot .ask-box input');
    expect(document.querySelector('.body .ask-box')).toBeNull();
    const sendButton = screen.getByRole('button', { name: msg('projectSettings.memory.send') }) as HTMLButtonElement;
    expect(sendButton.disabled).toBe(true);
    sendButton.click();
    type(input, '   ');
    await settle();
    press(input, 'Enter');
    await settle(8);
    expect(submit).not.toHaveBeenCalled();

    type(input, '把评审模板的模型换成 flash');
    await settle();
    press(input, 'Enter');
    await settle(8);
    expect(submit).toHaveBeenCalledTimes(1);
    const [session, prompt] = submit.mock.calls[0] as unknown as [string, { agentId: string; delivery: string; content: { text: string }[] }];
    expect([session, prompt.agentId, prompt.delivery]).toEqual([atlas().sessionId, 'main', 'queue']);
    expect(prompt.content[0]!.text).toContain('把评审模板的模型换成 flash');
    expect(prompt.content[0]!.text).toContain('Review');
    expect(prompt.content[0]!.text).toContain('reviewer');
    expect(input.value).toBe('');
  });

  it('sends from an empty template list and says so in the prompt context', async () => {
    atlas().detail.roles = [];
    const submit = vi.fn(async () => ({ promptId: 'p', userMessageId: 'm' }));
    (fake.api as Record<string, unknown>).submitPrompt = submit;
    start();
    await open({ tab: 'subSessions' });
    const input = field<HTMLInputElement>('.page-foot .ask-box input');
    type(input, '加一个写代码的模板');
    await settle();
    screen.getByRole('button', { name: msg('projectSettings.memory.send') }).click();
    await settle(8);
    expect(submit).toHaveBeenCalledTimes(1);
    const [, prompt] = submit.mock.calls[0] as unknown as [string, { content: { text: string }[] }];
    expect(prompt.content[0]!.text).toContain(msg('projectSettings.subSessions.noRolesContext'));
    expect(prompt.content[0]!.text).toContain('加一个写代码的模板');
  });
});

describe('notifications', () => {
  it('turns the rest off with the project switch and saves the whole choice', async () => {
    const save = spy('updateProject');
    start();
    await open({ tab: 'notifications' });
    screen.getByRole('switch', { name: msg('projectSettings.notifications.notifyMe') }).click();
    await settle(8);
    expect(save).toHaveBeenCalledWith('atlas', { notifications: { enabled: false, coordinator: true, threads: 'needs_you' } });
    const coordinator = screen.getByRole('switch', { name: msg('projectSettings.notifications.coordinator') }) as HTMLButtonElement;
    expect(coordinator.disabled).toBe(true);
    expect(coordinator.getAttribute('aria-checked')).toBe('true');
  });

  it('disables everything and links to the app settings when the app is silent', async () => {
    notificationsStore().notifyEnabled = false;
    const openApp = vi.fn();
    start();
    await open({ tab: 'notifications', onOpenAppSettings: openApp });
    expect(screen.getAllByRole('switch').every((item) => (item as HTMLButtonElement).disabled)).toBe(true);
    screen.getByRole('button', { name: msg('projectSettings.notifications.openAppSettings') }).click();
    expect(openApp).toHaveBeenCalledOnce();
  });

  it('keeps the last of two quick choices when the first answer is slow', async () => {
    const update = fake.api.updateProject!;
    const releases: (() => void)[] = [];
    spy('updateProject', async (...args: Parameters<typeof update>) => {
      await new Promise<void>((resolve) => { releases.push(resolve); });
      return update(...args);
    });
    start();
    await open({ tab: 'notifications' });
    const toggle = screen.getByRole('switch', { name: msg('projectSettings.notifications.coordinator') });
    toggle.click();
    await settle();
    toggle.click();
    await settle();
    expect(calls.updateProject).toHaveBeenCalledTimes(1);
    releases.shift()!();
    await settle(12);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    releases.shift()!();
    await settle(12);
    expect(atlas().detail.notifications?.coordinator).toBe(true);
  });
});

describe('memory', () => {
  it('lists notes with their first line and warns about a long MEMORY.md', async () => {
    atlas().memoryContent['MEMORY.md'] = `# Atlas\n${'- line\n'.repeat(235)}`;
    start();
    await open({ tab: 'memory' });
    expect(textOf(field('[data-note="MEMORY.md"]'))).toContain('Atlas');
    expect(screen.queryByText('MEMORY.md has 237 lines. Sub-sessions read only the first 200.')).not.toBeNull();
    expect(document.querySelectorAll('[data-note]').length).toBe(3);
  });

  it('opens, edits and saves a note, and asks before it deletes one', async () => {
    const save = spy('putProjectMemory');
    const remove = spy('deleteProjectMemory');
    start();
    await open({ tab: 'memory' });
    field('[data-note="ci-quirks.md"]').click();
    await settle(12);
    type(field('textarea'), 'New text');
    await settle();
    screen.getByRole('button', { name: msg('projectSettings.save') }).click();
    await settle(12);
    expect(save).toHaveBeenCalledWith('atlas', 'ci-quirks.md', 'New text');
    screen.getByRole('button', { name: msg('projectSettings.memory.delete') }).click();
    await settle();
    expect(remove).not.toHaveBeenCalled();
    screen.getByRole('button', { name: msg('projectSettings.memory.deleteNote') }).click();
    await settle(12);
    expect(remove).toHaveBeenCalledWith('atlas', 'ci-quirks.md');
    expect(document.querySelector('[data-note="ci-quirks.md"]')).toBeNull();
  });

  it('does not show one note’s change or failure on another note that was opened meanwhile', async () => {
    let refuse!: () => void;
    spy('putProjectMemory', () => new Promise((_resolve, reject) => { refuse = () => reject(new Error('disk full')); }));
    start();
    await open({ tab: 'memory' });
    field('[data-note="ci-quirks.md"]').click();
    await settle(12);
    type(field('textarea'), 'Mine');
    await settle();
    screen.getByRole('button', { name: msg('projectSettings.save') }).click();
    await settle(12);
    field('.back').click();
    await settle();
    field('[data-note="deploy-notes.md"]').click();
    await settle(12);
    const other = field<HTMLTextAreaElement>('textarea').value;
    type(field('textarea'), 'Other edit');
    await settle();
    expect((screen.getByRole('button', { name: msg('projectSettings.save') }) as HTMLButtonElement).disabled).toBe(false);
    refuse();
    await settle(12);
    expect(document.body.textContent).not.toContain('disk full');
    expect(other).toContain('Deploy the workers');
    field('.back').click();
    await settle();
    expect(textOf(field('[data-note="ci-quirks.md"]'))).toContain(msg('projectSettings.notSaved'));
  });

  it('stays where the user went when a new note finishes saving, and keeps what they typed since', async () => {
    const write = fake.api.putProjectMemory!;
    let release!: () => void;
    spy('putProjectMemory', async (...args: Parameters<typeof write>) => {
      await new Promise<void>((resolve) => { release = resolve; });
      return write(...args);
    });
    start();
    await open({ tab: 'memory' });
    field('[data-action="add"]').click();
    await settle();
    type(field('.field input'), 'steps');
    type(field('textarea'), 'One');
    await settle();
    screen.getByRole('button', { name: msg('projectSettings.save') }).click();
    await settle();
    field('.back').click();
    await settle();
    field('[data-note="ci-quirks.md"]').click();
    await settle(12);
    release();
    await settle(12);
    expect(screen.getByRole('heading', { name: 'ci-quirks.md' })).toBeDefined();
    expect(atlas().memoryContent['steps.md']).toBe('One');
  });

  const emptyIndex = (missing: boolean): void => {
    atlas().memoryContent['MEMORY.md'] = '';
    atlas().detail.memory = missing
      ? atlas().detail.memory.filter((entry) => !entry.isIndex)
      : atlas().detail.memory.map((entry) => (entry.isIndex ? { ...entry, size: 0 } : entry));
  };

  it.each([['empty', false], ['missing', true]] as const)('opens and writes MEMORY.md while it is %s', async (_name, missing) => {
    emptyIndex(missing);
    const save = spy('putProjectMemory');
    start();
    await open({ tab: 'memory' });
    expect(textOf(field('[data-note="MEMORY.md"]'))).toContain(msg('projectSettings.memory.emptyNote'));
    expect(document.body.textContent).not.toContain('Nothing yet');
    field('[data-note="MEMORY.md"]').click();
    await settle(12);
    type(field('textarea'), '# Atlas');
    await settle();
    screen.getByRole('button', { name: msg('projectSettings.save') }).click();
    await settle(12);
    expect(save.mock.calls).toEqual([['atlas', 'MEMORY.md', '# Atlas']]);
  });

  async function addNoteNamed(name: string, text: string): Promise<void> {
    await open({ tab: 'memory' });
    field('[data-action="add"]').click();
    await settle();
    type(field('.field input'), name);
    type(field('textarea'), text);
    await settle();
    screen.getByRole('button', { name: msg('projectSettings.save') }).click();
    await settle(16);
  }

  it.each(['MEMORY.md', 'memory'])('writes a new note named %s into the empty index', async (name) => {
    emptyIndex(false);
    const save = spy('putProjectMemory');
    start();
    await addNoteNamed(name, 'First fact');
    expect(save.mock.calls).toEqual([['atlas', 'MEMORY.md', 'First fact']]);
    expect(screen.getByRole('heading', { name: 'MEMORY.md' })).toBeDefined();
  });

  it('adds the text to an index that has content, unsaved, instead of replacing it or making a second one', async () => {
    const save = spy('putProjectMemory');
    const before = atlas().memoryContent['MEMORY.md']!;
    start();
    await addNoteNamed('MEMORY.md', 'One more fact');
    expect(save).not.toHaveBeenCalled();
    expect(field<HTMLTextAreaElement>('textarea').value).toBe(`${before.trimEnd()}\n\nOne more fact`);
    expect(screen.queryByText(msg('projectSettings.notSaved'))).not.toBeNull();
  });

  it('gives a new note a free file name', async () => {
    const save = spy('putProjectMemory');
    start();
    await open({ tab: 'memory' });
    field('[data-action="add"]').click();
    await settle();
    type(field('.field input'), 'ci quirks');
    type(field('textarea'), 'Text');
    await settle();
    screen.getByRole('button', { name: msg('projectSettings.save') }).click();
    await settle(12);
    expect(save).toHaveBeenCalledWith('atlas', 'ci-quirks-2.md', 'Text');
  });

  it('sends the request to the coordinator and marks the note it changed', async () => {
    const submit = vi.fn(async () => ({ promptId: 'p', userMessageId: 'm' }));
    (fake.api as Record<string, unknown>).submitPrompt = submit;
    start();
    await open({ tab: 'memory' });
    type(field('.ask-box input'), 'Forget the payment mock');
    await settle();
    screen.getByRole('button', { name: msg('projectSettings.memory.send') }).click();
    await settle(8);
    const [session, prompt] = submit.mock.calls[0] as unknown as [string, { agentId: string; content: { text: string }[] }];
    expect([session, prompt.agentId]).toEqual([atlas().sessionId, 'main']);
    expect(prompt.content[0]!.text).toContain('Forget the payment mock');
    const entry = atlas().detail.memory.find((item) => item.file === 'ci-quirks.md')!;
    entry.updatedAt = '2026-12-24T12:00:00.000Z';
    fake.emit({ type: 'projectUpdated', projectId: 'atlas', areas: ['memory'], updatedAt: entry.updatedAt });
    await settle(12);
    expect(textOf(field('[data-note="ci-quirks.md"]'))).toContain(msg('projectSettings.memory.justChanged'));
  });
});

describe('usage', () => {
  it('shows totals, the top ten by thread, a search and the roles', async () => {
    start();
    await open({ tab: 'usage' });
    expect(document.querySelectorAll('[data-row]').length).toBe(11);
    screen.getByRole('button', { name: containing('Show all') }).click();
    await settle();
    type(field('.find input'), 'checkout');
    await settle();
    expect([...document.querySelectorAll('[data-row]')].map((row) => textOf(row))).toEqual([
      expect.stringContaining('Fix checkout tests'),
    ]);
    screen.getByRole('tab', { name: msg('projectSettings.usage.byRole') }).click();
    await settle();
    expect(textOf(field('[data-row="role:implementer"]'))).toContain('Code changes');
    expect(document.querySelector('[data-row="coordinator"]')).not.toBeNull();
  });

  it('names a role that was deleted since', async () => {
    const usage = { input: 5, output: 5, cacheRead: 0, cacheCreation: 0, turns: 1, updatedAt: '2026-12-24T00:00:00.000Z' };
    spy('getProjectUsage', async () => ({
      threadsDone: 1, filesMade: 0, total: usage, coordinator: usage,
      threads: [{ sessionId: 's', threadId: 't', title: 'Old', role: 'copy-editor-2', roleName: 'Copy editor', status: 'done' as const, usage }],
      roles: [{ role: 'copy-editor-2', roleName: 'Copy editor', threads: 1, usage }],
    }));
    start();
    await open({ tab: 'usage' });
    expect(textOf(field('[data-row="s:t"]'))).toContain('Copy editor');
    screen.getByRole('tab', { name: msg('projectSettings.usage.byRole') }).click();
    await settle();
    expect(textOf(field('[data-row="role:copy-editor-2"]'))).toContain('Copy editor');
  });

  it('says so when nothing was used yet', async () => {
    const zero = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, turns: 0, updatedAt: '2026-12-24T00:00:00.000Z' };
    spy('getProjectUsage', async () => ({ threadsDone: 0, filesMade: 0, total: zero, coordinator: zero, threads: [], roles: [] }));
    start();
    await open({ tab: 'usage' });
    expect(document.querySelector('[data-empty="usage"]')).not.toBeNull();
    expect(document.querySelector('[role="table"]')).toBeNull();
  });
});

describe('deleting the project', () => {
  it('lists what is deleted, by name, and what stays before it deletes anything', async () => {
    const remove = spy('deleteProject');
    const deleted = vi.fn();
    start();
    render(DeleteProjectDialog, { projectId: 'atlas', onDeleted: deleted });
    await settle(12);
    const losses = [...document.querySelectorAll('[data-loss]')].map((item) => item.getAttribute('data-loss'));
    expect(losses).toEqual(['instructions', 'memory', 'roles', 'outcome', 'outputs', 'uploads', 'scripts']);
    expect(textOf(field('[data-loss="outcome"]'))).toContain(`Outcome, ${atlas().detail.outcome!.length} items`);
    expect(textOf(field('[data-loss="outputs"]'))).toContain(`${atlas().detail.outputs.length} files the sub-sessions made`);
    expect(textOf(field('[data-loss="memory"]'))).toContain('Memory, 3 notes');
    expect(textOf(field('[data-loss="outputs"]'))).toContain(atlas().detail.outputs[0]!.name);
    expect(screen.queryByText(msg('projectSettings.danger.chat'))).not.toBeNull();
    expect(remove).not.toHaveBeenCalled();
    field('[data-action="confirm"]').click();
    await settle(12);
    expect(remove).toHaveBeenCalledWith('atlas');
    expect(deleted).toHaveBeenCalledOnce();
  });

  it.each([
    ['no files made', { outcome: [], outputs: [] }, ['instructions', 'memory', 'roles', 'uploads', 'scripts']],
    ['an empty MEMORY.md only', { memory: [{ file: 'MEMORY.md', isIndex: true, size: 0, updatedAt: '2026-12-24T00:00:00.000Z' }] }, ['instructions', 'roles', 'outcome', 'outputs', 'uploads', 'scripts']],
    ['nothing at all', { instructions: ' ', memory: [], roles: [], outcome: [], outputs: [], files: [] }, ['settings']],
  ])('lists only what exists: %s', async (_name, patch, expected) => {
    Object.assign(atlas().detail, patch);
    if (expected.length === 1) atlas().scripts = [];
    start();
    render(DeleteProjectDialog, { projectId: 'atlas' });
    await settle(12);
    expect([...document.querySelectorAll('[data-loss]')].map((item) => item.getAttribute('data-loss'))).toEqual(expected);
  });

  it('cannot be confirmed when it is not known what would be lost', async () => {
    spy('getProject', async () => { throw new Error('offline'); });
    start();
    render(DeleteProjectDialog, { projectId: 'atlas' });
    await settle(12);
    expect(field<HTMLButtonElement>('[data-action="confirm"]').disabled).toBe(true);
  });
});
