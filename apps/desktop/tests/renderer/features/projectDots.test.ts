// @vitest-environment jsdom
import { createApp, h } from 'vue';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppProjectThread } from '../../../src/renderer/core/api';
import { projectThreadFixture } from '../../../src/renderer/client/testing';
import { createKimiI18n } from '../../../src/renderer/i18n';
import ThreadList from '../../../src/renderer/features/projects/ThreadList.vue';
import ThreadMark from '../../../src/renderer/features/projects/ThreadMark.vue';
import ThreadNotice from '../../../src/renderer/features/projects/ThreadNotice.vue';
import ThreadRow from '../../../src/renderer/features/projects/ThreadRow.vue';
import ThreadSwitcher from '../../../src/renderer/features/projects/ThreadSwitcher.vue';
import ThreadTitle from '../../../src/renderer/features/projects/ThreadTitle.vue';
import NoticeCard from '../../../src/renderer/features/projects/settings/NoticeCard.vue';

const cleanups: Array<() => void> = [];
const later = (minutes: number): string => new Date(Date.now() + minutes * 60_000).toISOString();

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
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
    expect(hosts.filter((_, at) => at !== 3).map(isDot)).toEqual(hosts.filter((_, at) => at !== 3).map(() => true));
    expect(hosts[3]!.querySelector('.thread-status-dot.is-waiting_on_you')).not.toBeNull();
    expect(hosts[3]!.querySelector('.thread-status-label')?.textContent).toBe('Waiting on you');
    expect(hosts.at(-1)!.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Waiting on you');
    expect(hosts[3]!.querySelector('button')?.getAttribute('aria-label')).toContain('Waiting on you');
  });

  it('gives a finished or failed sub-session only its own mark, with no unread dot', () => {
    const idle = row(finished('a'));
    expect(idle.querySelector('.thread-status-dot')?.classList.contains('is-idle')).toBe(true);
    expect(isDot(idle)).toBe(false);
    expect(idle.querySelector('button')?.getAttribute('aria-label')).not.toContain('not opened yet');
    const failed = row(finished('f', { status: 'failed', lastTurn: { outcome: 'failed', at: later(1) } }));
    expect(failed.querySelector('.thread-status-dot')?.classList.contains('is-failed')).toBe(true);
    expect(failed.querySelector('.kw-dot--unread')).toBeNull();
    expect(row(finished('g', { status: 'working' })).querySelector('.thread-status-dot')?.classList.contains('is-working')).toBe(true);
    expect(isDot(row(finished('d', { status: 'done' })))).toBe(false);
  });

  it('puts no dot on group headers or "Show all", folded or not', () => {
    const waiting = projectThreadFixture({ id: 'w', title: 'w', status: 'waiting_on_you' });
    const threads = [waiting, ...Array.from({ length: 12 }, (_, at) => finished(`t${at}`, { updatedAt: later(-at) }))];
    for (const folded of [{}, { idle: true }]) {
      const host = mount(ThreadList, { threads, roles: [], search: '', folded });
      expect(host.querySelector('.thread-group-label [role="img"]')).toBeNull();
      expect(host.querySelector('.thread-group-all [role="img"]')).toBeNull();
      expect(host.querySelector('.kw-dot--unread')).toBeNull();
    }
  });

  it('left no question mark behind', () => {
    const sources = import.meta.glob('../../../src/renderer/features/**/*.vue', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    expect(Object.keys(sources).length).toBeGreaterThan(100);
    expect(Object.keys(sources).filter((name) => sources[name]!.includes('M5.2 5.5A1.85'))).toEqual([]);
  });
});
