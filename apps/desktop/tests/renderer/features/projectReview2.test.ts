// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, ref, type Component } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/markdown', () => ({
  Markdown: { props: ['text'], template: '<div class="md">{{ text }}</div>' },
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
      notify: vi.fn(),
    }),
  };
});

vi.mock('../../../src/renderer/features/composer/Composer.vue', async () => {
  const vue = await import('vue');
  return { default: vue.defineComponent({ setup: (_, { expose }) => { expose({ focus: () => {}, anyPopupOpen: false }); return () => vue.h('div'); } }) };
});

import type { AppProjectThread } from '../../../src/renderer/core/api';
import { conversationToTurns } from '../../../src/renderer/core/client';
import type { ChatTurn } from '../../../src/renderer/core/client/types';
import { OpenThreadLinkKey } from '../../../src/renderer/core/contracts';
import { camelKeys } from '../../../src/renderer/core/lib';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { approvalsStore, projectsStore, sessionsStore, sessionViewsStore, tasksStore } from '../../../src/renderer/client/stores';
import { atlasProjectFixture, createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import { createKimiI18n } from '../../../src/renderer/i18n';
import ChatPane from '../../../src/renderer/features/chat/ChatPane.vue';
import ProjectThreadTool from '../../../src/renderer/features/chat/tool-calls/ProjectThreadTool.vue';
import ProjectRows from '../../../src/renderer/features/sidebar/ProjectRows.vue';
import { ThreadApprovalCardKey } from '../../../src/renderer/features/chat/threadInteraction';
import ThreadMenu from '../../../src/renderer/features/projects/ThreadMenu.vue';
import ThreadView from '../../../src/renderer/features/projects/ThreadView.vue';
import { waitReasonText } from '../../../src/renderer/features/projects/threadPresentation';
import recorded from './fixtures/projectRecorded.json';
import { projectActions } from '../../../src/renderer/client/composables/projectActions';
import { projectNews } from '../../../src/renderer/client/composables/projectNews';
import { useSessionViews } from '../../../src/renderer/client/composables/useSessionViews';


const SESSION = 'session_atlas';
const mounted: (() => void)[] = [];
let links: [string, string | undefined][] = [];

const turnsOf = (turns: unknown): ChatTurn[] =>
  conversationToTurns(turns as never, { sessionId: SESSION, getFileUrl: () => '', getSessionMediaUrl: () => '' });
const threads = camelKeys(recorded.list) as unknown as AppProjectThread[];
const login = recorded.threads.t;
const guide = threads.find((thread) => thread.title === 'Guide')!;

function mount(component: Component, props: Record<string, unknown>, locale: 'en' | 'zh' = 'en') {
  const host = document.createElement('div');
  document.body.append(host);
  const instance = ref();
  const app = createApp(defineComponent({ setup: () => () => h(component, { ref: instance, ...props }) }));
  app.use(createKimiI18n({ locale }));
  app.provide(OpenThreadLinkKey, () => (threadId: string, messageId?: string) => links.push([threadId, messageId]));
  app.provide(ThreadApprovalCardKey, { template: '<div class="approval-stub" />' });
  app.mount(host);
  mounted.push(() => {
    app.unmount();
    host.remove();
  });
  return { host, instance };
}

const words = (element: Element | null | undefined): string => (element?.textContent ?? '').replaceAll(/\s+/g, ' ').trim();
const messageIn = (host: HTMLElement, id: string): HTMLElement => host.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!;
const reportIds = recorded.main
  .flatMap((turn) => turn.items as { origin?: { from_agent_id?: string; message_id?: string } }[])
  .flatMap(({ origin }) => (origin?.from_agent_id === login.id ? [origin.message_id!] : []));

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
  initClientApi(createFakeKimiWebApi({}, { projects: true }));
  links = [];
  sessionsStore().activeSessionId = SESSION;
  sessionsStore().sessions = [{ id: SESSION, projectId: 'atlas', cwd: '/work' }] as never;
  projectActions().setSessionThreads(SESSION, threads);
});

afterEach(() => {
  while (mounted.length > 0) mounted.pop()!();
  document.body.replaceChildren();
  approvalsStore().approvalsBySession = {};
  tasksStore().tasksBySession = {};
  projectActions().resetProjects();
  sessionsStore().activeSessionId = null;
  sessionsStore().sessions = [];
  resetClientApi();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('messages as the server sends them', () => {
  it('shows a report without its envelope when the title or the summary has a square bracket', async () => {
    const { host } = mount(ChatPane, { turns: turnsOf(recorded.main), sessionId: SESSION });
    messageIn(host, reportIds[0]!).querySelector<HTMLElement>('.pm-toggle')!.click();
    await nextTick();
    expect(words(messageIn(host, reportIds[0]!).querySelector('.md'))).toBe('Changed [login.ts](src/login.ts) and items[0] so that login works.');
  });

  it('shows a forwarded message without its envelope when the note has a square bracket', () => {
    const thread = recorded.threads.a;
    const { host } = mount(ChatPane, { turns: turnsOf(thread.turns), sessionId: SESSION, threadId: thread.id });
    expect(words(host.querySelector('.pm-forwarded .pm-bubble'))).toBe('North Look here please');
  });

  it.each([
    [0, 1],
    [1, 2],
    [2, 4],
    [3, 6],
  ])('leads from report %i in the chat to the same turn in the thread, among completed, failed and stopped ones', async (at, turn) => {
    const chat = mount(ChatPane, { turns: turnsOf(recorded.main), sessionId: SESSION });
    const thread = mount(ChatPane, { turns: turnsOf(login.turns), sessionId: SESSION, threadId: login.id });
    messageIn(chat.host, reportIds[at]!).querySelector<HTMLElement>('.pm-name, .act-name')!.click();
    const [threadId, reference] = links[0]!;
    expect(threadId).toBe(login.id);
    expect(await thread.instance.value.revealMessage(reference)).toBe(true);
    await nextTick();
    const marked = [...thread.host.querySelectorAll('.is-marked')].map((item) => item.closest('[data-turn-id]'));
    expect(marked).toEqual([thread.host.querySelectorAll('[data-turn-id]')[turn]]);
  });

  it.each([
    [0, 1],
    [1, 2],
    [2, 4],
    [3, 6],
  ])('finds the turn of report %i by its number when later turns sent no report, and the way back', async (at, turn) => {
    const main = structuredClone(recorded.main);
    const origins = main.flatMap((item) => item.items as { origin?: { from_agent_id?: string; report?: Record<string, unknown> } }[])
      .flatMap(({ origin }) => (origin?.from_agent_id === login.id ? [origin] : []));
    for (const [number, origin] of origins.entries()) origin.report!['turn_number'] = number;
    const silent = { ...structuredClone(login.turns[2]!), turn_id: 'silent', turn_number: 4, outcome: 'interrupted' };
    for (const [index, item] of silent.items.entries()) (item as { item_id: string }).item_id = `silent-${index}`;

    const chat = mount(ChatPane, { turns: turnsOf(main), sessionId: SESSION });
    const thread = mount(ChatPane, { turns: turnsOf([...login.turns, silent]), sessionId: SESSION, threadId: login.id });
    messageIn(chat.host, reportIds[at]!).querySelector<HTMLElement>('.pm-name, .act-name')!.click();
    expect(await thread.instance.value.revealMessage(links[0]![1])).toBe(true);
    await nextTick();
    const marked = [...thread.host.querySelectorAll('.is-marked')].map((item) => item.closest('[data-turn-id]'));
    expect(marked).toEqual([thread.host.querySelectorAll('[data-turn-id]')[turn]]);
    for (const back of thread.host.querySelectorAll<HTMLElement>('.is-marked.a-sent button')) {
      back.click();
      expect(await chat.instance.value.revealMessage(links[1]![1])).toBe(true);
      await nextTick();
      expect(messageIn(chat.host, reportIds[at]!).className).toContain('is-marked');
    }
  });

  it('says once, and in the language of the app, why a thread was stopped', async () => {
    const turns = turnsOf(recorded.main);
    const { host } = mount(ChatPane, { turns, sessionId: SESSION }, 'zh');
    const line = messageIn(host, reportIds[3]!);
    line.querySelector<HTMLElement>('button[aria-expanded]')!.click();
    await nextTick();
    expect(words(line).split('Plan changed.')).toHaveLength(2);
    expect(words(line)).not.toContain('It was stopped by the user');
  });
});

describe('what the coordinator decided for a thread', () => {
  const resolve = (args: object, result: object) => {
    const tool = { id: 'r', name: 'ResolveThreadInteraction', arg: JSON.stringify(args), status: 'ok', output: [JSON.stringify(result)] };
    return words(mount(ProjectThreadTool, { tool }).host);
  };

  it.each([
    ['approved', 'The coordinator approved a request from Guide'],
    ['rejected', 'The coordinator turned down a request from Guide'],
  ])('says that a request was %s', (decision, text) => {
    expect(resolve({ interaction_id: 'a1', decision }, { resolved: true, already_resolved: false, thread_id: guide.id, thread_title: 'Guide', kind: 'approval' })).toBe(text);
  });

  it('does not claim an answer that came too late, without a name', () => {
    const late = recorded.main.flatMap((turn) => turn.items as { name?: string; output?: string; input?: object }[])
      .filter((item) => item.name === 'ResolveThreadInteraction')[1]!;
    expect(resolve(late.input!, JSON.parse(late.output!) as object)).toMatch(/^The coordinator’s answer came too late/);
  });
});

describe('a thread that reached a usage limit', () => {
  const view = (thread: AppProjectThread) => mount(ThreadView, { sessionId: SESSION, thread, expanded: false, turns: [], running: false }).host;

  it('can be started again from the thread', () => {
    expect([...view(guide).querySelectorAll('.thread-notice button')].map(words)).toContain('Retry now');
  });

  it('can be started again from its menu', async () => {
    const { instance } = mount(ThreadMenu, {});
    await instance.value.show(guide, new MouseEvent('contextmenu'));
    await nextTick();
    expect(words(document.body)).toMatch(/Retry now|Continue/);
  });

  it('promises to go on only when the project allows that', () => {
    const project = (continueAfterLimitReset: boolean): void => {
      projectsStore().projects = [{ id: 'atlas', coordinatorSessionId: SESSION, continueAfterLimitReset }] as never;
    };
    project(false);
    expect(words(view(guide))).not.toContain('Continues');
    expect(words(view(guide))).toContain('Usage limit reached');
    project(true);
    expect(words(view(guide))).toContain('Continues');
  });

  it('names the day when the limit does not reset today', () => {
    const t = ((key: string, params?: Record<string, string>) => `${key} ${params?.['time'] ?? ''}`) as never;
    const at = (resumeAt: string) => waitReasonText(t, 'en', { ...guide, waitReason: { kind: 'usage_limit', resumeAt } });
    expect(at('2026-12-31T04:00:00.000Z')).not.toBe(at('2026-12-25T04:00:00.000Z'));
  });
});

it.each([
  ['named by the request', { threadId: atlasProjectFixture().threads[0]!.id }, []],
  ['known from the running tasks', {}, [{ id: 'task', agentId: 'helper-1' }]],
])('shows in the thread the approval that a helper of this thread asks for, with the thread %s', async (_, request, tasks) => {
  const thread = atlasProjectFixture().threads[0]!;
  projectActions().setSessionThreads(SESSION, [thread]);
  tasksStore().tasksBySession = { [SESSION]: { [thread.id]: tasks } } as never;
  approvalsStore().approvalsBySession = { [SESSION]: [{
    approvalId: 'a1', sessionId: SESSION, agentId: 'helper-1', ...request, toolCallId: 'c1', toolName: 'Bash', action: 'run', createdAt: '2026-12-24T10:00:00.000Z',
    toolInputDisplay: { kind: 'command', command: 'rm -rf /cache' },
  }] } as never;
  const { host } = mount(ThreadView, { sessionId: SESSION, thread: { ...thread, status: 'working' }, expanded: true, turns: [], running: true });
  await nextTick();
  expect(host.querySelector('.approval-stub')).not.toBeNull();
});

const projectRow = (): Element => {
  const { sessionStatusFor, isMainTurnActive } = useSessionViews();
  const status = sessionStatusFor(SESSION, { busy: isMainTurnActive(SESSION) }).status;
  return mount(ProjectRows, { projects: projectsStore().sidebarProjects.map((project) => ({ ...project, ...projectNews(project), status })) }).host.querySelector('[data-project-id="atlas"]')!;
};
const label = (row: Element): string => words(row.querySelector('.project-news'));
const listSession = (over: Record<string, unknown>): void => {
  sessionsStore().sessions = [{ id: SESSION, projectId: 'atlas', cwd: '/work', updatedAt: '2026-12-24T10:00:00.000Z', ...over }] as never;
};

it('marks a project in the sidebar only for its main session, never for interrupted or waiting sub-sessions', () => {
  const at = new Date(Date.now() + 60_000).toISOString();
  projectsStore().projects = [{ id: 'atlas', name: 'Atlas', coordinatorSessionId: SESSION, threadCounts: { waitingOnYou: 1, working: 1, queued: 0, idle: 0, done: 0, failed: 1, interrupted: 2 }, recentFinishes: [{ threadId: 'review-a', at }] }] as never;
  expect(projectRow().querySelector('.project-news')).toBeNull();
  sessionViewsStore().markUnread(SESSION);
  expect(label(projectRow())).toBe('');
  expect(projectRow().querySelector('.project-news')!.getAttribute('aria-label')).toBe('New messages in the main session');
  sessionViewsStore().clearUnread(SESSION);
  expect(projectRow().querySelector('.project-news')).toBeNull();
});

it('labels a project row like a session row: sub-session requests count, their work and failures do not', () => {
  projectsStore().projects = [{ id: 'atlas', name: 'Atlas', coordinatorSessionId: SESSION, threadCounts: { waitingOnYou: 1, working: 2, queued: 0, idle: 0, done: 0, failed: 1, interrupted: 0 }, recentFinishes: [] }] as never;
  expect(projectRow().querySelector('.project-news')).toBeNull();
  sessionViewsStore().markUnread(SESSION);
  listSession({ lastTurnReason: 'failed' });
  expect(label(projectRow())).toBe('Failed');
  listSession({ lastTurnReason: 'failed', mainTurnActive: true });
  expect(projectRow().querySelector('.project-news .ui-spinner')).not.toBeNull();
  listSession({ mainTurnActive: true, pendingInteraction: 'question' });
  expect(label(projectRow())).toBe('Answer');
  approvalsStore().approvalsBySession = { [SESSION]: [{ approvalId: 'a1', sessionId: SESSION, agentId: 'helper-1', toolCallId: 'c1', toolName: 'Bash', action: 'run', createdAt: '2026-12-24T10:00:00.000Z' }] } as never;
  expect(label(projectRow())).toBe('Approve');
  approvalsStore().approvalsBySession = {};
  listSession({});
  expect(projectRow().querySelector('.project-news .project-news-dot')).not.toBeNull();
  sessionViewsStore().clearUnread(SESSION);
});
