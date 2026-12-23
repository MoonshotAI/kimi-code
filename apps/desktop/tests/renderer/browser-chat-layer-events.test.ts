// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';

import type { BrowserChatLayerEvent, BrowserChatLayerViewModel } from '../../src/shared/browser-chat-layer';
import BrowserChatLayer from '../../src/renderer/components/browser-chat-layer/BrowserChatLayer.vue';

const bridge = vi.hoisted(() => {
  const state = {
    sent: [] as unknown[],
    pushView: (_view: unknown): void => undefined,
  };
  Object.assign(window, {
    kimiChatLayer: {
      ready: () => undefined,
      send: (event: unknown) => state.sent.push(structuredClone(event)),
      onView: (cb: (view: unknown) => void) => {
        state.pushView = cb;
        return () => undefined;
      },
      onCommand: () => () => undefined,
    },
  });
  return state;
});

vi.mock('../../src/renderer/client/client', () => ({
  turnFileContentFetcher: () => async () => null,
  useKimiWebClient: () => ({
    activeSessionId: ref(''),
    status: ref('idle'),
    planMode: ref(false),
    working: ref(false),
    queued: ref([]),
    pendingQuestionActions: ref([]),
    pendingApprovalActions: ref([]),
    loadMoreMessagesError: ref(null),
    swarmMembersByToolCallId: ref(new Map()),
    models: ref([]),
    resolveImageUrl: (url: string) => url,
    load: () => new Promise(() => undefined),
  }),
}));

vi.mock('../../src/renderer/core/lib', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  initServerAuth: () => undefined,
}));

vi.mock('../../src/renderer/components/chat/ConversationPane.vue', () => ({
  default: defineComponent({
    setup(_props, { slots, expose }) {
      expose({ isComposerEmpty: () => true, hasInsertableComposer: () => true, composerPopupOpen: () => false, scrollSnapshot: () => ({ mode: 'follow' }) });
      return () => h('section', slots.floating?.());
    },
  }),
}));

const VIEW: BrowserChatLayerViewModel = {
  mode: 'card',
  state: 'open',
  title: 'Chat',
  sessionId: '',
  session: null,
  running: false,
  handles: [{ x: 'right' }, { y: 'bottom' }, { x: 'right', y: 'bottom' }],
  origin: { x: 286, y: 114 },
  viewport: { width: 865, height: 560 },
  size: { width: 420, height: 560 },
  content: { width: 420, align: 'center' },
  frame: { left: 0, top: 0, width: 420, height: 560 },
  parked: false,
};

let app: App | undefined;

afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

async function mountLayer(): Promise<BrowserChatLayerEvent[]> {
  bridge.sent.length = 0;
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  const el = document.createElement('div');
  document.body.append(el);
  app = createApp(BrowserChatLayer);
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, () => ({ render: () => h('svg') }));
  app.mount(el);
  bridge.pushView(structuredClone(VIEW));
  await nextTick();
  await nextTick();
  return bridge.sent as BrowserChatLayerEvent[];
}

describe('browser chat layer events', () => {
  it('sends a resize start that survives the structured clone of the IPC hop', async () => {
    const sent = await mountLayer();
    const edge = document.querySelector('.fcc-resize.at-right:not(.at-bottom)');
    expect(edge).not.toBeNull();
    const event = new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 418, clientY: 300 });
    Object.defineProperty(event, 'pointerId', { value: 1 });
    edge!.setPointerCapture = () => undefined;
    edge!.dispatchEvent(event);
    expect(sent.filter((item) => item.type === 'resize-start')).toEqual([
      expect.objectContaining({ type: 'resize-start', handle: { x: 'right' } }),
    ]);
  });

  it('tells main whether the pointer is over the card, so clicks elsewhere reach the page', async () => {
    const sent = await mountLayer();
    const hits = () => sent.filter((item) => item.type === 'pointer-hit');
    const move = (target: Element) => target.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }));
    move(document.querySelector('.bcl-card .fcc-resize')!);
    expect(hits()).toEqual([{ type: 'pointer-hit', hit: true }]);
    move(document.querySelector('.bcl-card .fcc-resize')!);
    expect(hits()).toHaveLength(1);
    move(document.querySelector('.bcl-stage')!);
    expect(hits().at(-1)).toEqual({ type: 'pointer-hit', hit: false });
  });

  it('tells the host about a press on the card, so the host can close its own menus', async () => {
    const sent = await mountLayer();
    const press = (target: Element) => target.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    press(document.querySelector('.bcl-stage')!);
    expect(sent.filter((item) => item.type === 'press')).toHaveLength(0);
    const bar = document.querySelector<HTMLElement>('.bcl-card .fcc-bar')!;
    bar.setPointerCapture = () => undefined;
    press(bar);
    expect(sent.filter((item) => item.type === 'press')).toHaveLength(1);
  });

  it('drops focus from a clicked button when the layer loses focus, so it shows no focus ring when focus comes back', async () => {
    await mountLayer();
    const button = document.querySelector<HTMLButtonElement>('.bcl-card button')!;
    button.focus();
    expect(document.activeElement).toBe(button);
    window.dispatchEvent(new Event('blur'));
    expect(document.activeElement).not.toBe(button);
  });

  it('hides a parked card without unmounting it and says when it has painted again after unparking', async () => {
    const sent = await mountLayer();
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    const card = document.querySelector('.bcl-card');
    bridge.pushView({ ...structuredClone(VIEW), parked: true });
    await nextTick();
    expect(document.querySelector('.bcl-stage')!.classList.contains('parked')).toBe(true);
    expect(document.querySelector('.bcl-card')).toBe(card);
    bridge.pushView(structuredClone(VIEW));
    await nextTick();
    await nextTick();
    expect(document.querySelector('.bcl-stage')!.classList.contains('parked')).toBe(false);
    expect(sent.filter((item) => item.type === 'presented')).toHaveLength(0);
    frames.splice(0).forEach((cb) => cb(0));
    frames.splice(0).forEach((cb) => cb(0));
    expect(sent.filter((item) => item.type === 'presented')).toHaveLength(1);
  });

  it('sends its collapsed height again when the host shows a frame of another height', async () => {
    const sent = await mountLayer();
    const heights = () => sent.filter((item) => item.type === 'content-height');
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('bcl-card') ? 150 : 0;
    });
    const collapsed = (height: number) => ({ ...structuredClone(VIEW), state: 'collapsed' as const, frame: { ...VIEW.frame, height } });
    bridge.pushView(collapsed(38));
    await nextTick();
    await nextTick();
    expect(heights()).toEqual([{ type: 'content-height', height: 150 }]);
    bridge.pushView(collapsed(150));
    await nextTick();
    await nextTick();
    expect(heights()).toHaveLength(1);
    bridge.pushView(collapsed(38));
    await nextTick();
    await nextTick();
    expect(heights()).toHaveLength(2);
    vi.restoreAllMocks();
  });

  it('shrinks the card toward its dock corner while minimizing and grows it back on restore', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    const animate = vi.fn((_keyframes: Keyframe[], _options: KeyframeAnimationOptions) => ({ cancel: vi.fn() }));
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
    await mountLayer();
    const card = document.querySelector<HTMLElement>('.bcl-card')!;
    bridge.pushView({ ...structuredClone(VIEW), mode: 'minimizing' });
    await nextTick();
    expect(animate).toHaveBeenCalledTimes(1);
    expect(animate.mock.calls[0]).toEqual([
      [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(0.6)' }],
      expect.objectContaining({ fill: 'forwards' }),
    ]);
    expect(card.style.transformOrigin).toBe('top center');
    bridge.pushView({ ...structuredClone(VIEW), mode: 'button', frame: { left: 0, top: 0, width: 40, height: 40 } });
    await nextTick();
    expect(document.querySelector('.bcl-card')).toBeNull();
    bridge.pushView(structuredClone(VIEW));
    await nextTick();
    await nextTick();
    expect(animate).toHaveBeenCalledTimes(2);
    expect(animate.mock.calls[1]![0]).toEqual([{ opacity: 0, transform: 'scale(0.6)' }, { opacity: 1, transform: 'none' }]);
    Reflect.deleteProperty(HTMLElement.prototype, 'animate');
  });

  it('reports the transcript position for its session after a scroll, but not while parked', async () => {
    const sent = await mountLayer();
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    const scrolls = () => sent.filter((item) => item.type === 'scroll');
    document.querySelector('.bcl-card')!.dispatchEvent(new Event('scroll'));
    frames.splice(0).forEach((cb) => cb(0));
    expect(scrolls()).toEqual([{ type: 'scroll', sessionId: '', snapshot: { mode: 'follow' } }]);
    bridge.pushView({ ...structuredClone(VIEW), parked: true });
    await nextTick();
    document.querySelector('.bcl-card')!.dispatchEvent(new Event('scroll'));
    frames.splice(0).forEach((cb) => cb(0));
    expect(scrolls()).toHaveLength(1);
  });
});
