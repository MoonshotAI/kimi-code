// @vitest-environment jsdom
import { createApp, h, nextTick, reactive } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import EmptyFigure from '../../../src/renderer/features/projects/empty/EmptyFigure.vue';
import { FIGURE_NAMES } from '../../../src/renderer/features/projects/empty/figures';
import ProjectEmpty from '../../../src/renderer/features/projects/empty/ProjectEmpty.vue';

const cleanups: Array<() => void> = [];
let observers: { el: Element; report: (visible: boolean) => void }[] = [];
let still = false;

beforeEach(() => {
  observers = [];
  still = false;
  vi.useFakeTimers();
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private readonly callback: (entries: { isIntersecting: boolean }[]) => void) {}
    observe(el: Element): void {
      observers.push({ el, report: (visible) => this.callback([{ isIntersecting: visible }]) });
    }
    disconnect(): void {}
  });
  vi.stubGlobal('matchMedia', () => ({ matches: still, addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount(component: unknown, props: Record<string, unknown>, locale = 'en'): HTMLElement {
  const host = document.createElement('div');
  host.dataset['figureArea'] = '';
  document.body.append(host);
  const state = reactive(props);
  const app = createApp({ render: () => h(component as never, { ...state }) });
  app.use(createKimiI18n({ locale }));
  app.mount(host);
  cleanups.push(() => {
    app.unmount();
    host.remove();
  });
  return host;
}

const moving = (host: HTMLElement): boolean => host.querySelector('.project-figure')!.classList.contains('is-moving');
const see = async (host: HTMLElement, visible = true): Promise<void> => {
  for (const { el, report } of observers) if (host.contains(el)) report(visible);
  await nextTick();
};
const loopEnds = async (host: HTMLElement): Promise<void> => {
  host.querySelector('.project-figure *')!.dispatchEvent(new Event('animationiteration', { bubbles: true }));
  await nextTick();
};
const wait = async (ms: number): Promise<void> => {
  vi.advanceTimersByTime(ms);
  await nextTick();
};

describe('empty states', () => {
  it.each(FIGURE_NAMES)('draws %s and says in both languages what the place is for', (kind) => {
    for (const locale of ['en', 'zh']) {
      const host = mount(ProjectEmpty, { kind, query: 'tax' }, locale);
      expect(host.querySelectorAll('.project-figure path').length).toBeGreaterThan(0);
      expect(host.querySelector('.project-figure')?.getAttribute('aria-hidden')).toBe('true');
      expect(host.querySelector('p')?.textContent?.trim()).not.toBe('');
      expect(host.textContent).not.toContain('projectEmpty.');
    }
  });

  it('sends its one action, and has none where there is nothing to do', () => {
    const onAct = vi.fn();
    mount(ProjectEmpty, { kind: 'projects-search', query: 'tax', onAct }).querySelector('button')!.click();
    expect(onAct).toHaveBeenCalledTimes(1);
    expect(mount(ProjectEmpty, { kind: 'made' }).querySelector('button')).toBeNull();
    expect(mount(ProjectEmpty, { kind: 'projects-search', query: 'tax' }).textContent).toContain('No Tower Projects match “tax”.');
  });
});

describe('motion of the figures', () => {
  it('moves a large figure only while it is visible', async () => {
    const host = mount(EmptyFigure, { kind: 'tower' });
    expect(moving(host)).toBe(false);
    await see(host);
    expect(moving(host)).toBe(true);
    await see(host, false);
    expect(moving(host)).toBe(false);
  });

  it('lets compact figures take turns once, then moves only the one under the pointer', async () => {
    const [first, second] = [mount(ProjectEmpty, { kind: 'files' }), mount(ProjectEmpty, { kind: 'made' })];
    await see(first);
    await see(second);
    await wait(700);
    expect([moving(first), moving(second)]).toEqual([true, false]);
    await loopEnds(first);
    expect(moving(first)).toBe(false);
    await wait(500);
    expect([moving(first), moving(second)]).toEqual([false, true]);
    await loopEnds(second);
    await wait(5000);
    expect([moving(first), moving(second)]).toEqual([false, false]);
    first.dispatchEvent(new Event('pointerenter'));
    await nextTick();
    expect([moving(first), moving(second)]).toEqual([true, false]);
    await loopEnds(first);
    expect(moving(first)).toBe(true);
    first.dispatchEvent(new Event('pointerleave'));
    await loopEnds(first);
    expect(moving(first)).toBe(false);
  });

  it('never moves with reduced motion', async () => {
    still = true;
    const large = mount(ProjectEmpty, { kind: 'threads', size: 'lg' });
    const compact = mount(ProjectEmpty, { kind: 'roles' });
    await see(large);
    await see(compact);
    await wait(5000);
    compact.dispatchEvent(new Event('pointerenter'));
    await nextTick();
    expect([moving(large), moving(compact)]).toEqual([false, false]);
  });
});
