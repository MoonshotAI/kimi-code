<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { anyMenuOpen, isInOpenMenuSurface } from '../../composables/menuStack';
import { ensurePointerTracking, isSyntheticPointerMove } from '../../composables/pointerMovement';
import { subscribeViewportChange } from '../../composables/viewportDismiss';
import Kbd from './Kbd.vue';

type Placement = 'top' | 'bottom' | 'left' | 'right';

const props = withDefaults(
  defineProps<{
    target?: HTMLElement | null;
    delegate?: HTMLElement | null;
    text?: string | null;
    keys?: string[];
    placement?: Placement;
    maxWidth?: number;
    maxLines?: number;
    arrow?: boolean;
  }>(),
  {
    target: null,
    delegate: null,
    keys: () => [],
    placement: 'top',
    maxWidth: 280,
    maxLines: 6,
    arrow: false,
  },
);

const GAP = 6;
const MARGIN = 8;
const SHOW_DELAY = 150;

const bubble = ref<HTMLElement>();
const open = ref(false);
const positioned = ref(false);
const placedSide = ref<Placement>('top');
const bubbleStyle = ref<Record<string, string>>({ maxWidth: `${props.maxWidth}px` });

let showTimer: number | undefined;
let attachedTo: HTMLElement | null = null;
let observer: MutationObserver | undefined;
let hovering = false;

function anchor(): HTMLElement | null {
  if (props.target) return props.target;
  const shell = props.delegate;
  if (!shell) return null;
  return (shell.firstElementChild as HTMLElement | null) ?? shell;
}

function position(anchorEl: HTMLElement): void {
  const bub = bubble.value;
  if (!bub) return;
  const r = anchorEl.getBoundingClientRect();
  const bw = bub.offsetWidth;
  const bh = bub.offsetHeight;
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  let place = props.placement;
  if (place === 'top' && r.top - GAP - bh < MARGIN) place = 'bottom';
  else if (place === 'bottom' && r.bottom + GAP + bh > vh - MARGIN) place = 'top';
  else if (place === 'left' && r.left - GAP - bw < MARGIN) place = 'right';
  else if (place === 'right' && r.right + GAP + bw > vw - MARGIN) place = 'left';

  let top = 0;
  let left = 0;
  if (place === 'top') {
    top = r.top - GAP - bh;
    left = r.left + r.width / 2 - bw / 2;
  } else if (place === 'bottom') {
    top = r.bottom + GAP;
    left = r.left + r.width / 2 - bw / 2;
  } else if (place === 'left') {
    top = r.top + r.height / 2 - bh / 2;
    left = r.left - GAP - bw;
  } else {
    top = r.top + r.height / 2 - bh / 2;
    left = r.right + GAP;
  }

  left = Math.min(Math.max(left, MARGIN), vw - MARGIN - bw);
  top = Math.min(Math.max(top, MARGIN), vh - MARGIN - bh);

  placedSide.value = place;
  bubbleStyle.value = {
    maxWidth: `${props.maxWidth}px`,
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
  };
}

function tooltipSuppressed(): boolean {
  return anyMenuOpen.value && !isInOpenMenuSurface(anchor());
}

function show(): void {
  if (!props.text) return;
  if (tooltipSuppressed()) return;
  const anchorEl = anchor();
  if (!anchorEl) return;
  window.clearTimeout(showTimer);
  showTimer = window.setTimeout(() => {
    if (!anchorEl.isConnected || tooltipSuppressed()) return;
    bubbleStyle.value = { maxWidth: `${props.maxWidth}px` };
    open.value = true;
    positioned.value = false;
    void nextTick(() => {
      position(anchorEl);
      positioned.value = true;
    });
  }, SHOW_DELAY);
}

function hide(): void {
  window.clearTimeout(showTimer);
  hovering = false;
  open.value = false;
  positioned.value = false;
}

function hoverBlocked(event: PointerEvent): boolean {
  if (event.pointerType === 'touch') return true;
  if (event.pointerType === 'mouse') return false;
  return window.matchMedia?.('(any-hover: none)').matches === true;
}

function onDirectPointerMove(event: PointerEvent): void {
  if (hoverBlocked(event)) {
    hide();
    return;
  }
  if (hovering || isSyntheticPointerMove(event)) return;
  hovering = true;
  show();
}

function onPointerDown(event: PointerEvent): void {
  if (hoverBlocked(event)) hide();
}

function onFocus(event: FocusEvent): void {
  if (!(event.target instanceof Element) || !event.target.matches(':focus-visible')) return;
  if (props.delegate && ownerOf(event.target) !== props.delegate) return;
  show();
}

function onDirectLeave(): void {
  hide();
}

function ownerOf(el: EventTarget | null): HTMLElement | null {
  return el instanceof Element ? el.closest<HTMLElement>('.ui-tip') : null;
}

function onDelegatePointerMove(event: PointerEvent): void {
  const shell = props.delegate;
  if (!shell) return;
  if (hoverBlocked(event)) {
    hide();
    return;
  }
  if (ownerOf(event.target) !== shell) {
    hide();
    return;
  }
  if (hovering || isSyntheticPointerMove(event)) return;
  hovering = true;
  show();
}

function onDelegateOut(event: MouseEvent): void {
  const shell = props.delegate;
  if (!shell) return;
  const to = event.relatedTarget;
  if (to instanceof Element && shell.contains(to)) return;
  hide();
}

function onDelegateBlur(): void {
  hide();
}

function detach(): void {
  if (!attachedTo) return;
  attachedTo.removeEventListener('focusin', onFocus);
  attachedTo.removeEventListener('pointerdown', onPointerDown);
  if (props.delegate) {
    attachedTo.removeEventListener('pointermove', onDelegatePointerMove);
    attachedTo.removeEventListener('mouseout', onDelegateOut);
    attachedTo.removeEventListener('focusout', onDelegateBlur);
  } else {
    attachedTo.removeEventListener('pointermove', onDirectPointerMove);
    attachedTo.removeEventListener('mouseleave', onDirectLeave);
    attachedTo.removeEventListener('focusout', onDirectLeave);
  }
  attachedTo = null;
}

function attach(): void {
  detach();
  observer?.disconnect();
  observer = undefined;
  const el = props.target ?? props.delegate;
  if (!el) return;
  attachedTo = el;
  el.addEventListener('focusin', onFocus);
  el.addEventListener('pointerdown', onPointerDown);
  if (props.delegate) {
    el.addEventListener('pointermove', onDelegatePointerMove, { passive: true });
    el.addEventListener('mouseout', onDelegateOut);
    el.addEventListener('focusout', onDelegateBlur);
    observer = new MutationObserver(() => {
      if (open.value) hide();
    });
    observer.observe(el, { childList: true });
  } else {
    el.addEventListener('pointermove', onDirectPointerMove, { passive: true });
    el.addEventListener('mouseleave', onDirectLeave);
    el.addEventListener('focusout', onDirectLeave);
  }
}

watch(() => [props.target, props.delegate], () => {
  hide();
  attach();
});

watch(anyMenuOpen, (menuOpen) => {
  if (menuOpen && !isInOpenMenuSurface(anchor())) hide();
});

watch(() => props.text, (text) => {
  if (!text) hide();
});

let unsubscribeViewport: (() => void) | null = null;

watch(open, (isOpen) => {
  if (isOpen) {
    unsubscribeViewport ??= subscribeViewportChange(hide);
    return;
  }
  unsubscribeViewport?.();
  unsubscribeViewport = null;
});

onMounted(() => {
  ensurePointerTracking();
  attach();
});

onBeforeUnmount(() => {
  window.clearTimeout(showTimer);
  observer?.disconnect();
  detach();
  unsubscribeViewport?.();
  unsubscribeViewport = null;
});
</script>

<template>
  <Teleport v-if="open" to="body">
    <div
      ref="bubble"
      class="ui-tip__bubble"
      :class="{
        positioned,
        'ui-tip__bubble--keys': keys.length > 0,
        'ui-tip__bubble--arrow': arrow,
        [`ui-tip__bubble--${placedSide}`]: arrow,
      }"
      :style="[bubbleStyle, { '--tip-lines': maxLines }]"
      role="tooltip"
    >
      <span v-if="arrow" class="ui-tip__arrow" aria-hidden="true" />
      <div class="ui-tip__content">
        <template v-if="keys.length > 0">
          <span class="ui-tip__label">{{ text }}</span>
          <Kbd class="ui-tip__kbd" :keys="keys" variant="button" />
        </template>
        <template v-else>{{ text }}</template>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.ui-tip__bubble {
  position: fixed;
  z-index: var(--z-tooltip);
  max-width: 280px;
  padding: 4px 8px;
  border-radius: var(--radius-sm);
  background: var(--color-text);
  color: var(--color-bg);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: 1.35;
  white-space: pre-line;
  overflow: visible;
  pointer-events: none;
  opacity: 0;
  transition: opacity var(--duration-fast) var(--ease-out);
}
.ui-tip__bubble.positioned { opacity: 1; }
.ui-tip__content {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: var(--tip-lines);
  overflow: hidden;
  overflow-wrap: anywhere;
}
.ui-tip__bubble--keys .ui-tip__content {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.ui-tip__bubble--keys .ui-tip__label {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: var(--tip-lines);
  overflow: hidden;
}
.ui-tip__bubble--keys .ui-tip__kbd {
  flex: none;
}
.ui-tip__arrow {
  position: absolute;
  width: 8px;
  height: 8px;
  background: var(--color-text);
  transform: rotate(45deg);
  pointer-events: none;
}
.ui-tip__bubble--top .ui-tip__arrow { top: calc(100% - 4px); left: 50%; margin-left: -4px; }
.ui-tip__bubble--bottom .ui-tip__arrow { bottom: calc(100% - 4px); left: 50%; margin-left: -4px; }
.ui-tip__bubble--left .ui-tip__arrow { left: calc(100% - 4px); top: 50%; margin-top: -4px; }
.ui-tip__bubble--right .ui-tip__arrow { right: calc(100% - 4px); top: 50%; margin-top: -4px; }
</style>
