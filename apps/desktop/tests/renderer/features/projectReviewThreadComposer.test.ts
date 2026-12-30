// @vitest-environment jsdom
import { createApp, h, nextTick, type App, type ComponentInternalInstance, type VNode } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { atlasProjectFixture, createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import { createKimiI18n } from '../../../src/renderer/i18n';

const toggles = vi.hoisted(() => ({ swarm: vi.fn(), plan: vi.fn(), goal: vi.fn(), command: vi.fn(), cancelMain: vi.fn(), setPermission: vi.fn(), locale: 'en' as 'en' | 'zh' }));

vi.mock('../../../src/renderer/markdown', () => ({ Markdown: { template: '<div />' }, createHistoryImageCache: () => ({}), HistoryImageCacheKey: Symbol('cache') }));

vi.mock('../../../src/renderer/client/client', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const vue = await import('vue');
  return {
    ...actual,
    useKimiWebClient: () => ({
      activeSessionId: vue.ref('session_atlas'),
      activity: vue.ref('idle'),
      working: vue.ref(false),
      activeSessionEnvironment: vue.ref('local'),
      isStartingFirstPrompt: vue.ref(false),
      inFlight: vue.ref(false),
      queued: vue.ref([]),
      sessionMentionCandidates: vue.ref([]),
      searchSessionMentions: vi.fn(async () => []),
      uploadImage: vi.fn(),
      status: vue.ref({}),
      thinking: vue.ref('high'),
      planMode: vue.ref(false),
      planArmed: vue.ref(false),
      swarmMode: vue.ref(false),
      towerMode: vue.ref(false),
      goalMode: vue.ref(false),
      goal: vue.ref(null),
      activationBadges: vue.ref([]),
      models: vue.ref([]),
      recentModelIds: vue.ref([]),
      skills: vue.ref([
        { name: 'stamp', description: 'Put a stamp on it', source: 'project', path: '/w/stamp/SKILL.md' },
        { name: 'route', description: 'Find the way', source: 'user', path: '/w/route/SKILL.md' },
      ]),
      compact: toggles.command,
      activateSkill: toggles.command,
      cancelScheduledCompaction: toggles.cancelMain,
      skillsLoaded: vue.ref(true),
      chatGateVerdict: vue.ref(null),
      experimentalFlags: vue.ref({}),
      promptPrediction: vue.ref(null),
      acceptPromptPrediction: vi.fn(() => null),
      handlePromptPredictionInput: vi.fn(),
      handlePromptPredictionSubmit: vi.fn(),
      notify: vi.fn(),
      toggleGoalMode: toggles.goal,
      togglePlanMode: toggles.plan,
      toggleSwarmMode: toggles.swarm,
      toggleTowerMode: vi.fn(),
      setThinking: vi.fn(),
      setPermission: toggles.setPermission,
      selectModel: vi.fn(),
    }),
  };
});

import type { AppProjectThread, KimiWebApi } from '../../../src/renderer/core/api';
import type { ChatTurn } from '../../../src/renderer/core/client/types';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { agentStatesStore, approvalsStore, modelsStore, sessionsStore, warningsStore } from '../../../src/renderer/client/stores';
import { discardStashedEditorState, liveComposerEditorFor } from '../../../src/renderer/editor/runtime';
import ChatPane from '../../../src/renderer/features/chat/ChatPane.vue';
import ThreadView from '../../../src/renderer/features/projects/ThreadView.vue';
import { projectActions } from '../../../src/renderer/client/composables/projectActions';

const fixture = atlasProjectFixture();
const { sessionId } = fixture;
let app: App | undefined;
let host: HTMLDivElement;
let api: KimiWebApi;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [new DOMRect()] });
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() });
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () => ({ font: '', measureText: (text: string) => ({ width: text.length * 8 }) }),
  });
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: false, media, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
    clear: () => storage.clear(),
    key: (index: number) => [...storage.keys()][index] ?? null,
    get length() { return storage.size; },
  });
  api = createFakeKimiWebApi({}, { projects: true });
  initClientApi(api);
  sessionsStore().activeSessionId = sessionId;
  modelsStore().setSkillsForSession(sessionId, [
    { name: 'stamp', description: 'Put a stamp on it', source: 'project', path: '/w/stamp/SKILL.md' },
    { name: 'route', description: 'Find the way', source: 'user', path: '/w/route/SKILL.md' },
  ] as never);
  modelsStore().skillsFetchedBySession = { [sessionId]: true };
  projectActions().setSessionThreads(sessionId, fixture.threads);
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(async () => {
  app?.unmount();
  await nextTick();
  discardStashedEditorState(`project-thread:${sessionId}:tests`);
  host?.remove();
  approvalsStore().questionsBySession = {};
  agentStatesStore().resetAgentStates();
  toggles.locale = 'en';
  projectActions().resetProjects();
  sessionsStore().activeSessionId = undefined;
  resetClientApi();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function findChatPane(root: VNode): ComponentInternalInstance {
  const queue: unknown[] = [root];
  while (queue.length > 0) {
    const node = queue.shift() as VNode | undefined;
    if (node?.component) {
      if (node.type === ChatPane) return node.component;
      queue.push(node.component.subTree);
    }
    if (Array.isArray(node?.children)) queue.push(...node.children);
  }
  throw new Error('no ChatPane');
}

async function openThread(id: string, turns: ChatTurn[] = [], overrides: Partial<AppProjectThread> = {}) {
  const thread = { ...fixture.threads.find((item) => item.id === id)!, status: 'idle' as const, ...overrides };
  app = createApp({ render: () => h(ThreadView, { sessionId, thread, expanded: false, turns, running: false, roles: fixture.detail.roles }) });
  app.use(createKimiI18n({ locale: toggles.locale }));
  app.config.errorHandler = () => {};
  app.config.warnHandler = () => {};
  app.mount(host);
  await nextTick();
  await vi.waitFor(() => expect(liveComposerEditorFor(`project-thread:${sessionId}:${id}`)).toBeDefined());
  const input = host.querySelector<HTMLElement>('[contenteditable="true"]')!;
  const editor = liveComposerEditorFor(`project-thread:${sessionId}:${id}`)!;
  return {
    text: () => editor.getText(),
    async type(value: string) {
      editor.insertTextAt(0, value);
      for (let i = 0; i < 5; i += 1) await nextTick();
    },
    async send(value: string) {
      editor.insertTextAt(0, value);
      await nextTick();
      expect(editor.getText()).toBe(value);
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      for (let i = 0; i < 20; i += 1) {
        await Promise.resolve();
        await nextTick();
      }
    },
  };
}

it("puts a quoted passage of a thread into that thread's own composer", async () => {
  const { text } = await openThread(fixture.threads[0]!.id, [{ id: 'a1', role: 'assistant', text: 'Coupons end early', createdAt: '2026-12-24T00:00:00.000Z' } as ChatTurn]);
  const chat = findChatPane(app!._instance!.subTree);
  chat.emit('quoteAction', { action: 'comment', quote: 'Coupons end early', comment: 'why?' });
  await vi.waitFor(() => expect(text()).toContain('Coupons end'));
});

describe('the permissions of a thread', () => {
  it('has the menu of the project chat with two modes, and changes only this thread', async () => {
    const update = vi.spyOn(api, 'updateSessionThread');
    await openThread('tests', [], { role: undefined, effectivePermissionMode: 'yolo' });
    const pill = host.querySelector<HTMLElement>('.perm-pill')!;
    expect(pill.getAttribute('aria-label')).toBe('Ask When Needed');
    expect(host.querySelector('.read-only-note')).toBeNull();
    pill.click();
    await nextTick();
    const options = [...host.querySelectorAll<HTMLElement>('.perm-dropdown [role="menuitemradio"]')];
    expect(options.map((item) => [item.querySelector('.pd-name')?.textContent, item.getAttribute('aria-checked')])).toEqual([
      ['Ask When Needed', 'true'],
      ['Never Ask', 'false'],
    ]);
    options[1]!.click();
    await vi.waitFor(() => expect(update).toHaveBeenCalledWith(sessionId, 'tests', { permissionMode: 'auto' }));
    expect(toggles.setPermission).not.toHaveBeenCalled();
  });

  it('has no read-only note, also for a thread that an earlier version made read-only', async () => {
    await openThread('tests', [], { role: undefined, readOnly: true } as Partial<AppProjectThread>);
    expect(host.querySelector('.perm-pill')).not.toBeNull();
    expect(host.querySelector('.read-only-note')).toBeNull();
    expect(host.textContent).not.toContain('Read-only');
  });
});

describe('review: typing in the composer of a thread', () => {
  it('sends to that thread', async () => {
    const submit = vi.spyOn(api, 'submitPrompt').mockResolvedValue({ acceptedAs: 'turn' } as never);
    const composer = await openThread('tests');
    await composer.send('please add a test');
    expect(submit.mock.calls.map(([sid, request]) => [sid, request.agentId, request.content])).toEqual([
      [sessionId, 'tests', [{ type: 'text', text: 'please add a test' }]],
    ]);
    expect(composer.text()).toBe('');
  });

  it('keeps the text, or gives it back, when sending fails', async () => {
    vi.spyOn(api, 'submitPrompt').mockRejectedValue(new Error('offline'));
    const composer = await openThread('tests');
    await composer.send('a long answer I do not want to type again');
    expect(composer.text()).toBe('a long answer I do not want to type again');
  });

  it('gives the text back next to what was typed in the meantime', async () => {
    let fail!: (error: Error) => void;
    vi.spyOn(api, 'submitPrompt').mockReturnValue(new Promise((_, reject) => { fail = reject; }));
    const composer = await openThread('tests');
    await composer.send('first message');
    expect(composer.text()).toBe('');
    liveComposerEditorFor(`project-thread:${sessionId}:tests`)!.insertTextAt(0, 'second thought');
    await nextTick();
    fail(new Error('offline'));
    await vi.waitFor(() => expect(composer.text()).toMatch(/^second thought\s+first message$/));
  });

  it('keeps the text for later when the thread was closed before sending failed', async () => {
    let fail!: (error: Error) => void;
    vi.spyOn(api, 'submitPrompt').mockReturnValue(new Promise((_, reject) => { fail = reject; }));
    await (await openThread('tests')).send('first message');
    const before = warningsStore().warnings.length;
    app!.unmount();
    fail(new Error('offline'));
    await vi.waitFor(() => expect(warningsStore().warnings.length).toBeGreaterThan(before));
    const composer = await openThread('tests');
    expect(composer.text()).toBe('first message');
  });

  it('says that sending failed', async () => {
    vi.spyOn(api, 'submitPrompt').mockRejectedValue(new Error('offline'));
    const before = warningsStore().warnings.length;
    const composer = await openThread('tests');
    await composer.send('hello');
    expect(warningsStore().warnings.length).toBeGreaterThan(before);
  });

  it('does not lose an own answer to a question that was answered elsewhere at the same moment', async () => {
    const { DaemonApiError } = await import('../../../src/renderer/core/api');
    approvalsStore().questionsBySession = {
      [sessionId]: [{ questionId: 'q1', sessionId, agentId: 'tests', questions: [{ id: 'a', question: 'Which one?', options: [{ id: 'x', label: 'X' }] }] } as never],
    };
    vi.spyOn(api, 'respondQuestion').mockRejectedValue(new DaemonApiError({ code: 40902, msg: 'already resolved', requestId: 'r' }));
    const submit = vi.spyOn(api, 'submitPrompt').mockResolvedValue({ acceptedAs: 'turn' } as never);
    const composer = await openThread('tests');
    await composer.send('neither, use the third library');
    expect(composer.text()).toBe('');
    expect(submit.mock.calls.map(([, request]) => [request.agentId, request.content])).toEqual([['tests', [{ type: 'text', text: 'neither, use the third library' }]]]);
  });

  it('gives an own answer back when it could not be sent', async () => {
    approvalsStore().questionsBySession = {
      [sessionId]: [{ questionId: 'q1', sessionId, agentId: 'tests', questions: [{ id: 'a', question: 'Which one?', options: [{ id: 'x', label: 'X' }] }] } as never],
    };
    vi.spyOn(api, 'respondQuestion').mockRejectedValue(new Error('offline'));
    const submit = vi.spyOn(api, 'submitPrompt').mockResolvedValue({ acceptedAs: 'turn' } as never);
    const composer = await openThread('tests');
    await composer.send('neither');
    expect(composer.text()).toBe('neither');
    expect(submit).not.toHaveBeenCalled();
  });

  it.each(['/review', '/unknown'])('sends %s to the thread as plain text', async (value) => {
    const submit = vi.spyOn(api, 'submitPrompt').mockResolvedValue({ acceptedAs: 'turn' } as never);
    const composer = await openThread('tests');
    await composer.send(value);
    expect(composer.text()).toBe('');
    expect(submit.mock.calls.map(([, request]) => [request.agentId, request.content])).toEqual([['tests', [{ type: 'text', text: value }]]]);
    expect(toggles.plan).not.toHaveBeenCalled();
    expect(toggles.goal).not.toHaveBeenCalled();
  });

  it.each(['/plan', '/goal ship it'])('keeps %s in the box: a thread has no modes, and it is not sent', async (value) => {
    const submit = vi.spyOn(api, 'submitPrompt').mockResolvedValue({ acceptedAs: 'turn' } as never);
    const composer = await openThread('tests');
    await composer.send(value);
    expect(composer.text()).toBe(value);
    expect(submit).not.toHaveBeenCalled();
    expect(toggles.plan).not.toHaveBeenCalled();
    expect(toggles.goal).not.toHaveBeenCalled();
    expect(toggles.swarm).not.toHaveBeenCalled();
  });
});

describe('commands in the composer of a thread', () => {
  const options = () => [...host.querySelectorAll('[role="option"]')].map((item) => [
    item.querySelector('.slash-name')?.textContent,
    item.querySelector('.slash-desc')?.textContent,
  ]);
  const setState = (state: Record<string, unknown>) => agentStatesStore().setState(sessionId, 'tests', {
    status: 'idle', compacting: false, planMode: false, swarmMode: false, towerMode: false, ...state,
  } as never);

  it.each([
    ['en', 'Compact the conversation history'],
    ['zh', '压缩会话历史'],
  ] as const)('offers /compact and the skills only (%s)', async (locale, description) => {
    toggles.locale = locale;
    const composer = await openThread('tests');
    await composer.type('/');
    await vi.waitFor(() => expect(options()).toHaveLength(3));
    expect(options()[0]).toEqual(['compact', description]);
    expect(options().slice(1).toSorted()).toEqual([['route', 'Find the way'], ['stamp', 'Put a stamp on it']]);
  });

  it('compacts that thread only and leaves the project chat alone', async () => {
    const compact = vi.spyOn(api, 'compactSession').mockResolvedValue({ acceptedAs: 'compact', promptId: 'c1' });
    const composer = await openThread('tests');
    await composer.send('/compact keep the test names');
    expect(compact.mock.calls).toEqual([[sessionId, 'keep the test names', 'tests']]);
    expect(composer.text()).toBe('');
    expect(toggles.command).not.toHaveBeenCalled();
  });

  it('gives the text back and says why when the thread cannot be compacted', async () => {
    const { DaemonApiError } = await import('../../../src/renderer/core/api');
    vi.spyOn(api, 'compactSession').mockRejectedValue(new DaemonApiError({ code: 40910, msg: 'No messages to compact', requestId: 'r' }));
    const composer = await openThread('tests');
    await composer.send('/compact keep the test names');
    await vi.waitFor(() => expect(composer.text()).toBe('/compact keep the test names'));
    expect(warningsStore().warnings.at(-1)?.title).toBe('Session is busy — wait for the current turn to finish, then compact again.');
  });

  it('shows the progress of a compaction, whoever started it, and stops or cancels only that one', async () => {
    const compact = vi.spyOn(api, 'compactSession').mockResolvedValue({ acceptedAs: 'compact', promptId: 'c1' });
    const abort = vi.spyOn(api, 'abortQueuedPrompt').mockResolvedValue({ aborted: true });
    const composer = await openThread('tests', [{ id: 'a1', role: 'assistant', text: 'Ready', createdAt: '2026-12-24T00:00:00.000Z' } as ChatTurn]);
    setState({ compacting: true });
    await vi.waitFor(() => expect(host.textContent).toContain('Compacting context'));
    await composer.send('/compact');
    expect(compact).not.toHaveBeenCalled();
    setState({ pendingCompaction: { promptId: 'c2' } });
    await nextTick();
    findChatPane(app!._instance!.subTree).emit('cancelCompaction');
    await vi.waitFor(() => expect(abort.mock.calls).toEqual([[sessionId, 'tests', 'c2']]));
    expect(toggles.cancelMain).not.toHaveBeenCalled();
    setState({});
    await nextTick();
    expect(host.textContent).not.toContain('Compacting context');
  });

  it.each(['/stamp blue', '/skill:stamp blue'])('gives the skill of %s to that thread', async (value) => {
    const activate = vi.spyOn(api, 'activateSkill').mockResolvedValue({ activated: true, skillName: 'stamp' });
    const submit = vi.spyOn(api, 'submitPrompt').mockResolvedValue({ acceptedAs: 'turn' } as never);
    const composer = await openThread('tests');
    await composer.send(value);
    expect(activate.mock.calls.map(([sid, name, args, , request]) => [sid, name, args, request?.agentId])).toEqual([[sessionId, 'stamp', 'blue', 'tests']]);
    expect(submit).not.toHaveBeenCalled();
    expect(toggles.command).not.toHaveBeenCalled();
    expect(composer.text()).toBe('');
  });

  it('gives a skill back that could not be started', async () => {
    vi.spyOn(api, 'activateSkill').mockRejectedValue(new Error('offline'));
    const composer = await openThread('tests');
    await composer.send('/stamp blue');
    await vi.waitFor(() => expect(composer.text()).toBe('/stamp blue'));
  });
});

describe('review: a thread whose folder was deleted', () => {
  it.each([
    ['idle', 'prompt'],
    ['done', 'prompt'],
    ['stopped', 'retry'],
    ['failed', 'retry'],
    ['interrupted', 'continue'],
  ] as const)('continues a thread that is %s in a new worktree with a %s', async (status, call) => {
    const thread = {
      ...fixture.threads.find((item) => item.id === 'tests')!,
      status,
      workspace: { kind: 'worktree', worktreeId: 'wt-1', path: '/tmp/wt', branch: 'kimi/x', baseRef: 'main', baseCommit: 'abc', link: 'missing' } as never,
    };
    const update = vi.spyOn(api, 'updateSessionThread').mockResolvedValue(thread);
    const submit = vi.spyOn(api, 'submitPrompt').mockResolvedValue({ acceptedAs: 'turn' } as never);
    const resume = vi.spyOn(api, 'continueSessionThreads').mockResolvedValue([thread]);
    app = createApp({ render: () => h(ThreadView, { sessionId, thread, expanded: false, turns: [], running: false, roles: [] }) });
    app.use(createKimiI18n({ locale: 'en' }));
    app.config.warnHandler = () => {};
    app.mount(host);
    await nextTick();
    [...host.querySelectorAll('button')].find((item) => item.textContent?.includes('Continue in a new worktree'))!.click();
    await nextTick();
    expect({
      prompt: submit.mock.calls.map(([, request]) => request.agentId),
      retry: update.mock.calls.map(([, id, input]) => [id, input.action]),
      continue: resume.mock.calls.map(([, ids]) => ids),
    }).toEqual({
      prompt: call === 'prompt' ? ['tests'] : [],
      retry: call === 'retry' ? [['tests', 'retry']] : [],
      continue: call === 'continue' ? [['tests']] : [],
    });
  });
});
