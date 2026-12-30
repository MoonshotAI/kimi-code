// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { createApp, defineComponent, h, nextTick, provide, reactive, ref, type Component } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const unqueue = vi.hoisted(() => vi.fn(async () => true));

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
      activeSessionId: vue.ref('s1'),
      resolveImageUrl: (src: string) => src,
      skills: vue.ref([]),
      notify: vi.fn(),
      unqueue,
    }),
  };
});

vi.mock('../../../src/renderer/client/composables/usePromptPipeline', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../src/renderer/client/composables/usePromptPipeline')>();
  return { ...original, usePromptPipeline: () => ({ ...original.usePromptPipeline(), unqueue }) };
});

import { getIcon, type IconName } from '../../../src/renderer/ui/icons/icons';
import type { ChatTurn, ToolCall } from '../../../src/renderer/core/client/types';
import { OpenThreadLinkKey, RevealScrollKey } from '../../../src/renderer/core/contracts';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { projectsStore, sessionsStore } from '../../../src/renderer/client/stores';
import { atlasProjectFixture, createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import { createKimiI18n } from '../../../src/renderer/i18n';
import ChatPane from '../../../src/renderer/features/chat/ChatPane.vue';
import ProjectQuestionCard from '../../../src/renderer/features/projects/ProjectQuestionCard.vue';
import RoleWriteTool from '../../../src/renderer/features/chat/tool-calls/RoleWriteTool.vue';
import { EditProjectRoleKey } from '../../../src/renderer/features/chat/projectChatContext';
import { lineText, previewText, projectMessageReportOf } from '../../../src/renderer/features/chat/projectMessageView';
import { assistantRenderBlocks, splitAssistantFold } from '../../../src/renderer/features/chatTurnRendering';
import { assistant, chatTurns, forward, incoming, manyReports, reported, send, TEXT, threadTurns, tool, TWELVE, user } from './fixtures/projectTurns';
import { projectActions } from '../../../src/renderer/client/composables/projectActions';

const mounted: (() => void)[] = [];
const links: [string, string | undefined][] = [];
const edited: string[] = [];

function mount(component: Component, props: Record<string, unknown>, locale: 'en' | 'zh' = 'en') {
  const host = document.createElement('div');
  document.body.append(host);
  const instance = ref();
  const app = createApp(defineComponent({ setup: () => () => h(component, { ref: instance, ...props }) }));
  app.use(createKimiI18n({ locale }));
  app.provide(OpenThreadLinkKey, () => (threadId: string, messageId?: string) => links.push([threadId, messageId]));
  app.provide(EditProjectRoleKey, (roleId: string) => edited.push(roleId));
  app.mount(host);
  mounted.push(() => {
    app.unmount();
    host.remove();
  });
  return { host, instance };
}

const chat = (turns: ChatTurn[], props: Record<string, unknown> = {}) => mount(ChatPane, { turns, sessionId: 's1', ...props });
const words = (element: Element | null | undefined): string => (element?.textContent ?? '').replaceAll(/\s+/g, ' ').trim();
const spaced = (node: Node): string =>
  (node.nodeType === Node.TEXT_NODE ? node.textContent ?? '' : node.nodeType === Node.ELEMENT_NODE ? [...node.childNodes].map(spaced).join(' ') : '')
    .replaceAll(/\s+/g, ' ')
    .trim();
const lines = (host: HTMLElement): string[] => [...host.querySelectorAll('.pm-head, .act-line')].map((element) => (element.matches('.pm-head') ? spaced(element) : words(element)));
const unfold = async (row: Element | null): Promise<void> => {
  row!.querySelector<HTMLElement>('.pm-toggle')!.click();
  await nextTick();
};
const clickText = (host: HTMLElement, text: string): void => {
  [...host.querySelectorAll<HTMLElement>('button')].find((item) => words(item) === text || item.getAttribute('aria-label')?.startsWith(text))!.click();
};

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
  initClientApi(createFakeKimiWebApi({}, { projects: true }));
  links.length = 0;
  edited.length = 0;
  sessionsStore().activeSessionId = 's1';
  sessionsStore().sessions = [{ id: 's1', projectId: 'atlas', cwd: '/work' }, { id: 'plain', cwd: '/work' }] as never;
  projectActions().setSessionThreads('s1', atlasProjectFixture().threads);
});

afterEach(() => {
  while (mounted.length > 0) mounted.pop()!();
  projectActions().resetProjects();
  sessionsStore().activeSessionId = null;
  sessionsStore().sessions = [];
  resetClientApi();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('messages in the project chat', () => {
  it('shows who wrote to whom: messages both ways as the same line with the start of their text', () => {
    const { host } = chat(chatTurns());
    const text = lines(host);
    expect(text[0]).toBe('Started 3 sub-sessions');
    expect(text[1]).toMatch(/^From Fix checkout tests/);
    expect(words(host.querySelector('[data-message-id="m2"] .pm-text'))).toMatch(/^CI runs in UTC.*I’ll fix coupon\.ts and/);
    expect(text[2]).toMatch(/^To Fix checkout tests/);
    expect(words(host.querySelector('[data-message-id="m4"] .pm-text'))).toMatch(/^Gift cards have the same end date problem/);
    expect(text[3]).toMatch(/^From Faster library search Library search now uses an index/);
    expect(text[4]).toMatch(/^To Fix checkout tests ?with your message/);
    expect(text[5]).toMatch(/^To 12 sub-sessions/);
    expect(text[6]).toMatch(/^From 6 sub-sessions Fix the title of shared links, Stop duplicate reading reminders/);
    expect([...host.querySelectorAll('.pm-dir')].map(words)).toEqual(['From', 'To', 'From', 'To', 'To', 'From']);
    expect(host.querySelector('.pm-card')).toBeNull();
  });

  it('opens the other side at the same message', () => {
    const { host } = chat(chatTurns());
    host.querySelector<HTMLElement>('[data-message-id="m4"] .pm-name')!.click();
    host.querySelector<HTMLElement>('[data-message-id="r1"] .pm-name')!.click();
    host.querySelector<HTMLElement>('.u-forward-name')!.click();
    clickText(host, 'Upgrade to Node 24');
    expect(links).toEqual([['tests', 'm4'], ['search', 'report:search:0'], ['tests', 'f1'], ['node', 'brief']]);
  });

  it('keeps the words you forwarded in your own bubble and the note apart from them', () => {
    const { host } = chat([user(`@Fix checkout tests ${TEXT.forward}`), assistant([forward('f1', 'tests', TEXT.mock)])]);
    const bubble = host.querySelector('.u-turn')!;
    expect(words(bubble)).toContain(TEXT.forward);
    expect(words(bubble)).toContain('Forwarded to Fix checkout tests');
    expect(words(bubble)).not.toContain('The mock is');
    expect(words(host.querySelector('.pm-with'))).toBe('with your message');
  });

  it('adds nothing to the chat when a message is forwarded without a note', () => {
    const { host } = chat([user('Hi'), assistant([forward('f1', 'tests')]), user('Next')]);
    expect(host.querySelector('.pm')).toBeNull();
    expect(host.querySelectorAll('.chat-row--none')).toHaveLength(1);
  });

  it('names each receiver of forwarded words, says who still waits, and shows the answer after it', () => {
    projectsStore().setSessionPendingMessages('s1', [{
      id: 'f1', from: 'main', fromLabel: 'Coordinator', to: 'node', targetLabel: 'node', summary: 'Hi', content: 'Hi', delivery: 'turn', forwarded: true, createdAt: '2026-12-24T10:52:00.000Z',
    }]);
    const { host } = chat([user('Hi'), assistant([forward('f1', ['tests', 'node'], TEXT.mock), 'Passed on to both.'])]);
    const receipts = [...host.querySelectorAll('.u-forward')].map(words);
    expect(receipts[0]).toBe('Forwarded to Fix checkout tests');
    expect(receipts[1]).toContain('Forwarded to Upgrade to Node 24');
    expect(receipts[1]).toContain('Queued');
    expect(words(host.querySelector('.pm-head'))).toContain('2 sub-sessions');
    expect(words(host)).toContain('Passed on to both.');
  });

  it('lists the receivers of one message to many, with what is still queued', async () => {
    projectsStore().setSessionPendingMessages('s1', ['node', 'queue'].map((to) => ({
      id: 'g12', from: 'main', fromLabel: 'Coordinator', to, targetLabel: to, summary: '', content: TEXT.friday, delivery: 'turn' as const, createdAt: '2026-12-24T10:52:00.000Z',
    })));
    const { host } = chat([assistant([send('g12', TWELVE, TEXT.friday)])]);
    expect(words(host.querySelector('.pm-head'))).toContain('2 queued');
    await unfold(host.querySelector('.pm'));
    expect(host.querySelectorAll('.pm-names .pm-name')).toHaveLength(12);
    expect([...host.querySelectorAll('.pm-names .pm-queue')].filter((item) => words(item) === 'Queued')).toHaveLength(2);
  });

  it('sends a queued message now', () => {
    const sendNow = vi.spyOn(projectActions(), 'sendPendingNow').mockResolvedValue(undefined);
    projectsStore().setSessionPendingMessages('s1', [{
      id: 'm4', from: 'main', fromLabel: 'Coordinator', to: 'tests', targetLabel: 'tests', summary: '', content: TEXT.gift, delivery: 'turn', createdAt: '2026-12-24T10:12:00.000Z',
    }]);
    const { host } = chat([assistant([send('m4', 'tests', TEXT.gift)])]);
    clickText(host, 'Send now');
    expect(sendNow).toHaveBeenCalledWith('s1', 'm4');
  });

  it('folds three or more reports into one line, and unfolds the one asked for', async () => {
    const { host, instance } = chat([user('Go'), ...manyReports()]);
    expect(host.querySelectorAll('.pm')).toHaveLength(1);
    expect(host.querySelector('.md')).toBeNull();
    expect(await instance.value.revealMessage('report:i2:0')).toBe(true);
    await nextTick();
    expect(host.querySelectorAll('.pm-lines .pm')).toHaveLength(6);
    expect(host.querySelectorAll('.pm-lines .pm-card')).toHaveLength(1);
    expect(words(host.querySelector('.pm-lines .is-marked .pm-card'))).toContain('Reminders were sent once per device.');
    expect(chat(manyReports().slice(0, 2)).host.querySelectorAll('.pm.is-report')).toHaveLength(2);
  });

  it('unfolds a report to its whole text and folds it again', async () => {
    const { host } = chat([reported('r1', 'search', 'Faster library search', TEXT.search)]);
    expect(host.querySelector('.pm-card')).toBeNull();
    expect(words(host.querySelector('.pm-text'))).not.toContain('finished its turn');
    const toggle = host.querySelector<HTMLElement>('.pm-toggle')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    host.querySelector<HTMLElement>('.pm-head')!.click();
    await nextTick();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(words(host.querySelector('.pm-card'))).toContain('until the index is ready.');
    expect(words(host.querySelector('.pm-text'))).toBe('');
    expect(host.textContent).not.toContain('Show more');
    toggle.click();
    await nextTick();
    expect(host.querySelector('.pm-card')).toBeNull();
    expect(links).toEqual([]);
  });

  it('cuts only a very long text, with the rest on demand', async () => {
    const { host } = chat([reported('r1', 'search', 'Faster library search', 'A long report. '.repeat(500))]);
    await unfold(host.querySelector('.pm'));
    expect(host.querySelector('.pm-body.is-cut')).not.toBeNull();
    clickText(host, 'Show more');
    await nextTick();
    expect(host.querySelector('.pm-body.is-cut')).toBeNull();
    expect(host.textContent).toContain('Show less');
  });

  it('keeps an unfolded report open and in its place when more arrive and when the chat is shown again', async () => {
    const turns = ref(manyReports().slice(0, 1));
    const shown = ref(true);
    const historyState = new Map<string, unknown>();
    const { host } = mount(defineComponent({ setup: () => () => (shown.value ? h(ChatPane, { turns: turns.value, sessionId: 's1', historyState }) : null) }), {});
    await unfold(host.querySelector('.pm'));
    turns.value = [...turns.value, ...manyReports().slice(1, 5)];
    await nextTick();
    const state = () => [...host.querySelectorAll('.pm')].map((item) => [item.className.includes('is-group'), item.querySelector('.pm-card') !== null]);
    expect(state()).toEqual([[false, true], [true, false]]);
    shown.value = false;
    await nextTick();
    shown.value = true;
    await nextTick();
    expect(state()).toEqual([[false, true], [true, false]]);
  });

  it('keeps folded texts in the page while the chat is searched, and unfolds the one with the match', async () => {
    const { host } = chat(manyReports(), { renderAllHistory: true });
    const text = [...host.querySelectorAll('.md')].find((item) => words(item).includes('once per device'))!;
    expect(text.closest('[inert]')).toBeNull();
    expect(host.querySelector('.is-open')).toBeNull();
    text.dispatchEvent(new Event('beforematch', { bubbles: true }));
    await nextTick();
    expect(text.isConnected).toBe(true);
    expect(host.querySelectorAll('.pm.is-open')).toHaveLength(2);
  });

  it('says in the line which sub-session waits on you, on its newest message only', () => {
    projectActions().setSessionThreads('s1', atlasProjectFixture().threads.map((thread) => (thread.id === 'tests' ? { ...thread, status: 'waiting_on_you' as const } : thread)));
    const { host } = chat([
      incoming('a', 'First.', { fromAgentId: 'tests', fromLabel: 'Fix checkout tests' }),
      incoming('b', 'Which date counts?', { fromAgentId: 'tests', fromLabel: 'Fix checkout tests' }),
      reported('c', 'search', 'Faster library search', 'Done.'),
    ]);
    expect([...host.querySelectorAll('.pm')].map((item) => words(item.querySelector('.pm-state')))).toEqual(['', 'Waiting on you', '']);
  });

  it('keeps what a stopped thread had done and changed, without the server\'s English around it', async () => {
    const { host } = mount(ChatPane, { sessionId: 's1', turns: [reported('a', 'tests', 'Fix checkout tests',
      'It was stopped at step 3 of 5: The app closed.\n\nIt changed files in the main folder, which it should have left alone: a.ts, b.ts\n\nBefore that: Two suites pass.\n\nOne is left.',
      { outcome: 'stopped', status: 'stopped', stepIndex: 3, stepCount: 5, reason: 'The app closed.' })] }, 'zh');
    await unfold(host.querySelector('.pm'));
    expect(words(host.querySelector('.pm-body'))).toBe('它在第 3 步（共 5 步）停止。 The app closed.它改动了主文件夹中本应不动的文件：a.ts, b.tsTwo suites pass. One is left.');
  });

  it('shows a stop and a failure as one line with the reason inside', async () => {
    const { host } = chat([
      reported('a', 'tests', 'Fix checkout tests', '', { outcome: 'stopped', status: 'stopped', stepIndex: 3, stepCount: 5, branch: 'checkout-tests' }),
      reported('b', 'node', 'Upgrade to Node 24', '', { outcome: 'failed', status: 'failed', reason: 'The test database didn’t start after three tries.' }),
    ]);
    expect(lines(host)).toEqual([
      expect.stringMatching(/^From Fix checkout tests You stopped it at step 3 of 5\. Stopped /),
      expect.stringMatching(/^From Upgrade to Node 24 The test database didn’t start after three tries\. Couldn’t finish /),
    ]);
    for (const row of host.querySelectorAll('.pm')) await unfold(row);
    expect([...host.querySelectorAll('.pm-body')].map(words)).toEqual([
      'You stopped it at step 3 of 5. Its changes are on checkout-tests.',
      'The test database didn’t start after three tries.',
    ]);
    const branchCode = host.querySelector('.pm-body code')!;
    expect(branchCode.textContent).toBe('checkout-tests');
    const sfc = readFileSync('src/renderer/features/chat/ProjectMessageTurn.vue', 'utf8');
    const style = document.createElement('style');
    style.textContent = sfc.match(/<style scoped>([\s\S]*?)<\/style>/)![1];
    document.head.append(style);
    try {
      expect(getComputedStyle(branchCode).fontFamily).toBe('var(--font-mono)');
      expect(getComputedStyle(branchCode.closest('p')!).fontFamily).not.toBe('var(--font-mono)');
    } finally {
      style.remove();
    }
  });

  it('reads reports of older conversations that carry only the headline', () => {
    const old = incoming('x', 'Thread "A \\"b\\"" (t1) finished its turn (status: done).\n\nAll good.', { fromAgentId: 't1' });
    expect(projectMessageReportOf(old)).toEqual({ report: { status: 'done', outcome: 'completed' }, body: 'All good.' });
    expect(projectMessageReportOf(incoming('y', 'Hello', { fromAgentId: 't1' }))).toBeUndefined();
  });

  it('is Chinese when the app is', () => {
    const { host } = mount(ChatPane, { turns: chatTurns(), sessionId: 's1' }, 'zh');
    expect([...host.querySelectorAll('.pm-dir')].map(words).slice(0, 2)).toEqual(['来自', '发给']);
    expect(lines(host)[0]).toBe('已启动 3 个子会话');
  });

  function streamSend(locale: 'en' | 'zh', threadId?: string) {
    const turns = ref<ChatTurn[]>([]);
    const { host } = mount(defineComponent({
      setup: () => () => h(ChatPane, { turns: turns.value, sessionId: 's1', ...(threadId === undefined ? {} : { threadId }) }),
    }), {}, locale);
    return async (arg: string): Promise<string> => {
      turns.value = [assistant([{ id: 'stream-send', name: 'SendMessage', arg, status: 'running' }], { daemonTurnState: 'in_progress' })];
      await nextTick();
      return spaced(host.querySelector('.pm-head'));
    };
  }

  it('names a neutral state while SendMessage arguments stream, then the confirmed receiver', async () => {
    const step = streamSend('en');
    expect(await step('')).toBe('Preparing message');
    expect(await step('{"to":')).toBe('Preparing message');
    expect(await step('{"to":"')).toBe('Preparing message');
    expect(await step('{"to":"te')).toBe('Preparing message');
    expect(await step('{"to":"tests"')).toBe('To Fix checkout tests');
    expect(await step('{"to":["tests","no')).toBe('Preparing message');
    expect(await step('{"to":["tests","node"]')).toBe('To 2 sub-sessions');
  });

  it('says preparing to send in Chinese before the receiver is complete', async () => {
    const step = streamSend('zh');
    expect(await step('')).toBe('准备发送消息');
    expect(await step('{"to":"co')).toBe('准备发送消息');
    expect(await step('{"to":"main"')).toBe('发给 协调者');
  });

  it('keeps the coordinator label once a thread receiver is known to be the coordinator', async () => {
    const step = streamSend('en', 'tests');
    expect(await step('')).toBe('Preparing message');
    expect(await step('{"to":"coord')).toBe('Preparing message');
    expect(await step('{"to":"coordinator","summary":"Hi","content":"S')).toMatch(/^To Coordinator\b/);
  });
});

describe('telling messages from steps at a glance', () => {
  const { detail, threads } = atlasProjectFixture();
  const roleOf = (id: string) => detail.roles.find((role) => role.id === threads.find((thread) => thread.id === id)!.role)!;
  const icon = (row: Element | null) => row!.querySelector<HTMLElement>('.pm-head .peer-icon')!;
  const row = (host: HTMLElement, id: string) => host.querySelector(`[data-message-id="${id}"]`)!;

  beforeEach(() => {
    projectsStore().detailById = { [detail.id]: detail };
  });

  it('shows a report in a line: role icon in its colour, name, text and time', () => {
    const { host } = chat(chatTurns());
    const report = row(host, 'r1');
    const role = roleOf('search');
    expect(report.className).toContain('is-report');
    expect(report.querySelector('.pm-arrow')).toBeNull();
    expect(icon(report).getAttribute('role')).toBe('img');
    expect(icon(report).getAttribute('aria-label')).toBe(role.name);
    expect(icon(report).querySelector<HTMLElement>('.role-icon')!.style.color).toBe(`var(--color-role-${role.color})`);
    expect([...report.querySelectorAll('.pm-dir, .pm-head > .pm-name, .pm-state, .pm-time')].map(words)).toEqual(['From', 'Faster library search', expect.stringMatching(/10:31$/)]);
    expect(words(report.querySelector('.pm-text'))).toContain('Library search now uses an index');
  });

  it('shows a message to a thread in the same line, saying To', () => {
    const { host } = chat(chatTurns());
    const sent = row(host, 'm4');
    expect(sent.className).not.toContain('is-report');
    expect([...sent.querySelector('.pm-head')!.children].map((item) => item.className)).toEqual(['peer-icon is-tile', 'pm-dir', 'pm-name', 'pm-toggle', 'pm-text', 'pm-end']);
    expect(icon(sent).getAttribute('aria-label')).toBe(roleOf('tests').name);
    expect(words(sent.querySelector('.pm-dir'))).toBe('To');
    expect(host.querySelector('.act-line .peer-icon')).toBeNull();
  });

  it('shows the coordinator with its own icon on the side of the thread, in both directions', () => {
    const { host } = chat(threadTurns(), { threadId: 'tests' });
    const [from, to] = ['b-tests', 'm2'].map((id) => row(host, id));
    expect([from!, to!].map((item) => item.getAttribute('data-direction'))).toEqual(['from', 'to']);
    expect([from!, to!].map((item) => icon(item).dataset['peer'])).toEqual(['coordinator', 'coordinator']);
    expect(host.querySelector<HTMLElement>('.a-sent .peer-icon')!.dataset['peer']).toBe('coordinator');
  });

  it('has a neutral icon when the role or the thread is gone', () => {
    projectsStore().detailById = { [detail.id]: { ...detail, roles: [] } };
    const { host } = chat([
      reported('a', 'search', 'Faster library search', 'Done.'),
      reported('b', 'deleted', 'An old thread', 'Done.'),
      assistant([send('g', ['tests', 'node'], 'Hello')]),
    ]);
    expect(['a', 'b', 'g'].map((id) => icon(row(host, id)).dataset['peer'])).toEqual(['neutral', 'neutral', 'neutral']);
    expect(icon(row(host, 'a')).getAttribute('aria-label')).toBe(roleOf('search').name);
    expect(icon(row(host, 'b')).getAttribute('aria-hidden')).toBe('true');
    expect(words(row(host, 'b').querySelector('.pm-name'))).toBe('An old thread');
  });

  it('gives many reports in a row one line, with a line for each inside', async () => {
    const { host } = chat([...manyReports(), ...manyReports().slice(0, 4)]);
    expect(host.querySelectorAll('.pm.is-group')).toHaveLength(1);
    expect(host.querySelector('.pm.is-group .pm')).toBeNull();
    await unfold(host.querySelector('.pm'));
    expect(host.querySelector('.pm-card')).toBeNull();
    expect(host.querySelectorAll('.pm-lines .peer-icon[data-peer="role"]')).toHaveLength(10);
  });

  it('keeps lines that follow each other close together', () => {
    const { host } = chat([reported('a', 'search', 'A', 'x'), reported('b', 'node', 'B', 'y'), reported('c', 'tests', 'C', '', { outcome: 'failed', status: 'failed' }), reported('d', 'queue', 'D', '', { outcome: 'stopped', status: 'stopped' })]);
    expect([...host.querySelectorAll<HTMLElement>('.chat-row')].map((item) => item.style.paddingTop)).toEqual(['', '2px', '2px', '2px']);
  });

  it('names the receiver of forwarded words with the same icon', () => {
    const { host } = chat(chatTurns());
    const receipt = host.querySelector('.u-forward')!;
    expect(words(receipt)).toBe('Forwarded to Fix checkout tests');
    expect(receipt.querySelector('.peer-icon')!.getAttribute('aria-label')).toBe(roleOf('tests').name);
  });
});

describe('the same messages in the thread', () => {
  const thread = (turns = threadTurns(), props: Record<string, unknown> = {}) => chat(turns, { threadId: 'tests', ...props });

  it('folds the brief like the rest, and shows your forwarded words as yours', async () => {
    const { host } = thread();
    const heads = lines(host);
    expect(heads[0]).toMatch(/^From Coordinator/);
    expect(host.querySelector('.pm.is-open')).toBeNull();
    await unfold(host.querySelector('.pm'));
    expect(words(host.querySelector('.pm.is-open .pm-body'))).toBe(TEXT.brief);
    expect(words(host.querySelector('.pm-label'))).toBe('Forwarded from the project chat');
    expect(words(host.querySelector('.pm-bubble'))).toBe(`Fix checkout tests ${TEXT.forward}`);
    expect(words(host.querySelector('.pm-bubble .mention-pill.mention-thread .mention-pill-name'))).toBe('Fix checkout tests');
    expect(host.querySelector('.pm-bubble .mention-thread .mention-pill-icon svg')).not.toBeNull();
    expect(words(host.querySelector('.project-message-note .pm-with'))).toBe('with your message');
    expect(words(host.querySelector('.pm-bubble'))).not.toContain('The mock is');
  });

  it("shows only the words of a real first prompt: no role text, limits or title heading, but the brief's own headings", async () => {
    const [first, ...rest] = threadTurns();
    const prompt = '<thread_role>\nMake the smallest change.\n</thread_role>\n\n<thread_constraints>\nWorkspace access is read-only.\n</thread_constraints>\n\n# Check the routes\n\nLook at every route.\n\n# Output\n\nA list.';
    const { host } = thread([{ ...first!, text: `[Message from Coordinator]\n${prompt}` }, ...rest]);
    expect(words(host.querySelector('.pm-text'))).toBe('Look at every route. Output A list.');
    await unfold(host.querySelector('.pm'));
    expect(words(host.querySelector('.pm.is-open .pm-body'))).toMatch(/^Look at every route\. ?(# )?Output ?A list\.$/);
  });

  it('says which answer went to the coordinator, except when the thread wrote itself', () => {
    const { host } = thread();
    const sent = [...host.querySelectorAll('.a-sent')];
    expect(sent.map(spaced)).toEqual([expect.stringMatching(/^To Coordinator/)]);
    expect(words(sent[0]!.closest('.a-msg'))).toContain('Gift cards now end at midnight');
    sent[0]!.querySelector('button')!.click();
    expect(links).toEqual([['main', 'report:tests:0']]);
  });

  it('scrolls to a message and marks it for a moment', async () => {
    vi.useFakeTimers();
    const { host, instance } = thread();
    const found = instance.value.revealMessage('m4');
    await vi.advanceTimersByTimeAsync(10);
    expect(await found).toBe(true);
    const row = host.querySelector('[data-message-id="m4"]')!;
    expect(row.className).toContain('is-marked');
    expect(row.className).toContain('is-open');
    await vi.advanceTimersByTimeAsync(2300);
    expect(row.className).not.toContain('is-marked');
    expect(await instance.value.revealMessage('nowhere')).toBe(false);
  });

  it('loads older pages until the message is there, then brings it into view', async () => {
    const [first, ...rest] = threadTurns();
    const pages = [[first!], [user('Older')]];
    const revealed: string[] = [];
    let scrolls = 0;
    const state = reactive({ turns: rest, more: true, loading: false, failed: false, asked: 0 });
    const pane = ref();
    const { host } = mount(defineComponent({
      setup() {
        provide(RevealScrollKey, { reveal: (element) => revealed.push(element.dataset['messageId']!), userScrolls: () => scrolls });
        return () => h(ChatPane, {
          ref: pane, sessionId: 's1', threadId: 'tests', turns: state.turns, hasMoreMessages: state.more, loadingMore: state.loading, loadingMoreError: state.failed,
          onLoadOlderMessages: () => { state.asked += 1; state.loading = true; },
        });
      },
    }), {});
    const deliver = async (): Promise<void> => {
      state.turns = [...pages.pop()!, ...state.turns];
      state.more = pages.length > 0;
      state.loading = false;
      await nextTick();
      await nextTick();
    };

    const brief = pane.value.revealMessage('brief');
    await nextTick();
    expect(state.asked).toBe(1);
    await deliver();
    await nextTick();
    expect(state.asked).toBe(2);
    expect(revealed).toEqual([]);
    await deliver();
    expect(await brief).toBe(true);
    expect(revealed).toEqual([first!.projectMessage!.messageId]);
    expect(host.querySelector('.pm.is-marked')).not.toBeNull();

    pages.push([user('Even older')]);
    state.more = true;
    await nextTick();
    const abandoned = pane.value.revealMessage('nowhere');
    await nextTick();
    scrolls += 1;
    await deliver();
    expect(await abandoned).toBe(false);
    expect(state.asked).toBe(3);

    Object.assign(state, { more: true, failed: true });
    await nextTick();
    expect(await pane.value.revealMessage('nowhere')).toBe(false);
    expect(state.asked).toBe(3);
    expect(revealed).toHaveLength(1);
  });

  it('gives every queued message its own Send now, and removes it from the thread', () => {
    const sendNow = vi.spyOn(projectActions(), 'sendQueuedNow').mockResolvedValue(undefined);
    const remove = vi.spyOn(projectActions(), 'removeQueuedThreadPrompt').mockResolvedValue(undefined);
    const { host } = thread(threadTurns(), { queued: [{ id: 'q1', text: 'One' }, { id: 'q2', text: 'Two' }] });
    const buttons = [...host.querySelectorAll<HTMLElement>('.q-stack .u-forward-now')];
    expect(buttons).toHaveLength(2);
    buttons[1]!.click();
    host.querySelector<HTMLElement>('.q-rm')!.click();
    expect(sendNow).toHaveBeenCalledWith('s1', 'tests', 'q2');
    expect(remove).toHaveBeenCalledWith('s1', 'tests', 'q1');
    expect(unqueue).not.toHaveBeenCalled();
  });
});

describe('ordinary sessions', () => {
  it('keep their queue: only the first message can be sent ahead', () => {
    const { host } = chat([user('Hi')], { sessionId: 'plain', queued: [{ id: 'q1', text: 'One' }, { id: 'q2', text: 'Two' }] });
    expect(host.querySelector('.q-head')).not.toBeNull();
    expect(host.querySelectorAll('.q-send')).toHaveLength(1);
    expect(host.querySelector('.u-forward-now')).toBeNull();
    host.querySelector<HTMLElement>('.q-rm')!.click();
    expect(unqueue).toHaveBeenCalledWith('q1');
  });

  it('keep folding their tools as before', () => {
    const turn = assistant(['Looking.', tool('Bash', { command: 'ls' }), tool('Write', { path: '/work/outputs/a.md', content: 'x' }), 'Done.']);
    const fold = splitAssistantFold(turn);
    expect(fold.folded.map((block) => block.kind)).toEqual(['text', 'activity-run']);
    expect(fold.visible.map((block) => block.kind)).toEqual(['text']);
  });
});

describe('what the coordinator did', () => {
  const kinds = (parts: (string | ToolCall)[]) => assistantRenderBlocks(assistant(parts), { project: {} }).map((block) => block.kind);

  it('never hides messages and starts behind the fold', () => {
    const fold = splitAssistantFold(assistant(['First.', tool('Bash', { command: 'ls' }), send('m', 'tests', 'Hi'), 'Last.']), { project: {} });
    expect(fold.folded.map((block) => block.kind)).toEqual(['text', 'tool']);
    expect(fold.visible.map((block) => block.kind)).toEqual(['project', 'text']);
  });

  it('shows a message and the steps after it in the order of the calls, while the turn runs and when it is done', () => {
    const calls = [send('m', 'tests', 'Check the routes'), tool('Read', { path: '/work/plan.md' })];
    const position = (host: HTMLElement) => {
      const step = host.querySelector('.tool-line')!;
      expect(step.closest('.turn-fold')).toBeNull();
      return host.querySelector('.pm')!.compareDocumentPosition(step) & Node.DOCUMENT_POSITION_FOLLOWING;
    };
    expect(position(chat([user('Go'), assistant(calls)], { working: true, turnActive: true }).host)).toBeTruthy();
    expect(position(chat([user('Go'), assistant(['First.', ...calls])]).host)).toBeTruthy();
    expect(position(chat([user('Go'), assistant([...calls, 'Done.'])]).host)).toBeTruthy();
  });

  it('still folds what came before the first message, and thoughts', () => {
    const turn = assistant([tool('Read', { path: 'a' }), send('m', 'tests', 'Hi'), tool('Read', { path: 'b' }), 'Done.']);
    turn.blocks!.splice(2, 0, { kind: 'thinking', thinking: 'Hm' });
    turn.blocks!.splice(4, 0, { kind: 'text', text: 'Now the next.' });
    const fold = splitAssistantFold(turn, { project: {}, keepOrderAfterLines: true });
    expect(fold.folded.map((block) => block.kind)).toEqual(['tool']);
    expect(fold.visible.map((block) => block.kind)).toEqual(['project', 'activity-run', 'text', 'text']);
    const thought = assistant([send('m', 'tests', 'Hi'), 'Done.']);
    thought.blocks!.splice(1, 0, { kind: 'thinking', thinking: 'Hm' });
    expect(splitAssistantFold(thought, { project: {}, keepOrderAfterLines: true })).toMatchObject({ folded: [{ kind: 'thinking' }], visible: [{ kind: 'project' }, { kind: 'text' }] });
  });

  it('folds starts that follow each other, and shows a failed call as an ordinary tool', () => {
    const start = (title: string, status: ToolCall['status'] = 'ok') => tool('ThreadCreate', { title, brief: 'b' }, { thread_id: title }, { status });
    expect(kinds([start('a'), start('b'), 'Text', start('c')])).toEqual(['project', 'text', 'project']);
    expect(kinds([start('a', 'error')])).toEqual(['tool']);
  });

  it('keeps the list of started sub-sessions open until all came to rest, and folded when one works again later', async () => {
    const [one, two] = atlasProjectFixture().threads;
    const threads = async (first: string, second: string) => {
      projectActions().setSessionThreads('s1', [{ ...one!, status: first }, { ...two!, status: second }] as never);
      await nextTick();
    };
    const start = (thread: typeof one) => tool('ThreadCreate', { title: thread!.title, brief: 'b' }, { thread_id: thread!.id });
    await threads('working', 'queued');
    const { host } = chat([assistant([start(one), start(two)])]);
    const open = () => host.querySelector('.act-toggle')!.getAttribute('aria-expanded');
    expect(open()).toBe('true');
    await threads('idle', 'working');
    expect(open()).toBe('true');
    await threads('idle', 'idle');
    expect(open()).toBe('false');
    await threads('working', 'idle');
    expect(open()).toBe('false');
    host.querySelector<HTMLElement>('.act-toggle')!.click();
    await nextTick();
    expect(open()).toBe('true');
  });

  describe('adding finished work', () => {
    const add = (ids: string[], results: object[] | undefined, args: object = {}, overrides: Partial<ToolCall> = {}) =>
      tool('MergeThreads', { thread_ids: ids, ...args }, results && { results, pushed: false }, overrides);
    const shown = (call: ToolCall, locale?: 'en' | 'zh') => mount(ChatPane, { turns: [assistant([call, 'Done.'])], sessionId: 's1' }, locale).host;
    const [one, two, three] = atlasProjectFixture().threads;
    const merged = (thread: typeof one, branch = 'trunk') => ({ thread_id: thread!.id, title: thread!.title, result: 'merged', branch, branch_was_at: '0123456789abcdef' });

    it('says what went where, and opens the sub-session', () => {
      const host = shown(add([one!.id], [merged(one)]));
      expect(lines(host)).toEqual([`Added ${one!.title} to trunk`]);
      clickText(host, one!.title);
      expect(links).toEqual([[one!.id, undefined]]);
      expect(lines(shown(add([one!.id], [merged(one)]), 'zh'))[0]).toMatch(/^已把.*加到 trunk$/);
    });

    it('has one line for each outcome, with names and reasons but no ids inside', async () => {
      const host = shown(add([one!.id, two!.id, three!.id, 'thread-gone-1234'], [
        { thread_id: three!.id, title: three!.title, result: 'blocked', blocked_by: 'main_dirty', reason: 'x', user_files_in_the_way: ['a', 'b'] },
        { thread_id: 'thread-gone-1234', result: 'blocked', blocked_by: 'pull_request', reason: 'x', pull_request: { number: 7 } },
        merged(one), { thread_id: two!.id, title: two!.title, result: 'conflict_being_solved', conflict_files: ['a'] },
      ]));
      expect(lines(host)).toEqual([
        `Added ${one!.title} to trunk`, `${two!.title} is solving a conflict with trunk`, '2 sub-sessions are not in trunk yet',
      ]);
      host.querySelector<HTMLElement>('.act-toggle')!.click();
      await nextTick();
      expect(words(host.querySelector('.act-body'))).toBe(`${three!.title} · your changes in 2 files are in the waya sub-session · it has an open pull request`);
      expect(host.textContent).not.toMatch(/thread_ids|thread-gone|0123456/);
    });

    it.each([
      [{ status: 'running' }, {}, /^Adding .+ to /],
      [{ status: 'running' }, { commit_user_changes: 'Save' }, /^Adding .+ · your own changes are committed first$/],
      [{ status: 'running' }, { cancel: true }, /^Keeping .+ out of /],
      [{ status: 'error', output: ['The user wrote nothing in this turn and no auto-review could confirm that they want this.'] }, {}, /is not in .+ yet · you haven’t decided yet$/],
      [{ status: 'error', output: ['Something with thread-x-1234'] }, {}, /is not in .+ yet$/],
    ] as const)('%o %o', (overrides, args, text) => {
      expect(lines(shown(add([one!.id], undefined, args, { ...overrides } as Partial<ToolCall>)))[0]).toMatch(text);
    });

    it('says when the user takes it back, and which of their files were committed', () => {
      const back = tool('MergeThreads', { thread_ids: [one!.id, two!.id], cancel: true }, { cancelled: [one!.id], not_waiting: [two!.id] });
      expect(lines(shown(back))).toEqual([`${one!.title} won’t be added to main`, `${two!.title} wasn’t about to be added to main`]);
      const host = shown(add([one!.id], [{ ...merged(one), user_files_committed: ['a.ts', 'b.ts'] }], { commit_user_changes: 'Save' }));
      expect(lines(host)).toEqual(['Committed your changes in 2 files', `Added ${one!.title} to trunk`]);
    });
  });

  it('shows a recap only when the turn has no text of its own', () => {
    const recap = tool('WrapUp', { recap: 'All done.' });
    expect(kinds(['The answer.', recap])).toEqual(['text']);
    expect(kinds([recap])).toEqual(['project']);
  });

  it('names a file made for the project', () => {
    const { detail } = atlasProjectFixture();
    projectsStore().detailById = { [detail.id]: detail };
    const turns = [assistant([tool('Write', { path: `${detail.paths.outputsDir}/plan.md`, content: '# Plan\n\nUploads return at once.' })])];
    expect(lines(chat(turns).host)).toEqual(['Made plan.md']);
    expect(lines(chat(turns, { sessionId: 'plain' }).host)).toEqual([]);
  });

  it('names what was added to Outcome or taken away, and what an earlier version pinned', () => {
    const { detail } = atlasProjectFixture();
    projectsStore().detailById = { [detail.id]: detail };
    const added = { ok: true, added: [{ name: 'plan.md', path: '/o/plan.md', kind: 'file' }], removed: ['old.md'] };
    const pinned = { ok: true, pinned: [{ name: 'a.md', path: '/a.md', kind: 'file' }], unpinned: [] };
    const turns = [assistant([tool('AddToOutcome', { add: [{ name: 'plan.md', content: 'x' }], remove: ['old.md'] }, added), tool('PinFiles', { pin: [{ path: '/a.md' }] }, pinned)])];
    expect(lines(chat(turns).host)).toEqual(['Added plan.md to Outcome', 'Took old.md out of Outcome', 'Pinned a.md']);
  });

  it('shows a changed role with the text before and after, and leads to editing it', async () => {
    const call = tool('RoleWrite', { role: 'writer' }, {
      role_id: 'writer',
      name: 'Writer',
      created: false,
      changes: [{ field: 'prompt', before: 'One idea in each sentence.', after: 'One idea in each sentence. Leave out words like simply and just.' }],
    });
    const { host } = mount(RoleWriteTool, { tool: call });
    expect(lines(host)).toEqual(['Changed the template Writer']);
    host.querySelector<HTMLElement>('.act-toggle')!.click();
    await nextTick();
    expect([...host.querySelectorAll('.role-change p, .role-change-grid > *')].map(words)).toEqual([
      'Instructions', 'Before', 'One idea in each sentence.', 'After', 'One idea in each sentence. Leave out words like simply and just.',
    ]);
    expect(words(host.querySelector('b'))).toBe('Leave out words like simply and just.');
    clickText(host, 'Edit');
    expect(edited).toEqual(['writer']);
  });

  it('names the models and tools that a prompt changed in a role', async () => {
    const call = tool('RoleWrite', { role: 'reviewer' }, {
      role_id: 'reviewer',
      name: 'Reviewer',
      created: false,
      changes: [
        { field: 'model', before: 'k2', after: 'k3' },
        { field: 'models', before: 'k2 · low–high\nflash', after: 'k2 · high\nclaude-sonnet-5-6' },
        { field: 'tools', before: 'off: browser\nnew servers: all', after: 'off: web\ngithub: none\nmy_server: read_page\nnew servers: all' },
      ],
    });
    const { host } = mount(RoleWriteTool, { tool: call });
    expect(lines(host)).toEqual(['Changed the template Reviewer']);
    host.querySelector<HTMLElement>('.act-toggle')!.click();
    await nextTick();
    expect(host.querySelector('.role-change')).toBeNull();
    expect([...host.querySelectorAll('.role-lists > span, .role-lists p')].map(words)).toEqual([
      'Models', 'Removed flash', 'k2 (Low–High → High)', 'Added claude-sonnet-5-6',
      'Tools', 'Turned on Built-in browser', 'Turned off WebSearch', 'Turned off FetchURL', 'github: no tools', 'my_server: 1 tool',
    ]);
  });
});

describe('helpers', () => {
  it('starts a message as one line without Markdown marks', () => {
    expect(lineText('## Done\n\n- [x] **Bold** and *slanted* `snake_case*` in [a link](https://x.y/z).\n- 2 * 3 * 4\n\n```ts\nconst a = 1;\n```')).toBe('Done Bold and slanted snake_case* in a link. 2 * 3 * 4 const a = 1;');
    expect(lineText('| A | B |\n| --- | --- |\n| 1 | 2 |\n\n---\n\n> 1. Quoted<br>text')).toBe('A B 1 2 Quoted text');
    expect(lineText('标题\n\n正文')).toBe('标题正文');
  });

  it('reduces Markdown to one plain line', () => {
    expect(previewText('**Bold** and `code` in [a link](https://x.y).\nSecond line\n\nNext paragraph')).toBe('Bold and code in a link. Second line');
    expect(previewText('## 标题\n\n正文')).toBe('标题');
  });

  it('uses only icons the app has', async () => {
    const files = import.meta.glob(['../../../src/renderer/features/projects/Thread*.vue', '../../../src/renderer/features/projects/Project*.vue', '../../../src/renderer/features/projects/thread*.ts', '../../../src/renderer/features/chat/{ActivityLine,PeerIcon,ProjectMessage,QuestionStrip,ThreadQuestion}.vue', '../../../src/renderer/features/chat/tool-calls/ProjectThreadTool.vue'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    const names = Object.values(files).flatMap((source) => [...source.matchAll(/(?:<Icon [^>]*?(?<![:\w-])name="|\bicon: ')([a-z-]+)["']/g)].map((match) => match[1]!));
    expect(names.length).toBeGreaterThan(20);
    expect(names.filter((name) => getIcon(name as IconName) === undefined)).toEqual([]);
  });

  it('marks a recommended option on the question card', () => {
    const { host } = mount(ProjectQuestionCard, {
      question: { questionId: 'q', sessionId: 's1', questions: [{ id: 'i', question: 'Which?', options: [{ id: 'a', label: 'A', recommended: true }, { id: 'b', label: 'B' }] }] },
    });
    expect(host.querySelectorAll('.pq-recommended')).toHaveLength(1);
  });
});
