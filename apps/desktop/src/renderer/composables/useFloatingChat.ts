import { computed, nextTick, onBeforeUnmount, ref, watch, type CSSProperties, type Ref } from 'vue';
import {
  FLOATING_CHAT_MARGIN,
  FLOATING_CHAT_MINIMIZE_MS,
  FLOATING_CHAT_MINIMIZED_SCALE,
  clampFloatingChatRect,
  floatingChatAnchorLeft,
  floatingChatAnchorRect,
  floatingChatDropAnchor,
  floatingChatResizeHandles,
  parseFloatingChatLayout,
  resizeFloatingChat,
  type FloatingChatAnchor,
  type FloatingChatLayout,
  type FloatingChatRect,
  type FloatingChatResizeHandle,
  type FloatingChatSize,
  type FloatingChatState,
} from './floatingChatLayout';

export const FLOATING_CHAT_STORAGE_KEY = 'kimi.floatingChat.layout';
export const FLOATING_CHAT_BUTTON_SIZE = 40;

const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
const SNAP_MS = 260;
const RESIZE_MS = 220;

function readStoredLayout(): FloatingChatLayout {
  try {
    const raw = globalThis.localStorage.getItem(FLOATING_CHAT_STORAGE_KEY);
    return parseFloatingChatLayout(raw === null ? null : JSON.parse(raw));
  } catch {
    return parseFloatingChatLayout(null);
  }
}

function writeStoredLayout(layout: FloatingChatLayout): void {
  try {
    globalThis.localStorage.setItem(FLOATING_CHAT_STORAGE_KEY, JSON.stringify(layout));
  } catch {
    return;
  }
}

function prefersReducedMotion(): boolean {
  return typeof globalThis.matchMedia === 'function'
    && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function elementRect(el: HTMLElement): FloatingChatRect {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

function floatingChatAreaRect(el: HTMLElement): FloatingChatRect {
  const box = el.getBoundingClientRect();
  let top = box.top;
  for (const header of el.querySelectorAll<HTMLElement>(':scope > * > .ui-panel-header')) {
    const r = header.getBoundingClientRect();
    if (r.height > 0 && Math.abs(r.top - top) < 1) top = r.bottom;
  }
  return { left: box.left, top, width: box.width, height: Math.max(0, box.top + box.height - top) };
}

function anchorOrigin(anchor: FloatingChatAnchor): string {
  return `${anchor.vertical} ${anchor.horizontal}`;
}

interface DragSession {
  pointerId: number;
  startX: number;
  startY: number;
  startRect: FloatingChatRect;
  el: HTMLElement;
  target: 'card' | 'button';
}

interface ResizeSession {
  pointerId: number;
  startX: number;
  startY: number;
  startSize: FloatingChatSize;
  handle: FloatingChatResizeHandle;
}

export function useFloatingChat(
  active: Ref<boolean>,
  areaEl: Ref<HTMLElement | null>,
  cardEl: Ref<HTMLElement | null>,
) {
  const layout = ref<FloatingChatLayout>(readStoredLayout());
  const area = ref<FloatingChatRect | null>(null);
  const dragRect = ref<FloatingChatRect | null>(null);
  const dragTarget = ref<'card' | 'button' | null>(null);
  let swallowButtonClick = false;
  const resizing = ref(false);
  const holdOpen = ref(false);
  let drag: DragSession | null = null;
  let resize: ResizeSession | null = null;
  let observer: ResizeObserver | null = null;
  let running: Animation | null = null;

  function measure(): void {
    area.value = areaEl.value === null ? null : floatingChatAreaRect(areaEl.value);
  }

  function stopObserving(): void {
    observer?.disconnect();
    observer = null;
    globalThis.removeEventListener?.('resize', measure);
  }

  watch(
    [active, areaEl],
    ([on, el]) => {
      stopObserving();
      if (!on || el === null) return;
      measure();
      observer = new ResizeObserver(measure);
      observer.observe(el);
      globalThis.addEventListener('resize', measure);
    },
    { immediate: true, flush: 'post' },
  );
  onBeforeUnmount(() => {
    stopObserving();
    running?.cancel();
  });

  watch(layout, writeStoredLayout, { deep: true });

  const paneState = computed<FloatingChatState>(() => (holdOpen.value ? 'open' : layout.value.state));

  const openRect = computed<FloatingChatRect | null>(() =>
    area.value === null ? null : floatingChatAnchorRect(layout.value.anchor, layout.value.size, area.value),
  );

  function anchoredStyle(width: number, height: number | null): CSSProperties {
    const a = area.value;
    if (a === null) return {};
    const { anchor } = layout.value;
    const vertical = anchor.vertical === 'bottom'
      ? { bottom: `${globalThis.innerHeight - (a.top + a.height) + FLOATING_CHAT_MARGIN}px` }
      : { top: `${a.top + FLOATING_CHAT_MARGIN}px` };
    return {
      left: `${floatingChatAnchorLeft(anchor.horizontal, width, a)}px`,
      ...vertical,
      width: `${width}px`,
      ...(height === null ? {} : { height: `${height}px` }),
      maxHeight: `${a.height - FLOATING_CHAT_MARGIN * 2}px`,
    };
  }

  const style = computed<CSSProperties>(() => {
    const r = openRect.value;
    if (r === null) return {};
    const d = dragTarget.value === 'card' ? dragRect.value : null;
    if (d !== null) {
      const height = paneState.value === 'open' ? { height: `${d.height}px` } : {};
      return { left: `${d.left}px`, top: `${d.top}px`, width: `${d.width}px`, ...height };
    }
    return anchoredStyle(r.width, paneState.value === 'open' ? r.height : null);
  });

  const buttonStyle = computed<CSSProperties>(() => {
    const d = dragTarget.value === 'button' ? dragRect.value : null;
    if (d !== null) return { left: `${d.left}px`, top: `${d.top}px`, width: `${d.width}px`, height: `${d.height}px` };
    return anchoredStyle(FLOATING_CHAT_BUTTON_SIZE, FLOATING_CHAT_BUTTON_SIZE);
  });

  const resizeHandles = computed(() => floatingChatResizeHandles(layout.value.anchor));

  function play(
    el: HTMLElement,
    keyframes: Keyframe[],
    duration: number,
    origin?: string,
    fill: FillMode = 'none',
  ): Animation | null {
    running?.cancel();
    if (prefersReducedMotion() || typeof el.animate !== 'function') return null;
    if (origin !== undefined) el.style.transformOrigin = origin;
    const animation = el.animate(keyframes, { duration, easing: EASE, fill });
    running = animation;
    const done = () => {
      if (running === animation) running = null;
      el.style.removeProperty('transform-origin');
    };
    animation.addEventListener('finish', done);
    animation.addEventListener('cancel', done);
    return animation;
  }

  async function animateBetween(mutate: () => void, kind: 'move' | 'resize', el: HTMLElement | null = cardEl.value, hold?: Ref<boolean>): Promise<void> {
    const from = el?.getBoundingClientRect();
    mutate();
    await nextTick();
    if (el === null || from === undefined) return;
    const to = el.getBoundingClientRect();
    if (kind === 'move') {
      const dx = from.left - to.left;
      const dy = from.top - to.top;
      if (Math.hypot(dx, dy) < 1) return;
      play(el, [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], SNAP_MS);
      return;
    }
    if (Math.abs(from.height - to.height) < 1) return;
    const previousOverflow = el.style.overflow;
    el.style.overflow = 'hidden';
    const animation = play(el, [{ height: `${from.height}px` }, { height: `${to.height}px` }], RESIZE_MS);
    const restore = () => {
      el.style.overflow = previousOverflow;
      if (hold) hold.value = false;
    };
    if (animation === null) restore();
    else {
      if (hold) hold.value = true;
      animation.addEventListener('finish', restore);
      animation.addEventListener('cancel', restore);
    }
  }

  function setState(state: FloatingChatState): void {
    if (state === layout.value.state) return;
    void animateBetween(() => { layout.value = { ...layout.value, state }; }, 'resize', cardEl.value, state === 'collapsed' ? holdOpen : undefined);
  }

  function minimize(): void {
    const el = cardEl.value;
    const animation = el === null
      ? null
      : play(
          el,
          [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: `scale(${FLOATING_CHAT_MINIMIZED_SCALE})` }],
          FLOATING_CHAT_MINIMIZE_MS,
          anchorOrigin(layout.value.anchor),
          'forwards',
        );
    const commit = async () => {
      layout.value = { ...layout.value, minimized: true };
      await nextTick();
      animation?.cancel();
    };
    if (animation === null) void commit();
    else animation.addEventListener('finish', () => void commit());
  }

  async function restore(): Promise<void> {
    layout.value = { ...layout.value, minimized: false };
    await nextTick();
    const el = cardEl.value;
    if (el === null) return;
    play(
      el,
      [{ opacity: 0, transform: `scale(${FLOATING_CHAT_MINIMIZED_SCALE})` }, { opacity: 1, transform: 'none' }],
      FLOATING_CHAT_MINIMIZE_MS,
      anchorOrigin(layout.value.anchor),
    );
  }

  function beginDrag(event: PointerEvent, el: HTMLElement | null, target: DragSession['target']): void {
    if (event.button !== 0 || area.value === null || el === null) return;
    const handle = event.currentTarget;
    if (!(handle instanceof HTMLElement)) return;
    event.preventDefault();
    running?.finish();
    handle.setPointerCapture(event.pointerId);
    drag = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, startRect: elementRect(el), el, target };
  }

  function startDrag(event: PointerEvent): void {
    beginDrag(event, cardEl.value, 'card');
  }

  function startButtonDrag(event: PointerEvent): void {
    const button = event.currentTarget;
    swallowButtonClick = false;
    beginDrag(event, button instanceof HTMLElement ? button : null, 'button');
  }

  function onButtonClick(): void {
    if (swallowButtonClick) {
      swallowButtonClick = false;
      return;
    }
    void restore();
  }

  function startResize(event: PointerEvent, handleSpec: FloatingChatResizeHandle): void {
    if (event.button !== 0 || area.value === null || openRect.value === null) return;
    const handle = event.currentTarget;
    if (!(handle instanceof HTMLElement)) return;
    event.preventDefault();
    running?.finish();
    handle.setPointerCapture(event.pointerId);
    resizing.value = true;
    resize = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startSize: { width: openRect.value.width, height: openRect.value.height },
      handle: handleSpec,
    };
  }

  function onPointerMove(event: PointerEvent): void {
    const a = area.value;
    if (a === null) return;
    if (drag !== null && event.pointerId === drag.pointerId) {
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (dragRect.value === null && Math.hypot(dx, dy) < 4) return;
      dragTarget.value = drag.target;
      dragRect.value = clampFloatingChatRect(
        { ...drag.startRect, left: drag.startRect.left + dx, top: drag.startRect.top + dy },
        a,
      );
      return;
    }
    if (resize !== null && event.pointerId === resize.pointerId) {
      const size = resizeFloatingChat(
        resize.startSize,
        layout.value.anchor,
        resize.handle,
        event.clientX - resize.startX,
        event.clientY - resize.startY,
        a,
      );
      layout.value = { ...layout.value, size };
    }
  }

  function onPointerUp(event: PointerEvent): void {
    if (drag !== null && event.pointerId === drag.pointerId) {
      const moved = dragRect.value;
      const { el, target } = drag;
      drag = null;
      const a = area.value;
      if (moved === null || a === null) {
        dragRect.value = null;
        dragTarget.value = null;
        if (target === 'card' && event.type === 'pointerup') setState(layout.value.state === 'collapsed' ? 'open' : 'collapsed');
        return;
      }
      swallowButtonClick = target === 'button' && event.type === 'pointerup';
      void animateBetween(() => {
        dragRect.value = null;
        dragTarget.value = null;
        layout.value = { ...layout.value, anchor: floatingChatDropAnchor(moved, { x: event.clientX, y: event.clientY }, a) };
      }, 'move', el);
    }
    if (resize !== null && event.pointerId === resize.pointerId) {
      resize = null;
      resizing.value = false;
    }
  }

  const dragging = computed(() => dragRect.value !== null && dragTarget.value === 'card');
  const buttonDragging = computed(() => dragRect.value !== null && dragTarget.value === 'button');

  return {
    layout,
    paneState,
    style,
    buttonStyle,
    resizeHandles,
    dragging,
    buttonDragging,
    resizing,
    setState,
    minimize,
    restore,
    startDrag,
    startButtonDrag,
    onButtonClick,
    startResize,
    onPointerMove,
    onPointerUp,
  };
}
