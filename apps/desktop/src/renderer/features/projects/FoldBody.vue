<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';

// Folds its content by animating the grid row from 0fr, so the content is
// clipped rather than squashed and whatever sits below glides along. Only a
// change that follows a user toggle (`toggledAt`) animates: mounting, a
// project switch or a reduced-motion setting switches at once. The content is
// unmounted once the fold has ended and is inert while folding, and it is only
// clipped while it moves, so popovers, focus rings and drop marks stay whole.
// With `keep` the content stays mounted while folded, hidden but there for the
// chat's search to find.
const props = defineProps<{ open: boolean; toggledAt?: number; keep?: boolean }>();
const emit = defineEmits<{ settled: [open: boolean] }>();
defineSlots<{ default?: () => unknown }>();

const USER_TOGGLE_MS = 600;
const FALLBACK_MS = 400;

const root = ref<HTMLElement>();
const phase = ref<'open' | 'opening' | 'closing' | 'closed'>(props.open ? 'open' : 'closed');
const moving = ref(false);
let fallback: ReturnType<typeof setTimeout> | undefined;

function settle(): void {
  clearTimeout(fallback);
  fallback = undefined;
  phase.value = props.open ? 'open' : 'closed';
  emit('settled', props.open);
}

function animates(): boolean {
  if (props.toggledAt === undefined || performance.now() - props.toggledAt > USER_TOGGLE_MS) return false;
  const duration = root.value === undefined ? '' : getComputedStyle(root.value).getPropertyValue('--fold-duration').trim();
  return duration !== '' && Number.parseFloat(duration) > 0;
}

watch(() => props.open, (open) => {
  moving.value = animates();
  if (!moving.value) {
    settle();
    return;
  }
  phase.value = open ? 'opening' : 'closing';
  clearTimeout(fallback);
  fallback = setTimeout(settle, FALLBACK_MS);
});

function onTransitionEnd(event: TransitionEvent): void {
  if (event.target === event.currentTarget && event.propertyName === 'grid-template-rows') settle();
}

onBeforeUnmount(() => clearTimeout(fallback));
</script>

<template>
  <div
    ref="root"
    class="fold"
    :class="{ 'is-shut': !open, 'is-clipped': phase !== 'open', 'is-instant': !moving, 'is-kept': keep }"
    :inert="(!open && !keep) || undefined"
    @transitionend="onTransitionEnd"
  >
    <div class="fold-inner"><slot v-if="phase !== 'closed' || keep" /></div>
  </div>
</template>

<style scoped>
.fold {
  --fold-duration: var(--duration-base);
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  transition: grid-template-rows var(--fold-duration) var(--ease-out);
}
.fold.is-shut { grid-template-rows: minmax(0, 0fr); }
.fold-inner {
  min-height: 0;
  opacity: 1;
  transition: opacity var(--fold-duration) var(--ease-out);
}
.is-shut > .fold-inner { opacity: 0; }
.is-shut.is-kept > .fold-inner { visibility: hidden; }
.is-clipped > .fold-inner { overflow: hidden; }
.fold.is-instant,
.fold.is-instant > .fold-inner { transition: none; }
@media (prefers-reduced-motion: reduce) {
  .fold { --fold-duration: 0s; }
}
</style>
