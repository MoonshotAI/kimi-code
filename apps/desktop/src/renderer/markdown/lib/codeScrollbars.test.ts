// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCodeScrollbars, resolveCodeBlockViewport } from './codeScrollbars';

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  readonly observed = new Set<Element>();
  constructor(private readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this);
  }
  observe(el: Element): void { this.observed.add(el); }
  unobserve(el: Element): void { this.observed.delete(el); }
  disconnect(): void { this.observed.clear(); }
  fire(entries: { target: Element; width: number }[]): void {
    this.callback(entries.map(({ target, width }) => ({ target, contentRect: { width } }) as ResizeObserverEntry), this as unknown as ResizeObserver);
  }
}

let frames: FrameRequestCallback[] = [];
let root: HTMLElement;
let host: HTMLElement;
let wrapper: HTMLElement;
let scrollbars: ReturnType<typeof createCodeScrollbars>;
const size = { scrollWidth: 400, clientWidth: 500 };

function runFrames(): void {
  while (frames.length) {
    const pending = frames;
    frames = [];
    for (const callback of pending) callback(performance.now());
  }
}

function observer(): FakeResizeObserver {
  return FakeResizeObserver.instances.find(instance => instance.observed.has(host))!;
}

beforeEach(() => {
  FakeResizeObserver.instances = [];
  frames = [];
  size.scrollWidth = 400;
  size.clientWidth = 500;
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  root = document.createElement('div');
  host = document.createElement('div');
  wrapper = document.createElement('div');
  wrapper.className = 'table-node-wrapper';
  wrapper.append(document.createElement('table'));
  Object.defineProperty(wrapper, 'scrollWidth', { get: () => size.scrollWidth });
  Object.defineProperty(wrapper, 'clientWidth', { get: () => size.clientWidth });
  host.append(wrapper);
  root.append(host);
  document.body.append(root);
  scrollbars = createCodeScrollbars(root);
  scrollbars.sync();
  runFrames();
  observer().fire([{ target: host, width: 500 }, { target: wrapper, width: 500 }]);
  runFrames();
});

afterEach(() => {
  scrollbars.destroy();
  root.remove();
});

describe('table scroll edge fades', () => {
  function fades() {
    return {
      start: wrapper.style.getPropertyValue('--md-table-visible-start'),
      end: wrapper.style.getPropertyValue('--md-table-visible-end'),
      fadeStart: wrapper.style.getPropertyValue('--md-table-fade-start'),
      fadeEnd: wrapper.style.getPropertyValue('--md-table-fade-end'),
    };
  }
  const FADE = 'var(--markdown-table-fade-size)';

  beforeEach(() => {
    size.scrollWidth = 900;
    size.clientWidth = 500;
    observer().fire([{ target: host, width: 500 }, { target: wrapper, width: 500 }]);
    runFrames();
  });

  it('fades only the right edge at the start of the scroll range', () => {
    expect(fades()).toEqual({ start: '0px', end: '500px', fadeStart: '0px', fadeEnd: FADE });
  });

  it('fades both edges in the middle of the scroll range', () => {
    wrapper.scrollLeft = 200;
    wrapper.dispatchEvent(new Event('scroll'));
    runFrames();
    expect(fades()).toEqual({ start: '200px', end: '700px', fadeStart: FADE, fadeEnd: FADE });
  });

  it('fades only the left edge at the end of the scroll range', () => {
    wrapper.scrollLeft = 400;
    wrapper.dispatchEvent(new Event('scroll'));
    runFrames();
    expect(fades()).toEqual({ start: '400px', end: '900px', fadeStart: FADE, fadeEnd: '0px' });
  });

  it('fades neither edge when the table fits', () => {
    size.scrollWidth = 400;
    wrapper.scrollLeft = 0;
    observer().fire([{ target: host, width: 500 }, { target: wrapper, width: 500 }]);
    runFrames();
    expect(fades()).toEqual({ start: '0px', end: '500px', fadeStart: '0px', fadeEnd: '0px' });
  });
});

describe('extra scroll viewports', () => {
  function mountViewport(options?: Parameters<typeof createCodeScrollbars>[1]) {
    const extraRoot = document.createElement('div');
    const box = document.createElement('div');
    const viewport = document.createElement('div');
    viewport.className = 'tool-scroll';
    box.append(viewport);
    extraRoot.append(box);
    document.body.append(extraRoot);
    const extra = createCodeScrollbars(extraRoot, options);
    extra.sync();
    runFrames();
    return { extraRoot, box, viewport, extra };
  }

  it('attaches the code block overlay scrollbars to viewports matching the option', () => {
    const { extraRoot, box, viewport, extra } = mountViewport({ viewports: '.tool-scroll' });
    expect(box.classList.contains('md-code-scroll-host')).toBe(true);
    expect(viewport.classList.contains('md-code-scroll-viewport')).toBe(true);
    expect(box.querySelector(':scope > .md-code-scrollbar--horizontal')).not.toBeNull();
    expect(box.querySelector(':scope > .md-code-scrollbar--vertical')).not.toBeNull();
    extra.destroy();
    expect(box.classList.contains('md-code-scroll-host')).toBe(false);
    expect(viewport.classList.contains('md-code-scroll-viewport')).toBe(false);
    expect(box.querySelector('.md-code-scrollbar')).toBeNull();
    extraRoot.remove();
  });

  it('ignores such viewports without the option', () => {
    const { extraRoot, box, viewport, extra } = mountViewport();
    expect(box.classList.contains('md-code-scroll-host')).toBe(false);
    expect(viewport.classList.contains('md-code-scroll-viewport')).toBe(false);
    expect(box.querySelector('.md-code-scrollbar')).toBeNull();
    extra.destroy();
    extraRoot.remove();
  });
});

describe('horizontal track wheel', () => {
  function mountScroller() {
    const extraRoot = document.createElement('div');
    const box = document.createElement('div');
    const viewport = document.createElement('div');
    viewport.className = 'tool-scroll';
    box.append(viewport);
    extraRoot.append(box);
    document.body.append(extraRoot);
    const extra = createCodeScrollbars(extraRoot, { viewports: '.tool-scroll' });
    extra.sync();
    runFrames();
    const track = box.querySelector<HTMLElement>(':scope > .md-code-scrollbar--horizontal')!;
    return { extraRoot, viewport, extra, track };
  }

  it('leaves a plain vertical wheel to the page instead of scrolling sideways', () => {
    const { extraRoot, viewport, extra, track } = mountScroller();
    const writes: number[] = [];
    Object.defineProperty(viewport, 'scrollLeft', { get: () => writes.at(-1) ?? 0, set: (value: number) => writes.push(value) });
    const event = new WheelEvent('wheel', { deltaY: 40, cancelable: true });
    track.dispatchEvent(event);
    expect(writes.every((value) => value === 0)).toBe(true);
    expect(viewport.scrollLeft).toBe(0);
    expect(event.defaultPrevented).toBe(false);
    extra.destroy();
    extraRoot.remove();
  });

  it('still scrolls sideways for a horizontal or shift wheel', () => {
    const { extraRoot, viewport, extra, track } = mountScroller();
    const writes: number[] = [];
    Object.defineProperty(viewport, 'scrollLeft', { get: () => writes.at(-1) ?? 0, set: (value: number) => writes.push(value) });
    track.dispatchEvent(new WheelEvent('wheel', { deltaX: 30, cancelable: true }));
    track.dispatchEvent(new WheelEvent('wheel', { deltaY: 20, shiftKey: true, cancelable: true }));
    expect(writes).toEqual([30, 50]);
    extra.destroy();
    extraRoot.remove();
  });
});

describe('code block overlay chrome', () => {
  function mountCodeBlock() {
    const block = document.createElement('div');
    block.className = 'code-block-container';
    const diffs = document.createElement('diffs-container');
    const shadow = diffs.attachShadow({ mode: 'open' });
    const pre = document.createElement('pre');
    pre.setAttribute('data-overflow', 'scroll');
    const code = document.createElement('code');
    code.setAttribute('data-code', '');
    pre.append(code);
    shadow.append(pre);
    block.append(diffs);
    root.append(block);

    const rect = { x: 0, y: 0, top: 0, left: 0, right: 400, bottom: 200, width: 400, height: 200, toJSON: () => ({}) } as DOMRect;
    block.getBoundingClientRect = () => rect;
    code.getBoundingClientRect = () => rect;
    Object.defineProperties(code, {
      clientWidth: { value: 400 },
      clientHeight: { value: 200 },
      scrollWidth: { value: 900 },
      scrollHeight: { value: 700 },
    });
    return { block, code };
  }

  it('attaches overlay scrollbars to code blocks without edge mask elements or edge custom properties', () => {
    const { block, code } = mountCodeBlock();
    scrollbars.sync();
    runFrames();

    const horizontal = block.querySelector<HTMLElement>(':scope > .md-code-scrollbar--horizontal')!;
    const vertical = block.querySelector<HTMLElement>(':scope > .md-code-scrollbar--vertical')!;
    expect(horizontal.hidden).toBe(false);
    expect(vertical.hidden).toBe(false);
    expect(block.querySelector('.md-code-edges')).toBeNull();

    code.scrollTop = 100;
    code.scrollLeft = 150;
    code.dispatchEvent(new Event('scroll'));
    runFrames();

    expect(horizontal.querySelector<HTMLElement>('.md-code-scrollbar-thumb')!.style.transform).not.toBe('');
    expect(vertical.querySelector<HTMLElement>('.md-code-scrollbar-thumb')!.style.transform).not.toBe('');
    for (const el of root.querySelectorAll<HTMLElement>('*')) {
      for (const side of ['top', 'bottom', 'left', 'right']) {
        expect(el.style.getPropertyValue(`--markdown-edge-${side}`)).toBe('');
      }
    }

    block.remove();
    scrollbars.sync();
    expect(block.querySelector('.md-code-scrollbar')).toBeNull();
    expect(block.querySelector('.md-code-edges')).toBeNull();
  });

  it('scrolls the visible fallback pre while the enhanced host is hidden and carries the offset across handoff', async () => {
    const { block, code } = mountCodeBlock();
    const editor = document.createElement('div');
    editor.className = 'code-editor-container';
    editor.setAttribute('data-markstream-host-hidden', 'true');
    const diffs = block.querySelector('diffs-container')!;
    editor.append(diffs);
    const fallback = document.createElement('pre');
    fallback.className = 'code-pre-fallback';
    block.append(editor, fallback);
    fallback.getBoundingClientRect = code.getBoundingClientRect;
    Object.defineProperties(fallback, {
      clientWidth: { value: 400 },
      clientHeight: { value: 200 },
      scrollWidth: { value: 900 },
      scrollHeight: { value: 700 },
    });
    scrollbars.sync();
    runFrames();

    const horizontal = block.querySelector<HTMLElement>(':scope > .md-code-scrollbar--horizontal')!;
    const thumb = horizontal.querySelector<HTMLElement>('.md-code-scrollbar-thumb')!;
    expect(fallback.classList.contains('md-code-scroll-viewport')).toBe(true);
    expect(code.classList.contains('md-code-scroll-viewport')).toBe(false);

    horizontal.dispatchEvent(new WheelEvent('wheel', { deltaX: 120, cancelable: true }));
    expect(fallback.scrollLeft).toBe(120);
    expect(code.scrollLeft).toBe(0);
    fallback.scrollLeft = 240;
    fallback.dispatchEvent(new Event('scroll'));
    runFrames();
    const fallbackOffset = thumb.style.transform;
    expect(fallbackOffset).not.toBe('translateX(0px)');

    editor.removeAttribute('data-markstream-host-hidden');
    fallback.remove();
    await Promise.resolve();
    runFrames();

    expect(code.classList.contains('md-code-scroll-viewport')).toBe(true);
    expect(code.scrollLeft).toBe(240);
    expect(thumb.style.transform).toBe(fallbackOffset);
  });

  it('carries cached scrollLeft and scrollTop when fallback resets to 0 on detach or hide', async () => {
    const { block, code } = mountCodeBlock();
    const editor = document.createElement('div');
    editor.className = 'code-editor-container';
    editor.setAttribute('data-markstream-host-hidden', 'true');
    const diffs = block.querySelector('diffs-container')!;
    editor.append(diffs);
    const fallback = document.createElement('pre');
    fallback.className = 'code-pre-fallback';
    let fallbackLeft = 0;
    let fallbackTop = 0;
    let fallbackHidden = false;
    Object.defineProperties(fallback, {
      clientWidth: { value: 400 },
      clientHeight: { value: 200 },
      scrollWidth: { value: 900 },
      scrollHeight: { value: 700 },
      scrollLeft: {
        get: () => (fallback.isConnected && !fallbackHidden ? fallbackLeft : 0),
        set: (value: number) => {
          fallbackLeft = value;
        },
      },
      scrollTop: {
        get: () => (fallback.isConnected && !fallbackHidden ? fallbackTop : 0),
        set: (value: number) => {
          fallbackTop = value;
        },
      },
    });
    fallback.getBoundingClientRect = code.getBoundingClientRect;
    block.append(editor, fallback);
    scrollbars.sync();
    runFrames();

    fallback.scrollLeft = 240;
    fallback.scrollTop = 90;
    fallback.dispatchEvent(new Event('scroll'));
    runFrames();

    fallbackHidden = true;
    editor.removeAttribute('data-markstream-host-hidden');
    fallback.remove();
    await Promise.resolve();
    runFrames();

    expect(code.classList.contains('md-code-scroll-viewport')).toBe(true);
    expect(code.scrollLeft).toBe(240);
    expect(code.scrollTop).toBe(90);
  });

  it('keeps code block overlay styles and tokens free of edge mask compositing', () => {
    const styles = readFileSync(resolve(__dirname, '../codeScrollbars.css'), 'utf8');
    const tokens = readFileSync(resolve(__dirname, '../../ui/markdown-tokens.css'), 'utf8');
    expect(styles).not.toContain('.md-code-edges');
    expect(styles).not.toContain('mask-image');
    expect(styles).not.toContain('mask-composite');
    expect(tokens).not.toContain('--markdown-edge-');
    expect(tokens).not.toContain('--markdown-code-edge-');
    expect(tokens).not.toContain('--markdown-z-edges');
  });

  it('resolves the code block viewport without triggering getComputedStyle', () => {
    const { block, code } = mountCodeBlock();
    const editor = document.createElement('div');
    editor.className = 'code-editor-container';
    editor.append(block.querySelector('diffs-container')!);
    const fallback = document.createElement('pre');
    fallback.className = 'code-pre-fallback';
    block.append(editor, fallback);

    const spy = vi.spyOn(window, 'getComputedStyle');
    expect(resolveCodeBlockViewport(block)).toBe(code);
    editor.setAttribute('data-markstream-host-hidden', 'true');
    expect(resolveCodeBlockViewport(block)).toBe(fallback);
    editor.removeAttribute('data-markstream-host-hidden');
    editor.style.visibility = 'hidden';
    expect(resolveCodeBlockViewport(block)).toBe(fallback);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('batches DOM reads before DOM writes across multiple scroll containers in one animation frame', () => {
    const first = mountCodeBlock();
    const second = mountCodeBlock();
    const ops: string[] = [];

    for (const [label, { block, code }] of [['a', first], ['b', second]] as const) {
      const origRect = code.getBoundingClientRect.bind(code);
      code.getBoundingClientRect = () => {
        ops.push(`read:${label}`);
        return origRect();
      };
      const origBlockRect = block.getBoundingClientRect.bind(block);
      block.getBoundingClientRect = () => {
        ops.push(`read:${label}`);
        return origBlockRect();
      };
    }

    scrollbars.sync();
    for (const [label, { block }] of [['a', first], ['b', second]] as const) {
      for (const track of block.querySelectorAll<HTMLElement>(':scope > .md-code-scrollbar')) {
        const styleProto = track.style;
        const origLeft = Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, 'left');
        if (origLeft?.set) {
          Object.defineProperty(styleProto, 'left', {
            configurable: true,
            get: () => origLeft.get?.call(styleProto),
            set: (val: string) => {
              ops.push(`write:${label}`);
              origLeft.set!.call(styleProto, val);
            },
          });
        }
      }
    }

    runFrames();
    const lastRead = Math.max(ops.lastIndexOf('read:a'), ops.lastIndexOf('read:b'));
    const firstWrite = ops.findIndex((op) => op.startsWith('write:'));
    expect(lastRead).toBeGreaterThanOrEqual(0);
    expect(firstWrite).toBeGreaterThan(lastRead);
  });
});
