// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, reactive, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppProjectThread } from '../../../src/renderer/core/api';
import { projectNewsStore } from '../../../src/renderer/client/stores';
import { projectThreadFixture } from '../../../src/renderer/client/testing';
import { createKimiI18n } from '../../../src/renderer/i18n';
import ThreadList from '../../../src/renderer/features/projects/ThreadList.vue';
import ThreadMark from '../../../src/renderer/features/projects/ThreadMark.vue';
import ThreadNotice from '../../../src/renderer/features/projects/ThreadNotice.vue';
import ThreadRow from '../../../src/renderer/features/projects/ThreadRow.vue';
import ThreadsDot from '../../../src/renderer/features/projects/ThreadsDot.vue';
import ThreadSwitcher from '../../../src/renderer/features/projects/ThreadSwitcher.vue';
import ThreadTitle from '../../../src/renderer/features/projects/ThreadTitle.vue';
import NoticeCard from '../../../src/renderer/features/projects/settings/NoticeCard.vue';
import { useThreadSeen } from '../../../src/renderer/features/projects/useThreadSeen';

const cleanups: Array<() => void> = [];
const later = (minutes: number): string => new Date(Date.now() + minutes * 60_000).toISOString();

beforeEach(() => {
  localStorage.clear();
  projectNewsStore().reloadSeen();
});
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
  vi.unstubAllGlobals();
});

function mount(component: unknown, props: Record<string, unknown>): HTMLElement {
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp({ render: () => h(component as never, props) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  cleanups.push(() => {
    app.unmount();
    host.remove();
  });
  return host;
}

const isDot = (host: HTMLElement): boolean => {
  const circle = host.querySelector('.thread-mark circle');
  return host.querySelectorAll('.thread-mark > *').length === 1 && circle?.getAttribute('r') === '3.5' && circle.getAttribute('fill') === 'currentColor';
};
const finished = (id: string, over: Partial<AppProjectThread> = {}): AppProjectThread =>
  projectThreadFixture({ id, title: id, status: 'idle', lastTurn: { outcome: 'completed', at: later(1) }, ...over });
const row = (thread: AppProjectThread): HTMLElement => mount(ThreadRow, { thread, roles: [], now: Date.now() });

describe('the dot for something new', () => {
  it('is the same quiet dot wherever something waits on you', () => {
    const waiting = projectThreadFixture({ id: 'w', title: 'Tests', status: 'waiting_on_you' });
    const hosts = [
      mount(ThreadMark, { status: 'waiting_on_you' }),
      mount(ThreadNotice, { title: 'Interrupted' }),
      mount(NoticeCard, { title: 'Merge' }),
      row(waiting),
      mount(ThreadSwitcher, { threads: [waiting], roles: [] }),
      mount(ThreadTitle, { thread: waiting, threads: [waiting], roles: [] }),
    ];
    expect(hosts.map(isDot)).toEqual(hosts.map(() => true));
    expect(hosts.at(-1)!.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Waiting on you');
    expect(hosts[3]!.querySelector('button')?.getAttribute('aria-label')).toContain('Waiting on you');
  });

  it('marks a thread that finished until it was on screen, in words too', async () => {
    const thread = finished('a');
    const host = row(thread);
    expect(isDot(host)).toBe(true);
    expect(host.querySelector('button')?.getAttribute('aria-label')).toContain('Finished, not opened yet');
    projectNewsStore().markSeen('a', thread.lastTurn?.at);
    await nextTick();
    expect(isDot(host)).toBe(false);
    expect(host.querySelector('button')?.getAttribute('aria-label')).not.toContain('not opened yet');
  });

  it('leaves failed and working threads their own mark', () => {
    expect(row(finished('f', { status: 'failed' })).querySelector('.thread-mark')?.classList.contains('is-failed')).toBe(true);
    expect(row(finished('g', { status: 'working' })).querySelector('.thread-mark')?.classList.contains('is-working')).toBe(true);
    expect(isDot(row(finished('d', { status: 'done' })))).toBe(false);
  });

  it('adds a dot to a thread that could not finish until it was opened', async () => {
    const thread = finished('f', { status: 'failed', lastTurn: { outcome: 'failed', at: later(1) } });
    const host = row(thread);
    expect(host.querySelector('.kw-dot--unread')).not.toBeNull();
    expect(host.querySelector('button')?.getAttribute('aria-label')).toContain('Not opened yet');
    projectNewsStore().markSeen('f', thread.lastTurn?.at);
    await nextTick();
    expect(host.querySelector('.kw-dot--unread')).toBeNull();
  });

  it('says what waits and what was not opened yet, and nothing for done and working threads', () => {
    const waiting = projectThreadFixture({ id: 'w', title: 'w', status: 'waiting_on_you' });
    const label = (threads: AppProjectThread[]) => mount(ThreadsDot, { threads }).querySelector('[role="img"]')?.getAttribute('aria-label');
    expect(label([finished('d', { status: 'done' }), finished('g', { status: 'working' })])).toBeUndefined();
    expect(label([waiting, finished('n')])).toBe('1 sub-session is waiting on you\n1 finished, not opened yet');
  });

  it('marks a group that hides a dot, folded or behind "Show all"', () => {
    const threads = Array.from({ length: 12 }, (_, at) => finished(`t${at}`, { updatedAt: later(-at), ...(at < 11 ? { lastTurn: undefined } : {}) }));
    const list = (folded: Record<string, boolean>) => mount(ThreadList, { threads, roles: [], search: '', folded });
    expect(list({}).querySelector('.thread-group-all [role="img"]')).not.toBeNull();
    expect(list({}).querySelector('.thread-group-label [role="img"]')).not.toBeNull();
    expect(list({ idle: true }).querySelector('.thread-group-label [role="img"]')).not.toBeNull();
    projectNewsStore().markSeen('t11', threads[11]!.lastTurn?.at);
    expect(list({ idle: true }).querySelector('.thread-group-label [role="img"]')).toBeNull();
  });

  it('left no question mark behind', () => {
    const sources = import.meta.glob('../../../src/renderer/features/**/*.vue', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    expect(Object.keys(sources).length).toBeGreaterThan(100);
    expect(Object.keys(sources).filter((name) => sources[name]!.includes('M5.2 5.5A1.85'))).toEqual([]);
  });
});

it('counts a thread as seen only while it is on screen and the window is visible', async () => {
  let report: (visible: boolean) => void = () => {};
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
      report = (visible) => callback([{ isIntersecting: visible }]);
    }
    observe(): void {}
    disconnect(): void {}
  });
  const state = reactive({ thread: finished('s') });
  mount(defineComponent({
    setup() {
      const el = ref<HTMLElement | null>(null);
      useThreadSeen(() => state.thread, () => el.value);
      return () => h('div', { ref: el });
    },
  }), {});
  await nextTick();
  expect(projectNewsStore().threadHasNews(state.thread)).toBe(true);
  report(true);
  await nextTick();
  expect(projectNewsStore().threadHasNews(state.thread)).toBe(false);
  report(false);
  await nextTick();
  state.thread = finished('s', { lastTurn: { outcome: 'failed', at: later(5) } });
  await nextTick();
  expect(projectNewsStore().threadHasNews(state.thread)).toBe(true);
});
