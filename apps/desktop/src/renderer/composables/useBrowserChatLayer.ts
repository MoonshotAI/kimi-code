import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue';
import type { BrowserChatLayerCommand, BrowserChatLayerEvent, BrowserChatLayerPaneAction, BrowserChatLayerUpdate } from '../../shared/browser-chat-layer';
import type { BrowserChatLayerPaneState } from './browserChatLayerPane';
import {
  clampFloatingChatRect,
  floatingChatAnchorLeft,
  floatingChatAnchorRect,
  floatingChatResizeHandles,
  nearestFloatingChatAnchor,
  resizeFloatingChat,
  FLOATING_CHAT_MARGIN,
  type FloatingChatLayout,
  type FloatingChatRect,
  type FloatingChatResizeHandle,
  type FloatingChatSize,
} from './floatingChatLayout';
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

interface DragSession {
  startX: number;
  startY: number;
  startRect: FloatingChatRect;
  offsetX: number;
  offsetY: number;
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
  onDone?: () => void;
}

export interface BrowserChatLayerOptions {
  active: Ref<boolean>;
  layout: Ref<FloatingChatLayout>;
  resolveArea: () => HTMLElement | null;
  title: Ref<string>;
  sessionId: Ref<string>;
  running: Ref<boolean>;
  onPaneAction: (name: BrowserChatLayerPaneAction, args: unknown[]) => void;
  onPaneState: (state: BrowserChatLayerPaneState) => void;
}

export function useBrowserChatLayer(options: BrowserChatLayerOptions) {
  const { active, layout, resolveArea, title, sessionId, running, onPaneAction, onPaneState } = options;
  const bridge = getBrowserChatLayerBridge();
  const area = ref<FloatingChatRect | null>(null);
  const collapsedHeight = ref(COLLAPSED_FALLBACK_HEIGHT);
  const dragRect = ref<FloatingChatRect | null>(null);
  const animated = ref<FloatingChatRect | null>(null);
  const holdCard = ref(false);
  let drag: DragSession | null = null;
  let resize: ResizeSession | null = null;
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
    active,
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

  function cancelAnimation(): void {
    if (animation !== null) cancelAnimationFrame(animation.frame);
    animation = null;
    animated.value = null;
  }

  function animateTo(from: FloatingChatRect | null, onDone?: () => void): void {
    cancelAnimation();
    const to = target.value;
    if (from === null || to === null || prefersReducedMotion()) {
      onDone?.();
      return;
    }
    const step = (now: number) => {
      if (animation === null) return;
      const t = Math.min(1, (now - animation.start) / ANIMATION_MS);
      const end = target.value ?? animation.to;
      animated.value = interpolateRect(animation.from, end, easeOut(t));
      if (t < 1) {
        animation.frame = requestAnimationFrame(step);
        return;
      }
      const done = animation.onDone;
      animation = null;
      animated.value = null;
      done?.();
    };
    animated.value = from;
    animation = { from, to, start: performance.now(), frame: requestAnimationFrame(step), ...(onDone ? { onDone } : {}) };
  }

  function mutateAnimated(next: Partial<FloatingChatLayout>, onDone?: () => void): void {
    const from = displayed.value;
    layout.value = { ...layout.value, ...next };
    animateTo(from, onDone);
  }

  function handle(event: BrowserChatLayerEvent): void {
    const a = area.value;
    switch (event.type) {
      case 'drag-start': {
        const start = displayed.value;
        if (start === null) return;
        cancelAnimation();
        drag = { startX: event.screenX, startY: event.screenY, startRect: start, offsetX: event.offsetX, offsetY: event.offsetY };
        return;
      }
      case 'resize-start': {
        const start = target.value;
        if (start === null || layout.value.state !== 'open' || layout.value.minimized) return;
        cancelAnimation();
        resize = { startX: event.screenX, startY: event.screenY, startSize: { width: start.width, height: start.height }, handle: event.handle };
        return;
      }
      case 'pointer-move': {
        if (a === null) return;
        if (drag !== null) {
          const dx = event.screenX - drag.startX;
          const dy = event.screenY - drag.startY;
          if (dragRect.value === null && Math.hypot(dx, dy) < 4) return;
          dragRect.value = clampFloatingChatRect({ ...drag.startRect, left: drag.startRect.left + dx, top: drag.startRect.top + dy }, a);
          return;
        }
        if (resize !== null) {
          const size = resizeFloatingChat(resize.startSize, layout.value.anchor, resize.handle, event.screenX - resize.startX, event.screenY - resize.startY, a);
          layout.value = { ...layout.value, size };
        }
        return;
      }
      case 'pointer-end': {
        const session = drag;
        drag = null;
        resize = null;
        const moved = dragRect.value;
        if (session === null || moved === null || a === null) {
          dragRect.value = null;
          return;
        }
        dragRect.value = null;
        layout.value = {
          ...layout.value,
          anchor: nearestFloatingChatAnchor({ x: moved.left + session.offsetX, y: moved.top + session.offsetY }, a),
        };
        animateTo(moved);
        return;
      }
      case 'set-state':
        if (event.state !== layout.value.state) mutateAnimated({ state: event.state });
        return;
      case 'minimize':
        holdCard.value = true;
        mutateAnimated({ minimized: true }, () => { holdCard.value = false; });
        return;
      case 'restore':
        holdCard.value = false;
        mutateAnimated({ minimized: false });
        return;
      case 'content-height':
        collapsedHeight.value = Math.max(COLLAPSED_FALLBACK_HEIGHT, Math.ceil(event.height));
        return;
      case 'pane-action':
        if (active.value) onPaneAction(event.name, event.args);
        return;
      case 'pane-state':
        onPaneState({ composerEmpty: event.composerEmpty, insertable: event.insertable, popupOpen: event.popupOpen });
        return;
    }
  }

  const stopEvents = bridge?.onBrowserChatLayerEvent(handle) ?? null;

  watch(
    () => {
      const rect = displayed.value;
      const visible = active.value && rect !== null;
      const minimized = layout.value.minimized && !holdCard.value;
      return {
        visible,
        bounds: rect === null
          ? { x: 0, y: 0, width: 1, height: 1 }
          : { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)) },
        view: {
          mode: minimized ? 'button' : 'card',
          state: layout.value.state,
          title: title.value.slice(0, 512),
          sessionId: sessionId.value.slice(0, 256),
          running: running.value,
          handles: floatingChatResizeHandles(layout.value.anchor),
        },
      } satisfies BrowserChatLayerUpdate;
    },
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
      view: { mode: 'card', state: layout.value.state, title: '', sessionId: '', running: false, handles: [] },
    });
  });

  function sendCommand(command: BrowserChatLayerCommand): void {
    if (active.value) bridge?.browserChatLayerCommand(command);
  }

  return { remeasure: measure, sendCommand, available: bridge !== null };
}
