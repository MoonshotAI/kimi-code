// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import type { ActivityItem } from '../src/chatTurnRendering';
import ActivityRun from '../src/chat/ActivityRun.vue';

vi.mock('@moonshot-ai/app-markdown', async () => {
  const vue = await import('vue');
  return {
    Markdown: vue.defineComponent({
      name: 'Markdown',
      props: { text: String },
      setup: (props) => () => vue.h('div', { class: 'md-stub' }, props.text),
    }),
  };
});

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function groupItems(): ActivityItem[] {
  return [
    {
      kind: 'tool',
      sourceIndex: 0,
      tool: { id: 'r-0', name: 'Read', arg: JSON.stringify({ path: '/repo/a.ts' }), status: 'ok', output: ['1\ta'] },
    },
    {
      kind: 'tool',
      sourceIndex: 1,
      tool: { id: 'r-1', name: 'Read', arg: JSON.stringify({ path: '/repo/b.ts' }), status: 'ok', output: ['1\tb'] },
    },
    {
      kind: 'thinking',
      sourceIndex: 2,
      thinking: '**Checking icons**\nDetails',
    },
  ] as ActivityItem[];
}

async function mountExpandedGroup(): Promise<HTMLElement[]> {
  app = createApp({ render: () => h(ActivityRun, { items: groupItems(), forceOpen: true }) });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.mount(host);
  await nextTick();
  return [...host.querySelectorAll<HTMLElement>('.tool-line, .think')];
}

function pointer(type: 'pointerenter' | 'pointerleave', pointerType: string): Event {
  const event = new MouseEvent(type);
  Object.defineProperty(event, 'pointerType', { value: pointerType });
  return event;
}

function enter(row: HTMLElement, pointerType = 'mouse'): void {
  row.querySelector('.tl-head, .think-head')!.dispatchEvent(pointer('pointerenter', pointerType));
}

function leave(row: HTMLElement, pointerType = 'mouse'): void {
  row.querySelector('.tl-head, .think-head')!.dispatchEvent(pointer('pointerleave', pointerType));
}

describe('tool row hover intent gate', () => {
  it('waits 300ms before swapping the leading icon and ignores brief pass-through', async () => {
    const [first] = await mountExpandedGroup();
    enter(first!);
    await vi.advanceTimersByTimeAsync(200);
    expect(first!.hasAttribute('data-hover-intent')).toBe(false);
    leave(first!);
    await vi.advanceTimersByTimeAsync(400);
    expect(first!.hasAttribute('data-hover-intent')).toBe(false);

    enter(first!);
    await vi.advanceTimersByTimeAsync(299);
    expect(first!.hasAttribute('data-hover-intent')).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(first!.hasAttribute('data-hover-intent')).toBe(true);
    expect(first!.hasAttribute('data-hover-skip')).toBe(false);
  });

  it('cancels a pending intent on scroll, pointerdown, or keydown', async () => {
    const [first] = await mountExpandedGroup();
    for (const eventName of ['scroll', 'pointerdown', 'keydown']) {
      enter(first!);
      await vi.advanceTimersByTimeAsync(150);
      window.dispatchEvent(new Event(eventName));
      await vi.advanceTimersByTimeAsync(300);
      expect(first!.hasAttribute('data-hover-intent')).toBe(false);
      leave(first!);
      await vi.advanceTimersByTimeAsync(400);
    }
  });

  it('skips the delay for adjacent rows in the same group within 300ms, including nested thinking', async () => {
    const [first, second, thinking] = await mountExpandedGroup();
    enter(first!);
    await vi.advanceTimersByTimeAsync(300);
    expect(first!.hasAttribute('data-hover-intent')).toBe(true);

    leave(first!);
    await vi.advanceTimersByTimeAsync(100);
    enter(second!);
    await nextTick();
    expect(first!.hasAttribute('data-hover-intent')).toBe(false);
    expect(second!.hasAttribute('data-hover-intent')).toBe(true);
    expect(second!.hasAttribute('data-hover-skip')).toBe(true);

    leave(second!);
    enter(thinking!);
    await nextTick();
    expect(thinking!.hasAttribute('data-hover-intent')).toBe(true);
    expect(thinking!.hasAttribute('data-hover-skip')).toBe(true);

    leave(thinking!);
    await vi.advanceTimersByTimeAsync(350);
    enter(first!);
    await vi.advanceTimersByTimeAsync(200);
    expect(first!.hasAttribute('data-hover-intent')).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(first!.hasAttribute('data-hover-intent')).toBe(true);
  });

  it('ignores touch pointers and clears intent once a row opens', async () => {
    const [first] = await mountExpandedGroup();
    enter(first!, 'touch');
    await vi.advanceTimersByTimeAsync(400);
    expect(first!.hasAttribute('data-hover-intent')).toBe(false);

    enter(first!);
    await vi.advanceTimersByTimeAsync(300);
    expect(first!.hasAttribute('data-hover-intent')).toBe(true);
    first!.querySelector<HTMLButtonElement>('.tl-car')!.click();
    await nextTick();
    expect(first!.classList.contains('open')).toBe(true);
    expect(first!.hasAttribute('data-hover-intent')).toBe(false);
  });

  it('places the disclosure button in the leading slot without hiding it from keyboard focus', async () => {
    const [first, , thinking] = await mountExpandedGroup();
    expect(first!.querySelector('.tl-slot > .ui-tip > button.tl-car')).not.toBeNull();
    expect(first!.querySelector('.tl-lead .tl-car')).toBeNull();
    expect(thinking!.querySelector('.think-slot > .think-car--lead')).not.toBeNull();
    expect(thinking!.querySelector('.think-title + .think-car')).toBeNull();

    const here = dirname(fileURLToPath(import.meta.url));
    const sfc = readFileSync(resolve(here, '../src/chat/tool-calls/ToolDisclosure.vue'), 'utf8');
    expect(sfc).not.toMatch(/\.tool-line:not\(\.open\)\s+\.tl-car\s*\{\s*display:\s*none/);
    const panelCss = readFileSync(resolve(here, '../src/chat/tool-calls/toolPanel.css'), 'utf8');
    expect(panelCss).toMatch(/\.tl-tail \.tl-actions\s*\{[^}]*position:\s*absolute;[^}]*right:\s*0;/);
    expect(panelCss).toContain('.tool-line:hover .tl-tail:has(> .tl-actions) > :is(.tl-faint, .tl-chip)');
  });
});
