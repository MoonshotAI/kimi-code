// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installChatInnerScrollbars } from '../../../src/renderer/features/chat/chatInnerScrollbars';

function pe(type: string, init: MouseEventInit & { pointerId?: number } = {}): PointerEvent {
  const ev = new MouseEvent(type, init);
  Object.defineProperty(ev, 'pointerId', { value: init.pointerId ?? 1 });
  return ev as PointerEvent;
}

function rectOf(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, right: left + width, bottom: top + height, width, height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

let rafMap: Map<number, FrameRequestCallback>;
let rafSeq: number;
let disposers: Array<() => void>;

function flushRaf(): void {
  const cbs = [...rafMap.values()];
  rafMap.clear();
  for (const cb of cbs) cb(0);
}

interface InnerFixture {
  el: HTMLElement;
  child: HTMLElement;
  state: { sh: number; ch: number };
}

function makeOuterWithInner(innerClass = 'tp-body scroll', sh = 1000, ch = 200): { outer: HTMLElement; inner: InnerFixture } {
  const outer = document.createElement('div');
  outer.className = 'panes chat-scroll';
  outer.getBoundingClientRect = () => rectOf(0, 0, 800, 700);
  const innerEl = document.createElement('div');
  innerEl.className = innerClass;
  innerEl.style.overflowY = 'auto';
  const state = { sh, ch };
  Object.defineProperty(innerEl, 'scrollHeight', { get: () => state.sh, configurable: true });
  Object.defineProperty(innerEl, 'clientHeight', { get: () => state.ch, configurable: true });
  innerEl.getBoundingClientRect = () => rectOf(40, 100, 300, 200);
  const child = document.createElement('div');
  innerEl.appendChild(child);
  outer.appendChild(innerEl);
  document.body.appendChild(outer);
  return { outer, inner: { el: innerEl, child, state } };
}

function findTrack(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('.chat-inner-sb-track');
}

function setup(innerClass = 'tp-body scroll', sh = 1000, ch = 200) {
  const { outer, inner } = makeOuterWithInner(innerClass, sh, ch);
  const dispose = installChatInnerScrollbars(outer);
  disposers.push(() => { dispose(); outer.remove(); });
  flushRaf();
  return { outer, inner, dispose };
}

beforeEach(() => {
  vi.useFakeTimers();
  rafMap = new Map();
  rafSeq = 1;
  disposers = [];
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const id = rafSeq++;
    rafMap.set(id, cb);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    rafMap.delete(id);
  });
});

afterEach(() => {
  for (const d of disposers) d();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('chatInnerScrollbars overlay manager', () => {
  it('hides thumbs for non-overflowing containers and reveals on hover with computed thumb geometry', () => {
    const nonOver = setup('tp-body scroll', 200, 200);
    nonOver.inner.child.dispatchEvent(pe('pointerover', { bubbles: true }));
    flushRaf();
    expect(findTrack()!.classList.contains('is-visible')).toBe(false);
    nonOver.dispose();

    const { inner } = setup('tp-body scroll', 1000, 200);
    const track = findTrack()!;
    expect(track.classList.contains('is-visible')).toBe(false);
    inner.child.dispatchEvent(pe('pointerover', { bubbles: true }));
    flushRaf();
    expect(track.classList.contains('is-visible')).toBe(true);
    expect(track.style.left).toBe(`${40 + 300 - 8}px`);
    expect(track.style.top).toBe('100px');
    expect(track.style.height).toBe('200px');
    const thumb = track.firstElementChild as HTMLElement;
    const thumbH = parseFloat(thumb.style.height);
    expect(thumbH).toBeGreaterThanOrEqual(24);
    expect(thumbH).toBeLessThan(200);
  });

  it('hides on outer pointerleave when not scrolling and reveals during scroll then hides after 900ms idle', () => {
    const { outer, inner } = setup();
    const track = findTrack()!;
    inner.child.dispatchEvent(pe('pointerover', { bubbles: true }));
    flushRaf();
    expect(track.classList.contains('is-visible')).toBe(true);
    outer.dispatchEvent(pe('pointerleave', { bubbles: false }));
    flushRaf();
    expect(track.classList.contains('is-visible')).toBe(false);

    inner.el.scrollTop = 40;
    inner.el.dispatchEvent(new Event('scroll'));
    flushRaf();
    expect(track.classList.contains('is-visible')).toBe(true);
    vi.advanceTimersByTime(899);
    flushRaf();
    expect(track.classList.contains('is-visible')).toBe(true);
    vi.advanceTimersByTime(5);
    flushRaf();
    expect(track.classList.contains('is-visible')).toBe(false);
  });

  it('forwards wheel on the overlay track to the inner scroller and prevents page scroll', () => {
    const { inner } = setup();
    inner.el.scrollTop = 10;
    const track = findTrack()!;
    track.dispatchEvent(pe('pointerenter', { bubbles: false }));
    flushRaf();
    expect(track.classList.contains('is-visible')).toBe(true);
    const wheel = new WheelEvent('wheel', { deltaY: 50, bubbles: true, cancelable: true });
    track.dispatchEvent(wheel);
    expect(inner.el.scrollTop).toBe(60);
    expect(wheel.defaultPrevented).toBe(true);
  });

  it('supports dragging the thumb to move inner scrollTop and stops pointerdown bubbling', () => {
    const { outer, inner } = setup('tp-body scroll', 1000, 200);
    const track = findTrack()!;
    track.getBoundingClientRect = () => rectOf(332, 100, 8, 200);
    const outerPointerDown = vi.fn();
    outer.addEventListener('pointerdown', outerPointerDown);
    track.setPointerCapture = vi.fn();

    const thumb = track.firstElementChild as HTMLElement;
    thumb.dispatchEvent(pe('pointerdown', { pointerId: 7, button: 0, clientY: 120, bubbles: true, cancelable: true }));
    expect(outerPointerDown).not.toHaveBeenCalled();
    expect(track.classList.contains('is-dragging')).toBe(true);

    const before = inner.el.scrollTop;
    track.dispatchEvent(pe('pointermove', { pointerId: 7, clientY: 170, bubbles: true }));
    expect(inner.el.scrollTop).toBeGreaterThan(before);

    track.dispatchEvent(pe('pointerup', { pointerId: 7, clientY: 170, bubbles: true }));
    expect(track.classList.contains('is-dragging')).toBe(false);
  });

  it('does not attach overlay tracks to containers already owned by markdown custom scrollbars', () => {
    const { inner } = setup('tp-body scroll md-code-scroll-host');
    inner.child.dispatchEvent(pe('pointerover', { bubbles: true }));
    flushRaf();
    expect(document.querySelector('.chat-inner-sb-track')).toBeNull();
  });

  it('routes hover to nearest scrollable inner scroller, skipping non-scrollable overflow-visible children like .hl-code', () => {
    const { inner } = setup('tp-body scroll', 1000, 200);
    const hl = document.createElement('div');
    hl.className = 'hl-code';
    hl.style.overflowY = 'visible';
    Object.defineProperty(hl, 'scrollHeight', { get: () => 1000, configurable: true });
    Object.defineProperty(hl, 'clientHeight', { get: () => 200, configurable: true });
    hl.getBoundingClientRect = () => rectOf(50, 100, 280, 200);
    const innerText = document.createElement('span');
    hl.appendChild(innerText);
    inner.el.appendChild(hl);

    innerText.dispatchEvent(pe('pointerover', { bubbles: true }));
    flushRaf();
    const tracks = [...document.querySelectorAll<HTMLElement>('.chat-inner-sb-track')];
    const visibleTracks = tracks.filter(t => t.classList.contains('is-visible'));
    expect(visibleTracks).toHaveLength(1);
    expect(visibleTracks[0].style.left).toBe(`${40 + 300 - 8}px`);
  });

  it('removes all overlay DOM and listeners on dispose', () => {
    const { outer, inner, dispose } = setup();
    inner.child.dispatchEvent(pe('pointerover', { bubbles: true }));
    flushRaf();
    expect(document.querySelector('.chat-inner-sb-layer')).not.toBeNull();
    dispose();
    expect(document.querySelector('.chat-inner-sb-layer')).toBeNull();
    inner.el.dispatchEvent(new Event('scroll'));
    inner.child.dispatchEvent(pe('pointerover', { bubbles: true }));
    flushRaf();
    expect(document.querySelector('.chat-inner-sb-layer')).toBeNull();
    outer.remove();
  });

  it('anchors overlay track to the card right edge in the padding gutter and never mutates inner margin', () => {
    const outer = document.createElement('div');
    outer.className = 'panes chat-scroll';
    outer.getBoundingClientRect = () => rectOf(0, 0, 800, 700);
    const panel = document.createElement('div');
    panel.className = 'tp';
    panel.getBoundingClientRect = () => rectOf(32, 92, 316, 216);
    const actions = document.createElement('div');
    actions.className = 'tp-hover-actions';
    actions.getBoundingClientRect = () => rectOf(306, 94, 22, 22);
    const innerEl = document.createElement('div');
    innerEl.className = 'tp-body scroll';
    innerEl.style.overflowY = 'auto';
    innerEl.style.marginRight = '7px';
    Object.defineProperty(innerEl, 'scrollHeight', { get: () => 1000, configurable: true });
    Object.defineProperty(innerEl, 'clientHeight', { get: () => 200, configurable: true });
    innerEl.getBoundingClientRect = () => rectOf(44, 100, 292, 200);
    panel.append(actions, innerEl);
    outer.appendChild(panel);
    document.body.appendChild(outer);
    const dispose = installChatInnerScrollbars(outer);
    disposers.push(() => { dispose(); outer.remove(); });
    flushRaf();

    const track = findTrack()!;
    expect(innerEl.style.marginRight).toBe('7px');
    expect(track.style.left).toBe('340px');
    expect(track.style.top).toBe('100px');
    expect(track.style.height).toBe('200px');
    innerEl.dispatchEvent(pe('pointerover', { bubbles: true }));
    flushRaf();
    expect(track.classList.contains('is-visible')).toBe(true);
    expect(innerEl.style.marginRight).toBe('7px');
  });

  it('anchors bash inner tracks to the outer bash-boxes right edge rather than the inset scroller right', () => {
    const outer = document.createElement('div');
    outer.className = 'panes chat-scroll';
    outer.getBoundingClientRect = () => rectOf(0, 0, 800, 700);
    const boxes = document.createElement('div');
    boxes.className = 'bash-boxes';
    boxes.getBoundingClientRect = () => rectOf(20, 100, 380, 300);
    const innerEl = document.createElement('div');
    innerEl.className = 'bash-cmd';
    innerEl.style.overflowY = 'auto';
    Object.defineProperty(innerEl, 'scrollHeight', { get: () => 600, configurable: true });
    Object.defineProperty(innerEl, 'clientHeight', { get: () => 100, configurable: true });
    innerEl.getBoundingClientRect = () => rectOf(33, 109, 355, 100);
    const child = document.createElement('div');
    innerEl.appendChild(child);
    boxes.appendChild(innerEl);
    outer.appendChild(boxes);
    document.body.appendChild(outer);
    const dispose = installChatInnerScrollbars(outer);
    disposers.push(() => { dispose(); outer.remove(); });
    flushRaf();

    child.dispatchEvent(pe('pointerover', { bubbles: true }));
    flushRaf();
    const track = findTrack()!;
    expect(track.classList.contains('is-visible')).toBe(true);
    expect(track.style.left).toBe(`${400 - 8}px`);
    expect(track.style.top).toBe('109px');
    expect(track.style.height).toBe('100px');
  });

  it('keeps thumb and button host hover state across yielded strip and scrollbar track, and clears on leave and dispose', () => {
    const outer = document.createElement('div');
    outer.className = 'panes chat-scroll';
    outer.getBoundingClientRect = () => rectOf(0, 0, 800, 700);
    const panel = document.createElement('div');
    panel.className = 'tp';
    panel.getBoundingClientRect = () => rectOf(100, 100, 500, 200);
    const body = document.createElement('div');
    body.className = 'tp-body';
    body.getBoundingClientRect = () => rectOf(112, 108, 476, 184);
    const innerEl = document.createElement('div');
    innerEl.className = 'bash-cmd';
    innerEl.style.overflowY = 'auto';
    Object.defineProperty(innerEl, 'scrollHeight', { get: () => 600, configurable: true });
    Object.defineProperty(innerEl, 'clientHeight', { get: () => 100, configurable: true });
    innerEl.getBoundingClientRect = () => rectOf(130, 108, 400, 100);
    const text = document.createElement('span');
    innerEl.appendChild(text);
    body.appendChild(innerEl);
    panel.appendChild(body);
    outer.appendChild(panel);
    document.body.appendChild(outer);
    const dispose = installChatInnerScrollbars(outer);
    disposers.push(() => { dispose(); outer.remove(); });
    flushRaf();

    const track = findTrack()!;
    text.dispatchEvent(pe('pointermove', { bubbles: true, clientX: 200, clientY: 150 }));
    flushRaf();
    expect(track.classList.contains('is-visible')).toBe(true);
    expect(panel.classList.contains('is-inner-sb-hover')).toBe(true);

    panel.dispatchEvent(pe('pointermove', { bubbles: true, clientX: 565, clientY: 120 }));
    flushRaf();
    expect(track.classList.contains('is-visible')).toBe(true);
    expect(panel.classList.contains('is-inner-sb-hover')).toBe(true);

    outer.dispatchEvent(pe('pointerleave', { bubbles: false }));
    track.dispatchEvent(pe('pointerenter', { bubbles: false }));
    flushRaf();
    expect(track.classList.contains('is-visible')).toBe(true);
    expect(panel.classList.contains('is-inner-sb-hover')).toBe(true);

    track.dispatchEvent(pe('pointerleave', { bubbles: false }));
    flushRaf();
    expect(track.classList.contains('is-visible')).toBe(false);
    expect(panel.classList.contains('is-inner-sb-hover')).toBe(false);

    text.dispatchEvent(pe('pointermove', { bubbles: true, clientX: 200, clientY: 150 }));
    flushRaf();
    expect(panel.classList.contains('is-inner-sb-hover')).toBe(true);
    dispose();
    expect(panel.classList.contains('is-inner-sb-hover')).toBe(false);
  });

  it('never bubbles card hover up to an outer group scroller in the yielded strip or on non-scrolling cards', () => {
    const outer = document.createElement('div');
    outer.className = 'panes chat-scroll';
    outer.getBoundingClientRect = () => rectOf(0, 0, 800, 900);
    const groupBody = document.createElement('div');
    groupBody.className = 'ar-body-inner scroll-fade-region';
    groupBody.style.overflowY = 'auto';
    Object.defineProperty(groupBody, 'scrollHeight', { get: () => 2000, configurable: true });
    Object.defineProperty(groupBody, 'clientHeight', { get: () => 400, configurable: true });
    groupBody.getBoundingClientRect = () => rectOf(40, 50, 500, 400);

    const makeCard = (top: number, sh: number, ch: number) => {
      const panel = document.createElement('div');
      panel.className = 'tp';
      panel.getBoundingClientRect = () => rectOf(60, top, 460, ch + 20);
      const bodyWrap = document.createElement('div');
      bodyWrap.className = 'tp-body';
      bodyWrap.getBoundingClientRect = () => rectOf(72, top + 10, 436, ch);
      const innerEl = document.createElement('div');
      innerEl.className = 'bash-cmd';
      innerEl.style.overflowY = 'auto';
      Object.defineProperty(innerEl, 'scrollHeight', { get: () => sh, configurable: true });
      Object.defineProperty(innerEl, 'clientHeight', { get: () => ch, configurable: true });
      innerEl.getBoundingClientRect = () => rectOf(72, top + 10, 380, ch);
      const txt = document.createElement('span');
      innerEl.appendChild(txt);
      bodyWrap.appendChild(innerEl);
      panel.appendChild(bodyWrap);
      groupBody.appendChild(panel);
      return { panel, bodyWrap, innerEl };
    };

    const cardA = makeCard(400, 500, 120);
    const cardB = makeCard(560, 100, 100);
    outer.appendChild(groupBody);
    document.body.appendChild(outer);
    const dispose = installChatInnerScrollbars(outer);
    disposers.push(() => { dispose(); outer.remove(); });
    flushRaf();

    cardA.bodyWrap.dispatchEvent(pe('pointermove', { bubbles: true, clientX: 500, clientY: 440 }));
    flushRaf();
    const visibleTracks = [...document.querySelectorAll<HTMLElement>('.chat-inner-sb-track.is-visible')];
    expect(visibleTracks).toHaveLength(1);
    expect(visibleTracks[0].style.top).toBe(`${400 + 10}px`);
    expect(cardA.panel.classList.contains('is-inner-sb-hover')).toBe(true);

    cardB.bodyWrap.dispatchEvent(pe('pointermove', { bubbles: true, clientX: 500, clientY: 590 }));
    flushRaf();
    expect(document.querySelectorAll('.chat-inner-sb-track.is-visible')).toHaveLength(0);
    expect(cardA.panel.classList.contains('is-inner-sb-hover')).toBe(false);
    expect(cardB.panel.classList.contains('is-inner-sb-hover')).toBe(false);
  });

  it('keeps the track visible across the card outer padding gap and supports hover then drag onto it', () => {
    const outer = document.createElement('div');
    outer.className = 'panes chat-scroll';
    outer.getBoundingClientRect = () => rectOf(0, 0, 800, 700);
    const boxes = document.createElement('div');
    boxes.className = 'bash-boxes';
    boxes.getBoundingClientRect = () => rectOf(20, 100, 380, 300);
    const panel = document.createElement('div');
    panel.className = 'tp bash-sec';
    panel.getBoundingClientRect = () => rectOf(33, 108, 355, 130);
    const bodyWrap = document.createElement('div');
    bodyWrap.className = 'tp-body';
    bodyWrap.getBoundingClientRect = () => rectOf(33, 108, 355, 130);
    const innerEl = document.createElement('div');
    innerEl.className = 'bash-cmd';
    innerEl.style.overflowY = 'auto';
    Object.defineProperty(innerEl, 'scrollHeight', { get: () => 600, configurable: true });
    Object.defineProperty(innerEl, 'clientHeight', { get: () => 100, configurable: true });
    innerEl.getBoundingClientRect = () => rectOf(33, 108, 307, 100);
    const text = document.createElement('span');
    innerEl.appendChild(text);
    bodyWrap.appendChild(innerEl);
    panel.appendChild(bodyWrap);
    boxes.appendChild(panel);
    outer.appendChild(boxes);
    document.body.appendChild(outer);
    const dispose = installChatInnerScrollbars(outer);
    disposers.push(() => { dispose(); outer.remove(); });
    flushRaf();

    text.dispatchEvent(pe('pointerover', { bubbles: true, clientX: 100, clientY: 120 }));
    flushRaf();
    const track = findTrack()!;
    expect(track.classList.contains('is-visible')).toBe(true);
    expect(track.style.left).toBe('392px');

    boxes.dispatchEvent(pe('pointerover', { bubbles: true, clientX: 390, clientY: 120 }));
    flushRaf();
    expect(track.classList.contains('is-visible')).toBe(true);
    expect(panel.classList.contains('is-inner-sb-hover')).toBe(true);

    track.dispatchEvent(pe('pointerover', { bubbles: true, clientX: 394, clientY: 120 }));
    flushRaf();
    expect(track.classList.contains('is-visible')).toBe(true);

    track.setPointerCapture = vi.fn();
    track.dispatchEvent(pe('pointerdown', { pointerId: 3, button: 0, clientY: 120, bubbles: true, cancelable: true }));
    track.dispatchEvent(pe('pointermove', { pointerId: 3, clientX: 360, clientY: 170, bubbles: true }));
    flushRaf();
    expect(innerEl.scrollTop).toBeGreaterThan(0);
    expect(track.classList.contains('is-visible')).toBe(true);
    track.dispatchEvent(pe('pointerup', { pointerId: 3, clientY: 170, bubbles: true }));
    flushRaf();
    expect(track.classList.contains('is-visible')).toBe(true);
  });
});
