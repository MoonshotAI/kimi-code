import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue';
import type {
  BrowserChatLayerCommand,
  BrowserChatLayerEvent,
  BrowserChatLayerPaneAction,
  BrowserChatLayerSessionAction,
  BrowserChatLayerSessionView,
  BrowserChatLayerUpdate,
} from '../../shared/browser-chat-layer';
import type { ScrollSnapshot } from '@moonshot-ai/app-core/lib';
import type { BrowserChatLayerPaneState } from './browserChatLayerPane';
import {
  clampFloatingChatRect,
  floatingChatAnchorLeft,
  floatingChatAnchorRect,
  floatingChatDropAnchor,
  floatingChatResizeHandles,
  resizeFloatingChat,
  FLOATING_CHAT_MARGIN,
  FLOATING_CHAT_MINIMIZE_MS,
  type FloatingChatAnchor,
  type FloatingChatLayout,
  type FloatingChatRect,
  type FloatingChatResizeHandle,
  type FloatingChatSize,
  type FloatingChatState,
} from './floatingChatLayout';
import { dismissMenusByOutsidePress } from './outsidePress';
import { FLOATING_CHAT_BUTTON_SIZE } from './useFloatingChat';

export interface BrowserChatLayerBridge {
  browserChatLayerSet: (update: BrowserChatLayerUpdate) => void;
  browserChatLayerCommand: (command: BrowserChatLayerCommand) => void;
  onBrowserChatLayerEvent: (cb: (event: BrowserChatLayerEvent) => void) => () => void;
}

export function getBrowserChatLayerBridge(): BrowserChatLayerBridge | null {
  const candidate = (window as { kimiDesktop?: Partial<BrowserChatLayerBridge> }).kimiDesktop;
  if (
    typeof candidate?.browserChatLayerSet !== 'function'
    || typeof candidate.browserChatLayerCommand !== 'function'
    || typeof candidate.onBrowserChatLayerEvent !== 'function'
  ) return null;
  return candidate as BrowserChatLayerBridge;
}

const COLLAPSED_FALLBACK_HEIGHT = 38;
const ANIMATION_MS = 220;

export interface BrowserChatLayerTarget {
  layout: FloatingChatLayout;
  area: FloatingChatRect;
  collapsedHeight: number;
}

export function browserChatLayerRect({ layout, area, collapsedHeight }: BrowserChatLayerTarget): FloatingChatRect {
  if (layout.minimized) {
    const size = FLOATING_CHAT_BUTTON_SIZE;
    const top = layout.anchor.vertical === 'bottom'
      ? area.top + area.height - FLOATING_CHAT_MARGIN - size
      : area.top + FLOATING_CHAT_MARGIN;
    return { left: floatingChatAnchorLeft(layout.anchor.horizontal, size, area), top, width: size, height: size };
  }
  const open = floatingChatAnchorRect(layout.anchor, layout.size, area);
  if (layout.state === 'open') return open;
  const height = Math.min(collapsedHeight, area.height - FLOATING_CHAT_MARGIN * 2);
  const top = layout.anchor.vertical === 'bottom'
    ? area.top + area.height - FLOATING_CHAT_MARGIN - height
    : area.top + FLOATING_CHAT_MARGIN;
  return { left: open.left, top, width: open.width, height };
}

export interface BrowserChatLayerUpdateInput {
  active: boolean;
  card: FloatingChatRect | null;
  area: FloatingChatRect | null;
  layoutWidth: number;
  view: Omit<BrowserChatLayerUpdate['view'], 'frame' | 'origin' | 'viewport' | 'size'>;
}

function roundedRect(rect: FloatingChatRect): FloatingChatRect {
  const left = Math.round(rect.left);
  const top = Math.round(rect.top);
  return {
    left,
    top,
    width: Math.max(1, Math.round(rect.left + rect.width) - left),
    height: Math.max(1, Math.round(rect.top + rect.height) - top),
  };
}

export function browserChatLayerUpdate({ active, card, area, layoutWidth, view }: BrowserChatLayerUpdateInput): BrowserChatLayerUpdate {
  if (!active || card === null) {
    return { visible: false, bounds: { x: 0, y: 0, width: 1, height: 1 }, view: { ...view, origin: { x: 0, y: 0 }, viewport: { width: 1, height: 1 }, size: { width: 1, height: 1 }, frame: { left: 0, top: 0, width: 1, height: 1 } } };
  }
  const cardRect = roundedRect(card);
  const host = area === null ? cardRect : roundedRect(area);
  return {
    visible: true,
    bounds: { x: host.left, y: host.top, width: host.width, height: host.height },
    view: {
      ...view,
      origin: { x: host.left, y: host.top },
      viewport: { width: Math.max(host.width, Math.round(layoutWidth)), height: host.height },
      size: { width: host.width, height: host.height },
      frame: { left: cardRect.left - host.left, top: cardRect.top - host.top, width: cardRect.width, height: cardRect.height },
    },
  };
}

export function interpolateRect(from: FloatingChatRect, to: FloatingChatRect, t: number): FloatingChatRect {
  const mix = (a: number, b: number) => a + (b - a) * t;
  return { left: mix(from.left, to.left), top: mix(from.top, to.top), width: mix(from.width, to.width), height: mix(from.height, to.height) };
}

function easeOut(t: number): number {
  return 1 - (1 - t) ** 3;
}

function prefersReducedMotion(): boolean {
  return typeof globalThis.matchMedia === 'function'
    && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export interface DragSession {
  startX: number;
  startY: number;
  startRect: FloatingChatRect;
  offsetX: number;
  offsetY: number;
}

export function browserChatLayerDropAnchor(
  drag: DragSession,
  pointer: { x: number; y: number },
  area: FloatingChatRect,
): FloatingChatAnchor {
  const dx = pointer.x - drag.startX;
  const dy = pointer.y - drag.startY;
  const card = clampFloatingChatRect({ ...drag.startRect, left: drag.startRect.left + dx, top: drag.startRect.top + dy }, area);
  return floatingChatDropAnchor(card, { x: drag.startRect.left + drag.offsetX + dx, y: drag.startRect.top + drag.offsetY + dy }, area);
}

interface ResizeSession {
  startX: number;
  startY: number;
  startSize: FloatingChatSize;
  handle: FloatingChatResizeHandle;
}

interface Animation {
  from: FloatingChatRect;
  to: FloatingChatRect;
  start: number;
  frame: number;
  hold?: Ref<boolean>;
}

export interface BrowserChatLayerOptions {
  shown: Readonly<Ref<boolean>>;
  active: Readonly<Ref<boolean>>;
  parked: Readonly<Ref<boolean>>;
  layout: Ref<FloatingChatLayout>;
  resolveArea: () => HTMLElement | null;
  title: Ref<string>;
  sessionId: Ref<string>;
  session: Ref<BrowserChatLayerSessionView | null>;
  running: Ref<boolean>;
  onPaneAction: (name: BrowserChatLayerPaneAction, args: unknown[]) => void;
  onPaneState: (state: BrowserChatLayerPaneState) => void;
  onSessionAction: (action: BrowserChatLayerSessionAction) => void;
  onSessionRename: (title: string) => void;
  onCovered: (covered: boolean) => void;
  onScroll: (sessionId: string, snapshot: ScrollSnapshot) => void;
  onPresented: () => void;
}

export function useBrowserChatLayer(options: BrowserChatLayerOptions) {
  const { shown, active, parked, layout, resolveArea, title, sessionId, session, running, onPaneAction, onPaneState, onSessionAction, onSessionRename, onCovered, onScroll, onPresented } = options;
  const bridge = getBrowserChatLayerBridge();
  const area = ref<FloatingChatRect | null>(null);
  const layoutWidth = ref(0);
  const collapsedHeight = ref(COLLAPSED_FALLBACK_HEIGHT);
  const dragRect = ref<FloatingChatRect | null>(null);
  const animated = ref<FloatingChatRect | null>(null);
  const minimizing = ref(false);
  let minimizeTimer: ReturnType<typeof setTimeout> | undefined;
  const holdOpen = ref(false);
  let drag: DragSession | null = null;
  let resize: ResizeSession | null = null;
  let pressDismissedMenu = false;
  let animation: Animation | null = null;
  let observer: ResizeObserver | null = null;
  let observed: HTMLElement | null = null;

  function measure(): void {
    const el = resolveArea();
    if (el !== observed) {
      observer?.disconnect();
      observed = el;
      if (el !== null) {
        observer ??= new ResizeObserver(measure);
        observer.observe(el);
      }
    }
    if (el === null) {
      area.value = null;
      return;
    }
    layoutWidth.value = globalThis.innerWidth;
    const r = el.getBoundingClientRect();
    area.value = r.width > 0 && r.height > 0 ? { left: r.left, top: r.top, width: r.width, height: r.height } : null;
  }

  function stopMeasuring(): void {
    observer?.disconnect();
    observer = null;
    observed = null;
    globalThis.removeEventListener?.('resize', measure);
  }

  watch(
    shown,
    (on) => {
      stopMeasuring();
      if (!on) {
        area.value = null;
        return;
      }
      measure();
      globalThis.addEventListener('resize', measure);
    },
    { immediate: true, flush: 'post' },
  );

  const target = computed<FloatingChatRect | null>(() =>
    area.value === null
      ? null
      : browserChatLayerRect({ layout: layout.value, area: area.value, collapsedHeight: collapsedHeight.value }),
  );

  const displayed = computed(() => dragRect.value ?? animated.value ?? target.value);

  function endMinimizing(): void {
    clearTimeout(minimizeTimer);
    minimizeTimer = undefined;
    minimizing.value = false;
  }

  function cancelAnimation(): void {
    endMinimizing();
    if (animation !== null) {
      cancelAnimationFrame(animation.frame);
      if (animation.hold) animation.hold.value = false;
    }
    animation = null;
    animated.value = null;
  }

  function animateTo(from: FloatingChatRect | null, hold?: Ref<boolean>): void {
    cancelAnimation();
    const to = target.value;
    if (from === null || to === null || prefersReducedMotion()) return;
    const step = (now: number) => {
      if (animation === null) return;
      const t = Math.min(1, (now - animation.start) / ANIMATION_MS);
      const end = target.value ?? animation.to;
      animated.value = interpolateRect(animation.from, end, easeOut(t));
      if (t < 1) {
        animation.frame = requestAnimationFrame(step);
        return;
      }
      const held = animation.hold;
      animation = null;
      animated.value = null;
      if (held) held.value = false;
    };
    animated.value = from;
    if (hold) hold.value = true;
    animation = { from, to, start: performance.now(), frame: requestAnimationFrame(step), ...(hold ? { hold } : {}) };
  }

  function mutateAnimated(next: Partial<FloatingChatLayout>, hold?: Ref<boolean>): void {
    const from = displayed.value;
    layout.value = { ...layout.value, ...next };
    animateTo(from, hold);
  }

  function openForPopup(): void {
    if (layout.value.state === 'collapsed' && !layout.value.minimized) setState('open');
  }

  function handle(event: BrowserChatLayerEvent): void {
    const a = area.value;
    switch (event.type) {
      case 'press':
        pressDismissedMenu = dismissMenusByOutsidePress();
        return;
      case 'drag-start': {
        const start = displayed.value;
        if (start === null || pressDismissedMenu) return;
        cancelAnimation();
        drag = { startX: event.x, startY: event.y, startRect: start, offsetX: event.offsetX, offsetY: event.offsetY };
        return;
      }
      case 'resize-start': {
        const start = target.value;
        if (start === null || layout.value.state !== 'open' || layout.value.minimized) return;
        cancelAnimation();
        resize = { startX: event.x, startY: event.y, startSize: { width: start.width, height: start.height }, handle: event.handle };
        return;
      }
      case 'pointer-move': {
        if (a === null) return;
        if (drag !== null) {
          const dx = event.x - drag.startX;
          const dy = event.y - drag.startY;
          if (dragRect.value === null && Math.hypot(dx, dy) < 4) return;
          dragRect.value = clampFloatingChatRect({ ...drag.startRect, left: drag.startRect.left + dx, top: drag.startRect.top + dy }, a);
          return;
        }
        if (resize !== null) {
          const size = resizeFloatingChat(resize.startSize, layout.value.anchor, resize.handle, event.x - resize.startX, event.y - resize.startY, a);
          layout.value = { ...layout.value, size };
        }
        return;
      }
      case 'pointer-end': {
        pressDismissedMenu = false;
        const session = drag;
        drag = null;
        resize = null;
        const moved = dragRect.value;
        if (session !== null && moved === null && !event.cancelled) {
          if (layout.value.minimized) restore();
          else setState(layout.value.state === 'collapsed' ? 'open' : 'collapsed');
          return;
        }
        if (session === null || moved === null || a === null) {
          dragRect.value = null;
          return;
        }
        dragRect.value = null;
        layout.value = { ...layout.value, anchor: browserChatLayerDropAnchor(session, event, a) };
        animateTo(moved);
        return;
      }
      case 'set-state':
        setState(event.state);
        return;
      case 'minimize':
        minimize();
        return;
      case 'restore':
        restore();
        return;
      case 'content-height':
        collapsedHeight.value = Math.max(COLLAPSED_FALLBACK_HEIGHT, Math.ceil(event.height));
        return;
      case 'pane-action':
        if (active.value) onPaneAction(event.name, event.args);
        return;
      case 'pane-state':
        if (event.popupOpen) openForPopup();
        onPaneState({ composerEmpty: event.composerEmpty, insertable: event.insertable, popupOpen: event.popupOpen });
        return;
      case 'session-action':
        if (active.value) onSessionAction(event.action);
        return;
      case 'session-rename':
        if (active.value) onSessionRename(event.title);
        return;
      case 'pointer-hit':
      case 'layout-stale':
        return;
      case 'menu-open':
        if (event.open) openForPopup();
        return;
      case 'covered':
        onCovered(event.covered);
        return;
      case 'scroll':
        onScroll(event.sessionId, event.snapshot);
        return;
      case 'presented':
        onPresented();
        return;
    }
  }

  const stopEvents = bridge?.onBrowserChatLayerEvent(handle) ?? null;

  watch(
    () => browserChatLayerUpdate({
      active: shown.value,
      card: displayed.value,
      area: area.value,
      layoutWidth: layoutWidth.value,
      view: {
        mode: !layout.value.minimized ? 'card' : minimizing.value ? 'minimizing' : 'button',
        state: holdOpen.value ? 'open' : layout.value.state,
        title: title.value.slice(0, 512),
        sessionId: sessionId.value.slice(0, 256),
        session: session.value === null ? null : { ...session.value, title: session.value.title.slice(0, 512) },
        running: running.value,
        handles: floatingChatResizeHandles(layout.value.anchor),
        content: {
          width: Math.round(area.value === null ? layout.value.size.width : floatingChatAnchorRect(layout.value.anchor, layout.value.size, area.value).width),
          align: layout.value.anchor.horizontal,
        },
        parked: parked.value,
      },
    }),
    (update, previous) => {
      if (bridge === null) return;
      if (previous !== undefined && !update.visible && !previous.visible) return;
      bridge.browserChatLayerSet(update);
    },
    { immediate: true, deep: true },
  );

  onBeforeUnmount(() => {
    stopEvents?.();
    stopMeasuring();
    cancelAnimation();
    bridge?.browserChatLayerSet({
      visible: false,
      bounds: { x: 0, y: 0, width: 1, height: 1 },
      view: {
        mode: 'card',
        state: layout.value.state,
        title: '',
        sessionId: '',
        session: null,
        running: false,
        handles: [],
        content: { width: 1, align: 'left' },
        origin: { x: 0, y: 0 },
        viewport: { width: 1, height: 1 },
        size: { width: 1, height: 1 },
        frame: { left: 0, top: 0, width: 1, height: 1 },
        parked: false,
      },
    });
  });

  function sendCommand(command: BrowserChatLayerCommand): void {
    if (active.value) bridge?.browserChatLayerCommand(command);
  }

  function minimize(): void {
    if (layout.value.minimized) return;
    const from = displayed.value;
    cancelAnimation();
    layout.value = { ...layout.value, minimized: true };
    if (from === null || prefersReducedMotion()) return;
    animated.value = from;
    minimizing.value = true;
    minimizeTimer = setTimeout(() => {
      endMinimizing();
      animated.value = null;
    }, FLOATING_CHAT_MINIMIZE_MS);
  }

  function restore(): void {
    cancelAnimation();
    layout.value = { ...layout.value, minimized: false };
  }

  function setState(state: FloatingChatState): void {
    if (state !== layout.value.state) mutateAnimated({ state }, state === 'collapsed' ? holdOpen : undefined);
  }

  return { card: displayed, remeasure: measure, sendCommand, setState, minimize, restore, available: bridge !== null };
}
