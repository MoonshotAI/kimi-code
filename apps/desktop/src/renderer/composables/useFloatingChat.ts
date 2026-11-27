import { computed, onBeforeUnmount, ref, watch, type CSSProperties, type Ref } from 'vue';
import {
  FLOATING_CHAT_MARGIN,
  clampFloatingChatRect,
  floatingChatCornerRect,
  isBottomCorner,
  isRightCorner,
  nearestFloatingChatCorner,
  parseFloatingChatLayout,
  resizeFloatingChat,
  type FloatingChatLayout,
  type FloatingChatRect,
  type FloatingChatResizeAxis,
  type FloatingChatSize,
  type FloatingChatState,
} from './floatingChatLayout';

export const FLOATING_CHAT_STORAGE_KEY = 'kimi.floatingChat.layout';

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

function elementRect(el: HTMLElement): FloatingChatRect {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

interface DragSession {
  pointerId: number;
  startX: number;
  startY: number;
  startRect: FloatingChatRect;
}

interface ResizeSession {
  pointerId: number;
  startX: number;
  startY: number;
  startSize: FloatingChatSize;
  axis: FloatingChatResizeAxis;
}

export function useFloatingChat(active: Ref<boolean>, areaEl: Ref<HTMLElement | null>) {
  const layout = ref<FloatingChatLayout>(readStoredLayout());
  const area = ref<FloatingChatRect | null>(null);
  const dragRect = ref<FloatingChatRect | null>(null);
  const resizing = ref(false);
  let drag: DragSession | null = null;
  let resize: ResizeSession | null = null;
  let observer: ResizeObserver | null = null;

  function measure(): void {
    area.value = areaEl.value === null ? null : elementRect(areaEl.value);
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
  onBeforeUnmount(stopObserving);

  watch(layout, writeStoredLayout, { deep: true });

  const rect = computed<FloatingChatRect | null>(() => {
    if (area.value === null) return null;
    if (dragRect.value !== null) return dragRect.value;
    return floatingChatCornerRect(layout.value.corner, layout.value.size, area.value);
  });

  const style = computed<CSSProperties>(() => {
    const r = rect.value;
    const a = area.value;
    if (r === null || a === null) return {};
    const { state, corner } = layout.value;
    if (state === 'open' || dragRect.value !== null) {
      return { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` };
    }
    const horizontal = isRightCorner(corner)
      ? { right: `${globalThis.innerWidth - (a.left + a.width) + FLOATING_CHAT_MARGIN}px` }
      : { left: `${a.left + FLOATING_CHAT_MARGIN}px` };
    const vertical = isBottomCorner(corner)
      ? { bottom: `${globalThis.innerHeight - (a.top + a.height) + FLOATING_CHAT_MARGIN}px` }
      : { top: `${a.top + FLOATING_CHAT_MARGIN}px` };
    const width = state === 'collapsed' ? { width: `${r.width}px` } : {};
    return { ...horizontal, ...vertical, ...width, maxHeight: `${a.height - FLOATING_CHAT_MARGIN * 2}px` };
  });

  function setState(state: FloatingChatState): void {
    layout.value = { ...layout.value, state };
  }

  function startDrag(event: PointerEvent, card: HTMLElement): void {
    if (event.button !== 0 || area.value === null) return;
    const handle = event.currentTarget;
    if (!(handle instanceof HTMLElement)) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    drag = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, startRect: elementRect(card) };
  }

  function startResize(event: PointerEvent, axis: FloatingChatResizeAxis): void {
    if (event.button !== 0 || area.value === null || rect.value === null) return;
    const handle = event.currentTarget;
    if (!(handle instanceof HTMLElement)) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    resizing.value = true;
    resize = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startSize: { width: rect.value.width, height: rect.value.height },
      axis,
    };
  }

  function onPointerMove(event: PointerEvent): void {
    const a = area.value;
    if (a === null) return;
    if (drag !== null && event.pointerId === drag.pointerId) {
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (dragRect.value === null && Math.hypot(dx, dy) < 4) return;
      dragRect.value = clampFloatingChatRect(
        { ...drag.startRect, left: drag.startRect.left + dx, top: drag.startRect.top + dy },
        a,
      );
      return;
    }
    if (resize !== null && event.pointerId === resize.pointerId) {
      const size = resizeFloatingChat(
        resize.startSize,
        layout.value.corner,
        resize.axis,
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
      drag = null;
      dragRect.value = null;
      if (moved !== null && area.value !== null) {
        layout.value = { ...layout.value, corner: nearestFloatingChatCorner(moved, area.value) };
      }
    }
    if (resize !== null && event.pointerId === resize.pointerId) {
      resize = null;
      resizing.value = false;
    }
  }

  const dragging = computed(() => dragRect.value !== null);

  return { layout, style, dragging, resizing, setState, startDrag, startResize, onPointerMove, onPointerUp };
}
