// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, reactive, ref, type Component } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppProjectThread } from '../../../src/renderer/core/api';
import { atlasProjectFixture, projectThreadFixture, projectWorktreeFixture, PROJECT_FIXTURE_NOW } from '../../../src/renderer/client/testing';
import { createKimiI18n } from '../../../src/renderer/i18n';

vi.mock('../../../src/renderer/markdown', () => ({ Markdown: { props: ['text'], template: '<div>{{ text }}</div>' } }));

import QuestionStrip from '../../../src/renderer/features/chat/QuestionStrip.vue';
import ThreadList from '../../../src/renderer/features/projects/ThreadList.vue';
import MoreMenu from '../../../src/renderer/features/projects/MoreMenu.vue';
import ThreadSwitcher from '../../../src/renderer/features/projects/ThreadSwitcher.vue';
import ThreadTitle from '../../../src/renderer/features/projects/ThreadTitle.vue';
import { threadNote, threadPlace, threadTime } from '../../../src/renderer/features/projects/threadPresentation';

const fixture = atlasProjectFixture();
const { threads } = fixture;
const { roles } = fixture.detail;
const mounted: (() => void)[] = [];

function mount(component: Component, props: Record<string, unknown>, locale: 'en' | 'zh' = 'en'): HTMLElement {
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp({ render: () => h(component, props) });
  app.use(createKimiI18n({ locale }));
  app.mount(host);
  mounted.push(() => {
    app.unmount();
    host.remove();
  });
  return host;
}

function mountList(props: Record<string, unknown> = {}, locale: 'en' | 'zh' = 'en') {
  const state = reactive({ search: '', folded: {} as Record<string, boolean> });
  const events: [string, ...unknown[]][] = [];
  const record = (name: string) => (...args: unknown[]) => events.push([name, ...args]);
  const host = mount(defineComponent({
    setup: () => () => h(ThreadList, {
      threads,
      roles,
      ...state,
      'onUpdate:search': (value: string) => { state.search = value; },
      'onUpdate:folded': (value: Record<string, boolean>) => { state.folded = value; },
      onOpen: record('open'),
      onOpenBrowser: record('openBrowser'),
      onNew: record('new'),
      onContinueAll: record('continueAll'),
      onRetry: record('retry'),
      onStop: record('stop'),
      onDelete: record('delete'),
      ...props,
    }),
  }), {}, locale);
  return { host, state, events };
}

const rows = (host: ParentNode): HTMLElement[] => [...host.querySelectorAll<HTMLElement>('.thread-row')];
const section = (host: HTMLElement, name: string): HTMLElement => host.querySelector<HTMLElement>(`section[aria-label="${name}"]`)!;
const button = (host: ParentNode, text: string): HTMLButtonElement =>
  [...host.querySelectorAll('button')].find((item) => item.textContent.trim() === text || item.getAttribute('aria-label') === text)!;
const press = (target: Element, key: string): void => {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
};

afterEach(() => {
  while (mounted.length > 0) mounted.pop()!();
  vi.useRealTimers();
});

describe('thread list', () => {
  it('groups 128 threads with counts, shows eight of a long group, and keeps Done folded', () => {
    const { host } = mountList();
    expect(host.querySelector('input')!.placeholder).toBe('Search 128 sub-sessions');
    expect([...host.querySelectorAll('.thread-group-label')].map((item) => item.textContent.replaceAll(/\s+/g, ' ').trim()))
      .toEqual(['Waiting on you3', 'Working14', 'Idle25', 'Done86']);
    expect(rows(section(host, 'Waiting on you'))).toHaveLength(3);
    expect(rows(section(host, 'Working'))).toHaveLength(8);
    expect(rows(section(host, 'Done'))).toHaveLength(0);
    expect(section(host, 'Waiting on you').querySelector('.thread-group-head button')).toBeNull();
  });

  it('shows the whole group, then folds and opens it again', async () => {
    const { host } = mountList();
    button(host, 'Show all 25').click();
    await nextTick();
    expect(rows(section(host, 'Idle'))).toHaveLength(25);
    const head = section(host, 'Idle').querySelector<HTMLButtonElement>('.thread-group-head button')!;
    head.click();
    await nextTick();
    expect(rows(section(host, 'Idle'))).toHaveLength(0);
    expect(head.getAttribute('aria-expanded')).toBe('false');
    head.click();
    await nextTick();
    expect(rows(section(host, 'Idle'))).toHaveLength(8);
  });

  it('searches titles and roles in every group and marks the match', async () => {
    const { host, state } = mountList();
    state.search = 'review the';
    await nextTick();
    expect(host.querySelector('[role=status]')!.textContent).toBe('9 sub-sessions');
    expect(rows(host)).toHaveLength(9);
    expect([...host.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual(Array.from({ length: 9 }, () => 'Review the'));
    state.search = 'writing';
    await nextTick();
    expect(rows(host).every((row) => row.querySelector('.thread-row-main')!.getAttribute('aria-label')!.includes('Writing') || row.querySelector('.is-note'))).toBe(true);
    state.search = 'invoice';
    await nextTick();
    expect(host.querySelector('[role=status]')!.textContent).toBe('No sub-sessions match “invoice”. Search looks at titles and templates.');
    button(host, 'Clear search').click();
    await nextTick();
    expect(state.search).toBe('');
    expect(document.activeElement).toBe(host.querySelector('input'));
  });

  it('says what threads are for, and starts one', () => {
    const { host, events } = mountList({ threads: [] });
    expect(host.querySelector('[data-empty="threads"]')!.textContent).toContain('sub-sessions that run side by side');
    button(host.querySelector<HTMLElement>('[data-empty="threads"]')!, 'New sub-session').click();
    expect(events).toEqual([['new']]);
  });

  it('puts failed, stopped and interrupted threads under Idle and queued ones under Working, with the reason', () => {
    const list = (['failed', 'stopped', 'interrupted', 'queued'] as const).map((status) =>
      projectThreadFixture({ id: status, title: status, status, ...(status === 'queued' ? { waitReason: { kind: 'disk' } } : {}) }));
    list.push(projectThreadFixture({ id: 'offline', title: 'offline', status: 'queued', waitReason: { kind: 'offline' } }));
    const { host, events } = mountList({ threads: list });
    const names = (group: string) => rows(section(host, group)).map((row) => row.querySelector('.thread-row-main')!.getAttribute('aria-label'));
    expect(names('Working').join()).toContain('Needs disk space');
    expect(names('Working').join()).toContain('No network');
    expect(names('Idle').join()).toMatch(/Couldn’t finish.*Stopped.*Interrupted|Interrupted.*Couldn’t finish/s);
    expect(section(host, 'Idle').querySelectorAll('.is-failed, .is-stopped, .is-interrupted')).toHaveLength(3);
    button(host, 'Continue all').click();
    expect(events).toEqual([['continueAll']]);
  });

  it('moves with the arrow keys, from the search field and back', async () => {
    const { host, events, state } = mountList();
    const input = host.querySelector('input')!;
    input.focus();
    press(input, 'ArrowDown');
    const first = rows(host)[0]!.querySelector<HTMLElement>('button')!;
    expect(document.activeElement).toBe(first);
    press(first, 'ArrowDown');
    expect((document.activeElement as HTMLElement).dataset['threadRow']).toBe('keep');
    await nextTick();
    expect(host.querySelectorAll('.thread-row-main[tabindex="0"]')).toHaveLength(1);
    press(document.activeElement!, 'ArrowUp');
    press(document.activeElement!, 'ArrowUp');
    expect(document.activeElement).toBe(input);
    state.search = 'node 24';
    await nextTick();
    press(input, 'Enter');
    expect(events).toEqual([['open', 'node']]);
    press(input, 'Escape');
    expect(state.search).toBe('');
  });

  it('offers what fits the state in the row menu', async () => {
    const { host, events } = mountList({ threads: [projectThreadFixture({ id: 'x', title: 'X', status: 'failed' })] });
    button(host, 'More').click();
    await nextTick();
    const items = () => [...document.querySelectorAll<HTMLElement>('.thread-menu [role=menuitem]')];
    expect(items().map((item) => item.textContent.trim())).toEqual(['Retry now', 'Mark done', 'Delete']);
    items()[0]!.click();
    expect(events).toEqual([['retry', 'x']]);
  });

  it('opens the browser page of a thread and is Chinese when the app is', () => {
    const { host, events } = mountList({}, 'zh');
    host.querySelector<HTMLElement>('[aria-label="打开它的浏览器页面"]')!.click();
    expect(events[0]?.[0]).toBe('openBrowser');
    expect(host.querySelector('input')!.placeholder).toBe('搜索 128 个子会话');
  });

  it('shows only the first rows of 1,000 threads until asked', () => {
    const many = Array.from({ length: 1000 }, (_, index) => projectThreadFixture({ id: `n${index}`, title: `Thread ${index}`, status: index % 2 === 0 ? 'idle' : 'done' }));
    const { host } = mountList({ threads: many });
    expect(rows(host)).toHaveLength(8);
    expect(button(host, 'Show all 500')).toBeDefined();
  });
});

describe('a very long list', () => {
  it('draws the rows near the visible part only, and more when scrolled to', async () => {
    const observed: { callback: IntersectionObserverCallback; targets: HTMLElement[] }[] = [];
    vi.stubGlobal('IntersectionObserver', class {
      private readonly entry;
      constructor(callback: IntersectionObserverCallback) {
        this.entry = { callback, targets: [] as HTMLElement[] };
        observed.push(this.entry);
      }
      observe(target: HTMLElement): void { this.entry.targets.push(target); }
      unobserve(): void {}
      disconnect(): void {}
    });
    const many = Array.from({ length: 1000 }, (_, index) => projectThreadFixture({ id: `n${index}`, title: `Thread ${index}`, status: 'idle' }));
    const { host, state } = mountList({ threads: many });
    state.search = 'thread';
    await nextTick();
    expect(host.querySelector('[role=status]')!.textContent).toBe('1000 sub-sessions');
    expect(rows(host)).toHaveLength(40);
    const chunks = [...host.querySelectorAll<HTMLElement>('[data-chunk]')];
    expect(chunks.reduce((height, chunk) => height + Number.parseInt(chunk.style.height, 10), 0)).toBe(30_000);
    for (const { callback, targets } of observed) {
      if (targets.includes(chunks[20]!)) callback([{ target: chunks[20]!, isIntersecting: true } as never], {} as never);
    }
    await nextTick();
    expect(rows(host)).toHaveLength(80);
    expect(chunks[20]!.querySelector('[data-thread-row="n800"]')).not.toBeNull();
    vi.unstubAllGlobals();
  });
});

describe('what a row and the header say', () => {
  const t = (key: string, params?: Record<string, unknown>, plural?: number): string =>
    createKimiI18n({ locale: 'en' }).global.t(key, params ?? {}, plural ?? 1);
  const worktree = (link: 'attached' | 'missing' = 'attached'): AppProjectThread['workspace'] =>
    ({ kind: 'worktree', worktreeId: 'w', path: '/w', branch: 'kimi/1224-a7f3', baseRef: 'main', baseCommit: 'abc', link });

  it('says where a thread works', () => {
    const place = (thread: Partial<AppProjectThread>, context = {}) => threadPlace(t, 'en', projectThreadFixture({ id: 'a', ...thread }), context);
    expect(place({ workspace: worktree() }).text).toBe('kimi/1224-a7f3');
    expect(place({ workspace: worktree('missing') })).toMatchObject({ text: 'Folder deleted', tone: 'warning' });
    expect(place({ status: 'queued', waitReason: { kind: 'worktree', step: 'setup' } }).text).toBe('Setting up');
    const users = [{ threadId: 'a', title: 'A' }, { threadId: 'b', title: 'B' }, { threadId: 'c', title: 'C' }];
    expect(place({ workspace: { kind: 'main', path: '/p' } }, { mainFolderUsers: users })).toMatchObject({
      text: 'Main folder, shared by 3 sub-sessions',
      detail: 'Shared with B and C',
    });
    expect(place({ workspace: { kind: 'main', path: '/p' } }, { mainFolderUsers: users.slice(0, 1) }).text).toBe('Main folder');
  });

  it('marks only exceptions on a row', () => {
    const done = projectThreadFixture({ status: 'done', workspace: worktree() });
    expect(threadNote(t, 'en', done)).toBeUndefined();
    expect(threadNote(t, 'en', done, projectWorktreeFixture({ state: 'kept', keptReason: 'unmerged' }))?.text).toBe('Not merged');
    const uncommitted = projectWorktreeFixture({ state: 'kept', keptReason: 'uncommitted' });
    expect(threadNote(t, 'en', done, uncommitted)).toEqual({ text: 'Files left', tone: 'warning' });
    const loss = {
      worktreeId: uncommitted.id, checked: true, uncommittedFiles: ['draft.md'], unmergedCommits: 0,
      mergeInProgress: false, submoduleWork: false, inUse: false,
    };
    expect(threadNote(t, 'en', done, { ...uncommitted, loss })?.text).toBe('1 file left');
    expect(threadNote(t, 'en', projectThreadFixture({ status: 'working', workspace: worktree() }), projectWorktreeFixture({
      state: 'in_use', setup: { status: 'failed', at: PROJECT_FIXTURE_NOW },
    }))?.text).toBe('Setup failed');
  });

  it('shortens times and falls back to the date after a week', () => {
    const now = Date.parse(PROJECT_FIXTURE_NOW);
    const at = (minutes: number) => threadTime(t, 'en', new Date(now - minutes * 60_000).toISOString(), now);
    expect([at(4), at(59.9), at(125), at(3 * 1440), at(9 * 1440)]).toEqual(['4m', '59m', '2h', '3d', 'Dec 15']);
    const zh = createKimiI18n({ locale: 'zh' }).global;
    const inChinese = (minutes: number) =>
      threadTime((key, params) => zh.t(key, params ?? {}), 'zh', new Date(now - minutes * 60_000).toISOString(), now);
    expect([inChinese(4), inChinese(125), inChinese(3 * 1440), inChinese(9 * 1440)]).toEqual(['4 分钟', '2 小时', '3 天', '12月15日']);
  });
});

describe('thread switcher', () => {
  it('starts on the open thread, filters, and goes with Enter', async () => {
    const picked: string[] = [];
    const host = mount(ThreadSwitcher, { threads, roles, activeThreadId: 'keep', onSelect: (id: string) => picked.push(id) });
    const input = host.querySelector('input')!;
    const selected = () => host.querySelector('[aria-selected=true]')!.getAttribute('aria-label');
    expect(document.activeElement).toBe(input);
    expect(selected()).toContain('Decide how long deleted libraries stay');
    expect(host.querySelectorAll('[role=option]')).toHaveLength(40);
    input.value = 'review';
    input.dispatchEvent(new Event('input'));
    await nextTick();
    press(input, 'ArrowDown');
    await nextTick();
    expect(input.getAttribute('aria-activedescendant')).toBe(host.querySelector('[aria-selected=true]')!.id);
    const expected = rows(host).findIndex((row) => row.classList.contains('is-active'));
    expect(expected).toBe(1);
    press(input, 'Enter');
    expect(picked).toHaveLength(1);
  });

  it('says in words that no sub-session matches the search', async () => {
    const host = mount(ThreadSwitcher, { threads, roles, activeThreadId: 'keep' });
    const input = host.querySelector('input')!;
    input.value = ' zzz-nothing ';
    input.dispatchEvent(new Event('input'));
    await nextTick();
    expect(host.querySelector('.thread-switcher-none')?.textContent).toBe('No sub-sessions match “zzz-nothing”');
  });
});

describe('thread title menus', () => {
  const tap = async (target: Element): Promise<void> => {
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    (target as HTMLElement).click();
    await nextTick();
    await nextTick();
  };
  const switcher = () => document.querySelector<HTMLElement>('.thread-switcher');
  const threadMenu = () => document.querySelector<HTMLElement>('.thread-menu');

  function mountTitle() {
    const switched: string[] = [];
    const host = mount(defineComponent({
      setup: () => () => h('div', [
        h(ThreadTitle, { thread: threads[0], threads, roles, onSwitch: (id: string) => switched.push(id) }),
        h(MoreMenu, { items: [{ id: 'a', label: 'Other' }], label: 'Other menu' }),
      ]),
    }), {});
    return { host, switched, pick: host.querySelector<HTMLElement>('.thread-title-pick')!, more: button(host, 'More'), other: button(host, 'Other menu') };
  }

  it('opens the switcher above the page, and never together with another menu', async () => {
    const { host, pick, more, other } = mountTitle();
    await tap(pick);
    expect(switcher()).not.toBeNull();
    expect(host.contains(switcher())).toBe(false);
    expect(switcher()!.classList).toContain('ui-menu-floating');
    expect(pick.getAttribute('aria-expanded')).toBe('true');

    await tap(more);
    await vi.waitFor(() => expect(switcher()).toBeNull());
    expect(threadMenu()).not.toBeNull();

    await tap(pick);
    await vi.waitFor(() => expect(threadMenu()).toBeNull());
    expect(switcher()).not.toBeNull();

    await tap(other);
    await vi.waitFor(() => expect(switcher()).toBeNull());
    expect(document.querySelector('.more-menu')).not.toBeNull();

    await tap(pick);
    await vi.waitFor(() => expect(document.querySelector('.more-menu')).toBeNull());
    expect(switcher()).not.toBeNull();

    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await nextTick();
    await vi.waitFor(() => expect(switcher()).toBeNull());
  });

  it('keeps a click inside the switcher open, and closes it with its own button', async () => {
    const { pick } = mountTitle();
    await tap(pick);
    switcher()!.querySelector('input')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await nextTick();
    expect(switcher()).not.toBeNull();
    await tap(pick);
    await vi.waitFor(() => expect(switcher()).toBeNull());
  });

  it('closes only the switcher on Escape and gives the focus back to its button', async () => {
    const { pick } = mountTitle();
    await tap(pick);
    const input = switcher()!.querySelector('input')!;
    expect(document.activeElement).toBe(input);
    let passedOn = false;
    const listen = () => (passedOn = true);
    document.addEventListener('keydown', listen);
    press(input, 'Escape');
    document.removeEventListener('keydown', listen);
    await nextTick();
    await vi.waitFor(() => expect(switcher()).toBeNull());
    expect(passedOn).toBe(false);
    expect(document.activeElement).toBe(pick);
  });

  it('goes to the chosen thread with Enter and closes', async () => {
    const { pick, switched } = mountTitle();
    await tap(pick);
    const input = switcher()!.querySelector('input')!;
    press(input, 'ArrowDown');
    press(input, 'Enter');
    await nextTick();
    expect(switched).toHaveLength(1);
    expect(switched[0]).not.toBe(threads[0]!.id);
    await vi.waitFor(() => expect(switcher()).toBeNull());
    expect(document.activeElement).toBe(pick);
  });
});

describe('questions of several threads', () => {
  const questions = ['node', 'keep', 'picker'].map((threadId, index) => ({
    threadId,
    title: threads.find((thread) => thread.id === threadId)!.title,
    interaction: {
      kind: 'question',
      question: {
        questionId: `q${index}`,
        sessionId: 's',
        questions: [{ id: 'item', question: `Question ${index}?`, options: [{ id: 'a', label: 'First' }, { id: 'b', label: 'Second' }] }],
      },
    },
  }));

  function mountStrip(list = questions, props: Record<string, unknown> = {}) {
    const index = ref(0);
    const items = ref(list);
    const events: unknown[][] = [];
    const host = mount(defineComponent({
      setup: () => () => h(QuestionStrip, {
        questions: items.value as never,
        index: index.value,
        'onUpdate:index': (value: number) => { index.value = value; },
        onAnswer: (...args: unknown[]) => events.push(['answer', ...args]),
        onOpenThread: (...args: unknown[]) => events.push(['open', ...args]),
        ...props,
      }),
    }), {});
    return { host, index, items, events };
  }

  it('opens on the first question and pages through the threads', async () => {
    const { host, events } = mountStrip();
    expect(host.textContent).toContain('1/3');
    expect(button(host, 'Previous sub-session that asks').disabled).toBe(true);
    button(host, 'Next sub-session that asks').click();
    await nextTick();
    expect(host.textContent).toContain('2/3');
    expect(host.textContent).toContain('Question 1?');
    host.querySelectorAll<HTMLElement>('.pq-option')[1]!.click();
    expect(events).toEqual([['answer', 'q1', { answers: { item: { kind: 'single', optionId: 'b' } }, method: 'click' }]]);
  });

  it('stays on a question that exists when one is answered', async () => {
    const { host, index, items } = mountStrip();
    index.value = 2;
    await nextTick();
    items.value = questions.slice(0, 2);
    await nextTick();
    await nextTick();
    expect(host.textContent).toContain('2/2');
  });

  it('does not take a click meant for a question that was just answered elsewhere', async () => {
    vi.useFakeTimers();
    const { host, items, events } = mountStrip();
    items.value = questions.slice(1);
    await nextTick();
    expect(host.textContent).toContain('Question 1?');
    host.querySelector<HTMLElement>('.pq-option')!.click();
    expect(events).toEqual([]);
    vi.advanceTimersByTime(700);
    await nextTick();
    host.querySelector<HTMLElement>('.pq-option')!.click();
    expect(events).toHaveLength(1);
    expect(events[0]![1]).toBe('q1');
  });

  it('answers with a number key, and sends you to the thread to reply in your own words', async () => {
    const { host, events } = mountStrip(questions.slice(0, 1), { other: true });
    expect(host.querySelector('.qs-thread')!.textContent).toBe('Upgrade to Node 24');
    const options = host.querySelector('.pq-options')!;
    press(options, '1');
    button(host, 'reply in the sub-session').click();
    expect(events).toEqual([
      ['answer', 'q0', { answers: { item: { kind: 'single', optionId: 'a' } }, method: 'number_key' }],
      ['open', 'node', true],
    ]);
  });

  it('collects several choices before sending', async () => {
    const [first] = questions;
    const multi = { ...first!, interaction: { kind: 'question', question: { ...first!.interaction.question, questions: [{ ...first!.interaction.question.questions[0]!, multiSelect: true }] } } };
    const { host, events } = mountStrip([multi]);
    for (const option of host.querySelectorAll<HTMLElement>('[role=checkbox]')) {
      option.click();
      await nextTick();
    }
    expect(events).toEqual([]);
    button(host, 'Continue').click();
    expect(events).toEqual([['answer', 'q0', { answers: { item: { kind: 'multi', optionIds: ['a', 'b'] } }, method: 'click' }]]);
  });
});
