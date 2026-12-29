import { computed, inject, onBeforeUnmount, onMounted, provide, ref, watch, type InjectionKey, type Ref } from 'vue';

export const TOOL_ROW_INTENT_DELAY_MS = 300;
export const TOOL_ROW_SKIP_WINDOW_MS = 300;

interface ToolRowHoverIntentGroup {
  activeEl: Ref<HTMLElement | null>;
  skipEl: Ref<HTMLElement | null>;
  lastActiveAt: number;
  pendingEl: HTMLElement | null;
  pendingTimer: ReturnType<typeof setTimeout> | undefined;
  detachCancel: (() => void) | undefined;
}

const ToolRowHoverIntentGroupKey: InjectionKey<ToolRowHoverIntentGroup> = Symbol('ToolRowHoverIntentGroup');

function createGroupState(): ToolRowHoverIntentGroup {
  return {
    activeEl: ref(null),
    skipEl: ref(null),
    lastActiveAt: Number.NEGATIVE_INFINITY,
    pendingEl: null,
    pendingTimer: undefined,
    detachCancel: undefined,
  };
}

const defaultGroup = createGroupState();

function clearPending(group: ToolRowHoverIntentGroup): void {
  if (group.pendingTimer !== undefined) {
    clearTimeout(group.pendingTimer);
    group.pendingTimer = undefined;
  }
  group.pendingEl = null;
  group.detachCancel?.();
  group.detachCancel = undefined;
}

export function provideToolRowHoverIntentGroup(): void {
  const group = createGroupState();
  provide(ToolRowHoverIntentGroupKey, group);
  onBeforeUnmount(() => clearPending(group));
}

function attachCancelListeners(group: ToolRowHoverIntentGroup): void {
  const cancel = () => clearPending(group);
  window.addEventListener('scroll', cancel, { capture: true, passive: true });
  window.addEventListener('pointerdown', cancel, { capture: true, passive: true });
  window.addEventListener('keydown', cancel, { capture: true });
  group.detachCancel = () => {
    window.removeEventListener('scroll', cancel, { capture: true });
    window.removeEventListener('pointerdown', cancel, { capture: true });
    window.removeEventListener('keydown', cancel, { capture: true });
  };
}

export function useToolRowHoverIntent(targetEl: Ref<HTMLElement | null>, enabled: () => boolean) {
  const group = inject(ToolRowHoverIntentGroupKey, defaultGroup);

  function release(el: HTMLElement | null): void {
    if (!el) return;
    if (group.pendingEl === el) clearPending(group);
    if (group.activeEl.value === el) {
      group.activeEl.value = null;
      group.skipEl.value = null;
      group.lastActiveAt = Date.now();
    }
  }

  function onPointerEnter(event: PointerEvent): void {
    if (!enabled() || event.pointerType === 'touch') return;
    if (typeof window !== 'undefined' && window.matchMedia?.('(hover: none)')?.matches) return;
    const el = targetEl.value;
    if (!el || group.activeEl.value === el) return;
    clearPending(group);
    const now = Date.now();
    const sinceLast = now - group.lastActiveAt;
    if (group.activeEl.value !== null || (sinceLast >= 0 && sinceLast < TOOL_ROW_SKIP_WINDOW_MS)) {
      group.activeEl.value = el;
      group.skipEl.value = el;
      group.lastActiveAt = now;
      return;
    }
    group.pendingEl = el;
    attachCancelListeners(group);
    group.pendingTimer = setTimeout(() => {
      const pending = group.pendingEl;
      clearPending(group);
      if (!pending || !pending.isConnected || !enabled()) return;
      group.activeEl.value = pending;
      group.skipEl.value = null;
      group.lastActiveAt = Date.now();
    }, TOOL_ROW_INTENT_DELAY_MS);
  }

  function onPointerLeave(): void {
    release(targetEl.value);
  }

  watch(enabled, (on) => {
    if (!on) release(targetEl.value);
  });

  onBeforeUnmount(() => {
    release(targetEl.value);
    clearPending(group);
  });

  return {
    hoverIntent: computed(() => enabled() && targetEl.value !== null && group.activeEl.value === targetEl.value),
    hoverSkip: computed(() => enabled() && targetEl.value !== null && group.skipEl.value === targetEl.value),
    onPointerEnter,
    onPointerLeave,
  };
}

const windowInactive = ref(false);
let inactiveSubscribers = 0;
let sharedObserver: IntersectionObserver | null = null;
const observerCallbacks = new Map<Element, (isIntersecting: boolean) => void>();

function onVisibilityChange(): void {
  windowInactive.value = document.hidden || !document.hasFocus();
}
function onWindowBlur(): void {
  windowInactive.value = true;
}
function onWindowFocus(): void {
  windowInactive.value = document.hidden;
}

export function useToolMotionPaused(targetEl: Ref<HTMLElement | null>, isRunning: () => boolean): Ref<boolean> {
  const offscreen = ref(false);

  function subscribeObserver(el: HTMLElement, cb: (isIntersecting: boolean) => void): () => void {
    if (typeof IntersectionObserver === 'undefined') return () => {};
    if (!sharedObserver) {
      sharedObserver = new IntersectionObserver((entries) => {
        for (const entry of entries) observerCallbacks.get(entry.target)?.(entry.isIntersecting);
      });
    }
    const observer = sharedObserver;
    observerCallbacks.set(el, cb);
    observer.observe(el);
    return () => {
      observerCallbacks.delete(el);
      observer.unobserve(el);
    };
  }

  let detachObserver: (() => void) | undefined;
  watch(
    [targetEl, isRunning],
    ([el, running]) => {
      detachObserver?.();
      detachObserver = undefined;
      if (!el || !running) {
        offscreen.value = false;
        return;
      }
      detachObserver = subscribeObserver(el, (isIntersecting) => {
        offscreen.value = !isIntersecting;
      });
    },
    { flush: 'post', immediate: true },
  );

  onMounted(() => {
    if (inactiveSubscribers++ === 0 && typeof window !== 'undefined') {
      windowInactive.value = document.hidden;
      document.addEventListener('visibilitychange', onVisibilityChange);
      window.addEventListener('blur', onWindowBlur);
      window.addEventListener('focus', onWindowFocus);
    }
  });

  onBeforeUnmount(() => {
    detachObserver?.();
    inactiveSubscribers = Math.max(0, inactiveSubscribers - 1);
    if (inactiveSubscribers === 0 && typeof window !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('focus', onWindowFocus);
    }
  });

  return computed(() => isRunning() && (windowInactive.value || offscreen.value));
}
