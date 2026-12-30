// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, ref, type Component } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/markdown', () => ({
  Markdown: { props: ['text'], template: '<div>{{ text }}</div>' },
  createHistoryImageCache: () => ({}),
  HistoryImageCacheKey: Symbol('historyImageCache'),
}));

vi.mock('../../../src/renderer/client/client', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    useKimiWebClient: () => ({
      experimentalFlags: vue.ref({}),
      activeSessionId: vue.ref('session_atlas'),
      resolveImageUrl: (src: string) => src,
      skills: vue.ref([]),
      notify,
    }),
  };
});

vi.mock('../../../src/renderer/features/composer/Composer.vue', async () => {
  const vue = await import('vue');
  return {
    default: vue.defineComponent({
      name: 'Composer',
      props: ['placeholderText', 'thread', 'workingOverride'],
      emits: ['submit', 'steer', 'steerQueued', 'interrupt', 'selectPermission'],
      setup(props, { emit, expose }) {
        const input = vue.ref<HTMLTextAreaElement>();
        expose({ focus: () => input.value?.focus(), anyPopupOpen: false });
        return () => vue.h('div', { class: 'composer-stub' }, [
          vue.h('textarea', { ref: input, placeholder: props.placeholderText }),
          vue.h('button', { class: 'submit', onClick: () => emit('submit', { text: input.value?.value ?? '', attachments: [] }) }),
          ...['yolo', 'auto'].map((mode) =>
            vue.h('button', { class: `mode-${mode}`, 'aria-pressed': props.thread?.permission === mode, onClick: () => emit('selectPermission', mode) })),
        ]);
      },
    }),
  };
});

import type { AppProjectThread } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { useProjectPane } from '../../../src/renderer/client/composables';
import { approvalsStore, projectsStore, projectWorktreesStore, sessionsStore, warningsStore } from '../../../src/renderer/client/stores';
import { atlasProjectFixture, createFakeKimiWebApi, projectWorktreeFixture } from '../../../src/renderer/client/testing';
import { createKimiI18n } from '../../../src/renderer/i18n';
import ProjectChatNotices from '../../../src/renderer/features/projects/ProjectChatNotices.vue';
import ProjectThreadsPane from '../../../src/renderer/features/projects/ProjectThreadsPane.vue';
import ThreadView from '../../../src/renderer/features/projects/ThreadView.vue';
import { useCoordinatorSwitches } from '../../../src/renderer/features/projects/modelSwitches';
import { threadDeletionRequest } from '../../../src/renderer/features/projects/threadDeletion';
import { assistant, threadTurns, tool } from './fixtures/projectTurns';
import { projectActions } from '../../../src/renderer/client/composables/projectActions';
import { projectWorktreeActions } from '../../../src/renderer/client/composables/projectWorktreeActions';

const notify = vi.hoisted(() => vi.fn());
const fixture = atlasProjectFixture();
const { sessionId } = fixture;
const mounted: (() => void)[] = [];

function mount(component: Component, props: Record<string, unknown>) {
  const host = document.createElement('div');
  document.body.append(host);
  const live = ref(props);
  const app = createApp(defineComponent({ setup: () => () => h(component, live.value) }));
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  mounted.push(() => {
    app.unmount();
    host.remove();
  });
  return { host, live };
}

const threadOf = (id: string, overrides: Partial<AppProjectThread> = {}): AppProjectThread =>
  ({ ...fixture.threads.find((thread) => thread.id === id)!, ...overrides });

function view(thread: AppProjectThread, props: Record<string, unknown> = {}) {
  const events: unknown[][] = [];
  const record = (name: string) => (...args: unknown[]) => events.push([name, ...args]);
  const { host } = mount(ThreadView, {
    sessionId,
    thread,
    expanded: false,
    turns: threadTurns(),
    running: false,
    roles: fixture.detail.roles,
    projectName: 'Atlas Reader',
    onBack: record('back'),
    onExpand: record('expand'),
    onCollapse: record('collapse'),
    onSwitch: record('switch'),
    onOpenMessage: record('openMessage'),
    onOpenBrowserTab: record('openBrowserTab'),
    ...props,
  });
  return { host, events };
}

const byLabel = (host: ParentNode, label: string): HTMLElement => host.querySelector<HTMLElement>(`[aria-label^="${label}"]`)!;
const words = (element: Element | null): string => (element?.textContent ?? '').replaceAll(/\s+/g, ' ').trim();

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  localStorage.clear();
  Object.assign(useProjectPane(ref(sessionId)).state.value, { search: '', threadId: undefined, expandedThreadId: undefined, listFolded: {} });
  initClientApi(createFakeKimiWebApi({}, { projects: true }));
  sessionsStore().activeSessionId = sessionId;
  projectActions().setSessionThreads(sessionId, fixture.threads);
});

afterEach(() => {
  while (mounted.length > 0) mounted.pop()!();
  approvalsStore().questionsBySession = {};
  projectActions().resetProjects();
  sessionsStore().activeSessionId = null;
  resetClientApi();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('thread view', () => {
  it('goes back, expands, and says where the thread works', () => {
    const { host, events } = view(threadOf('tests'));
    expect(words(host.querySelector('.thread-view-place'))).toBe('agent/1224-a7f3');
    byLabel(host, 'Back to sub-sessions').click();
    byLabel(host, 'Move to the left').click();
    expect(events).toEqual([['back'], ['expand']]);
    expect(host.querySelector('[data-thread-view]')).not.toBeNull();
  });

  it('leads back to the project chat from the left side', () => {
    const { host, events } = view(threadOf('tests'), { expanded: true });
    const back = byLabel(host, 'Back to the project chat');
    expect(words(back)).toBe('Atlas Reader');
    back.click();
    expect(events).toEqual([['collapse']]);
    expect(host.querySelector('.project-thread-head')).not.toBeNull();
  });

  it('switches to another thread from its title', async () => {
    const { host, events } = view(threadOf('tests'));
    host.querySelector<HTMLElement>('.thread-title-pick')!.click();
    await vi.waitFor(() => expect(document.querySelector('.thread-switcher [role=option]')).not.toBeNull());
    document.querySelector<HTMLElement>('.thread-switcher [role=option]')!.click();
    expect(events).toEqual([['switch', 'node']]);
    await vi.waitFor(() => expect(document.querySelector('.thread-switcher')).toBeNull());
    expect(document.activeElement).toBe(host.querySelector('.thread-title-pick'));
  });

  it('renames in place, and Escape leaves the name alone', async () => {
    const update = vi.spyOn(projectActions(), 'updateThread').mockResolvedValue(threadOf('tests'));
    const { host } = view(threadOf('tests'));
    const openRename = async (): Promise<HTMLElement> => {
      byLabel(host, 'More').click();
      await nextTick();
      [...document.querySelectorAll<HTMLElement>('.thread-menu [role=menuitem]')].find((item) => words(item) === 'Rename')!.click();
      await nextTick();
      await nextTick();
      return host.querySelector<HTMLElement>('.thread-title-input')!;
    };
    const rename = async (value: string, key: string): Promise<void> => {
      const input = await openRename();
      input.textContent = value;
      input.dispatchEvent(new InputEvent('input', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      await nextTick();
    };
    await rename('Other', 'Escape');
    expect(update).not.toHaveBeenCalled();
    await rename('Checkout on CI', 'Enter');
    expect(update).toHaveBeenCalledWith(sessionId, 'tests', { title: 'Checkout on CI' });

    const field = await openRename();
    expect(field.getAttribute('contenteditable')).toBe('plaintext-only');
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
    await nextTick();
    expect(host.querySelector('.thread-title-input')).not.toBeNull();

    const range = document.createRange();
    range.selectNodeContents(field);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEvent, 'clipboardData', { value: { getData: () => '中文 名称\n第二行' } });
    field.dispatchEvent(pasteEvent);
    await nextTick();
    expect(field.textContent).toBe('中文 名称第二行');

    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await nextTick();
    expect(update).toHaveBeenCalledWith(sessionId, 'tests', { title: '中文 名称第二行' });
  });

  it('sends your words as the answer while the thread is asking', async () => {
    approvalsStore().questionsBySession = {
      [sessionId]: [{ questionId: 'q', sessionId, agentId: 'node', questions: [{ id: 'i', question: 'Which?', options: [{ id: 'a', label: 'A' }], allowOther: true }] }],
    } as never;
    const respond = vi.fn(async () => ({ outcome: 'answered', endedAt: '' }));
    initClientApi(createFakeKimiWebApi({ respondQuestion: respond } as never, { projects: true }));
    const submit = vi.spyOn(projectActions(), 'submitThreadPrompt');
    const { host } = view(threadOf('node'));
    const input = host.querySelector('textarea')!;
    expect(input.placeholder).toBe('Or write your own answer');
    input.value = 'Ask the mail team';
    host.querySelector<HTMLElement>('.submit')!.click();
    await nextTick();
    expect(respond).toHaveBeenCalledWith(sessionId, 'q', { answers: { i: { kind: 'other', text: 'Ask the mail team' } }, method: 'enter' });
    expect(submit).not.toHaveBeenCalled();
  });

  it.each([
    ['failed', 'This sub-session couldn’t finish', 'Retry now', 'retryThread', [sessionId, 'tests']],
    ['interrupted', 'This sub-session was interrupted', 'Continue', 'continueInterrupted', [sessionId, ['tests']]],
  ] as const)('offers the next step when a thread is %s', async (status, title, label, action, args) => {
    const run = vi.spyOn(projectActions(), action).mockResolvedValue(undefined as never);
    const { host } = view(threadOf('tests', { status, lastTurn: { outcome: status, reason: 'No database', at: '2026-12-24T10:00:00.000Z' } }));
    expect(words(host.querySelector('.thread-notice'))).toContain(title);
    [...host.querySelectorAll<HTMLElement>('.thread-notice button')].find((item) => words(item) === label)!.click();
    await nextTick();
    expect(run).toHaveBeenCalledWith(...args);
  });

  it('says that the folder was deleted, that a thread waits, and who stopped it', () => {
    const workspace = { ...threadOf('tests').workspace, link: 'missing' } as AppProjectThread['workspace'];
    expect(words(view(threadOf('tests', { workspace })).host.querySelector('.thread-notice'))).toContain('Commits are safe on agent/1224-a7f3.');
    expect(words(view(threadOf('tests', { status: 'queued', waitReason: { kind: 'disk' } })).host.querySelector('.thread-notice'))).toContain('Needs disk space');
    expect(words(view(threadOf('tests', { status: 'stopped', browser: undefined, lastTurn: { outcome: 'stopped', by: 'user', at: '' } })).host.querySelector('.thread-view-line'))).toBe('You stopped this sub-session');
  });

  it('shows an earlier model switch as plain history without promising to switch back', () => {
    const turns = threadTurns();
    const first = turns.find((turn) => turn.createdAt !== undefined)!;
    const { host } = view(threadOf('tests', {
      browser: undefined,
      modelSwitches: [{ from: 'kimi-k2.5', to: 'deepseek-v4.1-flash', reason: 'quota', at: first.createdAt!, resetsAt: first.createdAt! + 60_000 }],
    }), { turns });
    const line = host.querySelector<HTMLElement>('[data-kind="model"]')!;
    expect(words(line)).toBe('Continued with deepseek-v4.1-flash · kimi-k2.5 is out of quota');
    expect(host.querySelectorAll('[data-kind="model"]')).toHaveLength(1);
    expect(line.querySelector('.act-toggle')).toBeNull();
    expect(line.querySelector('.act-body')).toBeNull();
  });

  it('says in one plain line that the preferred model is used again', () => {
    const turns = threadTurns();
    const at = turns.at(-1)!.createdAt ?? '2026-12-24T10:00:00.000Z';
    const { host } = view(threadOf('tests', { modelSwitches: [{ from: 'flash', to: 'kimi-k2.5', reason: 'restored', at }] }), { turns });
    const line = host.querySelector<HTMLElement>('[data-kind="model"]')!;
    expect(words(line)).toBe('Back to kimi-k2.5');
    expect(line.querySelector('button')).toBeNull();
  });

  it('waits for the network by itself, and tries again when asked', async () => {
    const retry = vi.spyOn(projectActions(), 'retryThread').mockResolvedValue(threadOf('tests'));
    const { host } = view(threadOf('tests', { status: 'queued', waitReason: { kind: 'offline' } }));
    const notice = host.querySelector('.thread-notice')!;
    expect([...notice.querySelectorAll('b, p, button')].map(words)).toEqual(['Waiting for the network', 'Goes on by itself.', 'Retry now']);
    notice.querySelector<HTMLElement>('button')!.click();
    await nextTick();
    expect(retry).toHaveBeenCalledWith(sessionId, 'tests');
  });

  it('shows the mode that applies, and sends a choice of its own', () => {
    const update = vi.spyOn(projectActions(), 'updateThread').mockResolvedValue(threadOf('tests'));
    const pressed = (host: HTMLElement) => host.querySelector('[class^="mode-"][aria-pressed="true"]')?.className;
    const choose = (host: HTMLElement, mode: string) => host.querySelector<HTMLElement>(`.mode-${mode}`)!.click();

    const following = view(threadOf('tests', { effectivePermissionMode: 'auto' })).host;
    expect(pressed(following)).toBe('mode-auto');
    choose(following, 'auto');
    expect(update).not.toHaveBeenCalled();
    choose(following, 'yolo');
    expect(update).toHaveBeenLastCalledWith(sessionId, 'tests', { permissionMode: 'yolo' });

    const own = view(threadOf('tests', { permissionMode: 'auto', effectivePermissionMode: 'auto' })).host;
    choose(own, 'auto');
    expect(update).toHaveBeenLastCalledWith(sessionId, 'tests', { permissionMode: 'auto' });
  });

  it('says nothing about read-only and offers no "Allow changes", whatever the role, also for a thread an earlier version made read-only', async () => {
    const roles = fixture.detail.roles.map((role) =>
      role.id === 'reviewer' ? { ...role, access: { off: ['edit' as const, 'commands' as const], servers: {}, newServers: true } } : role);
    const former = { ...threadOf('tests', { role: 'implementer', roleName: 'Implementer' }), readOnly: true } as AppProjectThread;
    for (const thread of [threadOf('tests', { role: 'reviewer', roleName: 'Reviewer' }), former]) {
      const { host } = view(thread, { roles });
      expect(host.textContent).not.toMatch(/read-only/i);
      byLabel(host, 'More').click();
      await vi.waitFor(() => expect(document.querySelector('.thread-menu')).not.toBeNull());
      expect([...document.querySelectorAll<HTMLElement>('.thread-menu .ui-menu-item')].map(words)).not.toContain('Allow changes');
      byLabel(host, 'More').click();
      await vi.waitFor(() => expect(document.querySelector('.thread-menu')).toBeNull());
    }
  });

  it('mounts the body of a folded tool run only once it opens, and keeps what was open in it', async () => {
    const shell = (command: string) => tool('Bash', { command }, undefined, { output: [`out of ${command}`] });
    const turn = assistant([shell('one'), shell('two'), 'Done.']);
    const { host } = view(threadOf('tests'), { turns: [...threadTurns(), turn], highlightMessageId: turn.id });
    await vi.waitFor(() => expect(host.querySelector(`[data-turn-id="${turn.id}"]`)!.className).toContain('is-marked'));
    const run = host.querySelector<HTMLElement>(`[data-turn-id="${turn.id}"] .activity-run`)!;
    const head = run.querySelector<HTMLElement>('.ar-head')!;
    expect(head.getAttribute('aria-expanded')).toBe('false');
    expect(run.querySelector('.ar-body')).toBeNull();

    head.click();
    await nextTick();
    expect(run.querySelectorAll('.ar-body .tool-line')).toHaveLength(2);
    await vi.waitFor(() => expect(run.querySelector('.ar-body')!.classList).toContain('open'));
    run.querySelector<HTMLElement>('.tl-car')!.click();
    await nextTick();
    expect(run.querySelectorAll('.tool-line.open')).toHaveLength(1);

    head.click();
    await vi.waitFor(() => expect(run.querySelector('.ar-body')).toBeNull());
    head.click();
    await nextTick();
    expect(run.querySelectorAll('.tool-line.open')).toHaveLength(1);
  });

  it('opens the browser page it uses', () => {
    const { host, events } = view(threadOf('tests'));
    host.querySelector<HTMLElement>('.thread-view-line button')!.click();
    expect(events[0]?.[0]).toBe('openBrowserTab');
  });

  it('asks the project chat to show the other side of a message', () => {
    const { host, events } = view(threadOf('tests'));
    host.querySelector<HTMLElement>('[data-message-id="m4"] .pm-name')!.click();
    expect(events).toEqual([['openMessage', 'm4']]);
  });

  it('stops with Escape pressed twice while working', () => {
    const cancel = vi.spyOn(projectActions(), 'stopThread').mockResolvedValue(undefined as never);
    const { host } = view(threadOf('tests'), { running: true });
    const root = host.querySelector('.thread-view')!;
    for (let count = 0; count < 2; count += 1) root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(cancel).toHaveBeenCalledWith(sessionId, 'tests');
  });
});

describe('threads pane', () => {
  it('opens a thread from the list and comes back to the same search', async () => {
    const pane = useProjectPane(ref(sessionId));
    const { host } = mount(ProjectThreadsPane, { sessionId, projectId: fixture.detail.id });
    pane.state.value.search = 'checkout';
    await nextTick();
    host.querySelector<HTMLElement>('[data-thread-row="tests"]')!.click();
    await nextTick();
    expect(words(host.querySelector('.thread-title-pick'))).toBe('Fix checkout tests');
    byLabel(host, 'Back to sub-sessions').click();
    await nextTick();
    expect(host.querySelector<HTMLInputElement>('.thread-find input')!.value).toBe('checkout');
  });

  it('counts the files left in the worktree of a finished thread', async () => {
    const store = projectWorktreesStore();
    const inspect = vi.spyOn(projectWorktreeActions(), 'inspect').mockImplementation(async (_id, ids) => ids.map((worktreeId) => ({
      worktreeId, checked: true, uncommittedFiles: ['a.md', 'b.md'], unmergedCommits: 0, mergeInProgress: false, submoduleWork: false, inUse: false,
    })));
    const thread = fixture.threads.find((item) => item.workspace?.kind === 'worktree')!;
    const worktreeId = thread.workspace?.kind === 'worktree' ? thread.workspace.worktreeId : '';
    projectActions().setSessionThreads(sessionId, [{ ...thread, status: 'idle', statusNote: undefined, lastSummary: undefined }]);
    store.inventoryById = { [fixture.detail.id]: { ...fixture.worktrees, items: [projectWorktreeFixture({ id: worktreeId, state: 'kept', keptReason: 'uncommitted' })] } };
    const { host } = mount(ProjectThreadsPane, { sessionId, projectId: fixture.detail.id });
    expect(words(host.querySelector('.thread-row'))).toContain('Files left');
    await vi.waitFor(() => expect(words(host.querySelector('.thread-row'))).toContain('2 files left'));
    expect(inspect).toHaveBeenCalledExactlyOnceWith(fixture.detail.id, [worktreeId]);
    store.inventoryById = {};
  });

  it('starts an empty thread and puts the cursor in its composer', async () => {
    const { host } = mount(ProjectThreadsPane, { sessionId, projectId: fixture.detail.id });
    byLabel(host, 'New sub-session').click();
    await vi.waitFor(() => expect(host.querySelector('.thread-title-pick')).not.toBeNull());
    expect(words(host.querySelector('.thread-title-pick'))).toBe('New sub-session');
    await vi.waitFor(() => expect(document.activeElement).toBe(host.querySelector('textarea')));
  });

  it.each([
    [{ requested: 'old', used: 'new' }, 'The model old is no longer available. This sub-session uses new.'],
    [{ requested: 'old' }, 'The model old is no longer available. Choose another one for this sub-session.'],
    [{ requested: 'new', used: 'new', droppedThinking: 'max' }, 'new doesn’t support the effort max, so the sub-session uses its default.'],
  ])('says so when a new thread cannot use the chosen model: %j', async (fallback, title) => {
    const warn = vi.spyOn(warningsStore(), 'pushWarning');
    vi.spyOn(projectActions(), 'createThread').mockResolvedValue({ ...threadOf('tests'), modelFallback: { setting: 'default_thread_model', ...fallback } });
    const { host } = mount(ProjectThreadsPane, { sessionId, projectId: fixture.detail.id });
    byLabel(host, 'New sub-session').click();
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith({ severity: 'warning', title }));
  });

  it('asks before deleting a thread from the row context menu', async () => {
    const remove = vi.spyOn(projectActions(), 'deleteThread').mockResolvedValue(undefined as never);
    const { host } = mount(ProjectThreadsPane, { sessionId, projectId: fixture.detail.id });
    host.querySelector('[data-thread-row="node"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(document.querySelector('.thread-menu')).not.toBeNull());
    [...document.querySelectorAll<HTMLElement>('.thread-menu [role=menuitem]')].at(-1)!.click();
    await nextTick();
    expect(threadDeletionRequest.value).toMatchObject({ projectId: fixture.detail.id, sessionId, threadIds: ['node'] });
    expect(remove).not.toHaveBeenCalled();
    threadDeletionRequest.value!.finish([]);
  });

  it('asks the same way from the menu of an open thread', async () => {
    const remove = vi.spyOn(projectActions(), 'deleteThread').mockResolvedValue(undefined as never);
    useProjectPane(ref(sessionId)).openThread('d5');
    const { host } = mount(ProjectThreadsPane, { sessionId, projectId: fixture.detail.id });
    await nextTick();
    byLabel(host, 'More').click();
    await nextTick();
    [...document.querySelectorAll<HTMLElement>('.thread-menu [role=menuitem]')].at(-1)!.click();
    await nextTick();
    expect(threadDeletionRequest.value?.threadIds).toEqual(['d5']);
    expect(remove).not.toHaveBeenCalled();
    threadDeletionRequest.value!.finish([]);
  });
});

describe('notices in the project chat', () => {
  it('counts interrupted threads and those waiting for disk space', async () => {
    const run = vi.spyOn(projectActions(), 'continueInterrupted').mockResolvedValue(undefined as never);
    const free = vi.fn();
    const { host } = mount(ProjectChatNotices, { sessionId, onFreeUpSpace: free });
    const [interrupted, disk] = host.querySelectorAll<HTMLElement>('.thread-notice');
    expect(words(interrupted!)).toBe('3 sub-sessions were interrupted Their files are as they left them. Continue all'.replace('interrupted Their', 'interruptedTheir').replace('them. Continue', 'them.Continue'));
    expect(words(disk!)).toContain('1 sub-session is waiting. It starts by itself when there is room.');
    interrupted!.querySelector('button')!.click();
    disk!.querySelector('button')!.click();
    await nextTick();
    expect(run).toHaveBeenCalledWith(sessionId, undefined);
    expect(free).toHaveBeenCalledOnce();
  });
});

describe('the coordinator without a model it can use', () => {
  const store = projectsStore();
  const project = (summary: object): void => {
    sessionsStore().sessions = [{ id: sessionId, projectId: fixture.detail.id, cwd: '/work' }] as never;
    projectActions().setSessionThreads(sessionId, []);
    store.projects = [{ id: fixture.detail.id, coordinatorSessionId: sessionId, ...summary }] as never;
  };

  it('waits for the network by itself, and tries again when asked', async () => {
    const retry = vi.spyOn(projectActions(), 'retryCoordinator').mockResolvedValue();
    project({ waitReason: { kind: 'offline' } });
    const { host } = mount(ProjectChatNotices, { sessionId });
    expect([...host.querySelectorAll('b, p, button')].map(words)).toEqual(['Waiting for the network', 'Goes on by itself.', 'Retry now']);
    host.querySelector<HTMLElement>('.thread-notice button')!.click();
    await nextTick();
    expect(retry).toHaveBeenCalledWith(fixture.detail.id);
    project({});
    await nextTick();
    expect(host.querySelector('.thread-notice')).toBeNull();
  });

  it('has its own switches of model beside the turns of the project chat, and no other session has them', () => {
    const turns = threadTurns();
    const at = turns[0]!.createdAt!;
    project({ modelSwitches: [{ from: 'a', to: 'b', reason: 'failed', at }] });
    const switches = (id: string) => [...useCoordinatorSwitches({ sessionId: () => id, turns: () => turns, hasEarlierTurns: () => false }).value.keys()];
    expect(switches(sessionId)).toHaveLength(1);
    expect(switches('another')).toEqual([]);
  });

  it('says when its usage limit resets', () => {
    project({ continueAfterLimitReset: false, waitReason: { kind: 'usage_limit', resumeAt: new Date(new Date().setHours(23, 58, 0, 0)).toISOString() } });
    const { host } = mount(ProjectChatNotices, { sessionId });
    expect([...host.querySelectorAll('b, p, button')].map(words)).toEqual(['Usage limit reached', 'Continues 23:58', 'Retry now']);
  });
});

describe('opening a thread at a message', () => {
  const [brief, ...rest] = threadTurns();

  function openAt(messageId: string) {
    const revealed = vi.fn();
    const { host, live } = mount(ThreadView, {
      sessionId, thread: threadOf('tests'), expanded: false, turns: [brief!], running: false, roles: [], highlightMessageId: messageId, onRevealed: revealed,
    });
    const settle = async (): Promise<void> => { for (let i = 0; i < 8; i++) await nextTick(); };
    const arrive = async (): Promise<void> => {
      live.value = { ...live.value, turns: [brief!, ...rest] };
      await settle();
    };
    return { host, revealed, settle, arrive };
  }

  it('waits for the message', async () => {
    const { host, revealed, settle, arrive } = openAt('m4');
    await settle();
    expect(revealed).not.toHaveBeenCalled();
    await arrive();
    expect(revealed).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-message-id="m4"]')!.className).toContain('is-marked');
  });

  it('gives up once the user scrolls', async () => {
    const { host, revealed, settle, arrive } = openAt('m4');
    await settle();
    host.querySelector('.thread-view-scroll')!.dispatchEvent(new WheelEvent('wheel', { deltaY: -40 }));
    await arrive();
    expect(revealed).toHaveBeenCalledTimes(1);
    expect(host.querySelector('.is-marked')).toBeNull();
  });
});
