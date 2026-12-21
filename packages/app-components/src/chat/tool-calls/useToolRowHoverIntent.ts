import { computed, inject, onBeforeUnmount, provide, ref, watch, type InjectionKey, type Ref } from 'vue';

export const TOOL_ROW_INTENT_DELAY_MS = 300;
export const TOOL_ROW_SKIP_WINDOW_MS = 300;

interface HoverIntentGroup {
  activeEl: Ref<HTMLElement | null>;
  skipEl: Ref<HTMLElement | null>;
  lastActiveAt: number;
  pendingEl: HTMLElement | null;
  pendingTimer: ReturnType<typeof setTimeout> | undefined;
  detachCancel: (() => void) | undefined;
}

export const ToolRowHoverIntentKey: InjectionKey<HoverIntentGroup> = Symbol('ToolRowHoverIntent');

function cancelPending(group: HoverIntentGroup): void {
  if (group.pendingTimer !== undefined) {
    clearTimeout(group.pendingTimer);
    group.pendingTimer = undefined;
  }
  group.pendingEl = null;
  group.detachCancel?.();
  group.detachCancel = undefined;
}

function createGroup(): HoverIntentGroup {
  return {
    activeEl: ref(null),
    skipEl: ref(null),
    lastActiveAt: Number.NEGATIVE_INFINITY,
    pendingEl: null,
    pendingTimer: undefined,
    detachCancel: undefined,
  };
}

const fallbackGroup = createGroup();

export function provideToolRowHoverIntentGroup(): void {
  const group = createGroup();
  provide(ToolRowHoverIntentKey, group);
  onBeforeUnmount(() => cancelPending(group));
}

function armCancelListeners(group: HoverIntentGroup): void {
  const cancel = () => cancelPending(group);
  window.addEventListener('scroll', cancel, { capture: true, passive: true });
  window.addEventListener('pointerdown', cancel, { capture: true, passive: true });
  window.addEventListener('keydown', cancel, { capture: true });
  group.detachCancel = () => {
    window.removeEventListener('scroll', cancel, { capture: true });
    window.removeEventListener('pointerdown', cancel, { capture: true });
    window.removeEventListener('keydown', cancel, { capture: true });
  };
}

export function useToolRowHoverIntent(headEl: Ref<HTMLElement | null>, enabled: () => boolean) {
  const group = inject(ToolRowHoverIntentKey, fallbackGroup);

  const release = (el: HTMLElement | null): void => {
    if (!el) return;
    if (group.pendingEl === el) cancelPending(group);
    if (group.activeEl.value === el) {
      group.activeEl.value = null;
      group.skipEl.value = null;
      group.lastActiveAt = Date.now();
    }
  };

  const onPointerEnter = (event: PointerEvent): void => {
    if (!enabled()) return;
    if (event.pointerType === 'touch') return;
    if (window.matchMedia?.('(hover: none)').matches === true) return;
    const el = headEl.value;
    if (!el || group.activeEl.value === el) return;

    cancelPending(group);
    const now = Date.now();
    const elapsed = now - group.lastActiveAt;
    const withinSkipWindow = group.activeEl.value !== null || (elapsed >= 0 && elapsed < TOOL_ROW_SKIP_WINDOW_MS);
    if (withinSkipWindow) {
      group.activeEl.value = el;
      group.skipEl.value = el;
      group.lastActiveAt = now;
      return;
    }

    group.pendingEl = el;
    armCancelListeners(group);
    group.pendingTimer = setTimeout(() => {
      const target = group.pendingEl;
      cancelPending(group);
      if (!target || !target.isConnected || !enabled()) return;
      group.activeEl.value = target;
      group.skipEl.value = null;
      group.lastActiveAt = Date.now();
    }, TOOL_ROW_INTENT_DELAY_MS);
  };

  const onPointerLeave = (): void => {
    release(headEl.value);
  };

  watch(enabled, (on) => {
    if (!on) release(headEl.value);
  });

  onBeforeUnmount(() => release(headEl.value));

  return {
    hoverIntent: computed(() => enabled() && headEl.value !== null && group.activeEl.value === headEl.value),
    hoverSkip: computed(() => enabled() && headEl.value !== null && group.skipEl.value === headEl.value),
    onPointerEnter,
    onPointerLeave,
  };
}
