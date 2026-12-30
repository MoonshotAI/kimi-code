<script setup lang="ts">
import { computed, nextTick, ref, useSlots, watch } from 'vue';

// Turns one content into another in place: the height glides from the old to the
// new one while the two cross-fade, so the box around them seems to become the
// other; with `cut`, for contents that show the same words, only the height
// glides, or the words would be seen twice. Each slot is one content and `view`
// names the one that shows. Only a change that follows a user action (`movedAt`)
// moves; any other, a new `key` or a reduced-motion setting switches at once.
const props = defineProps<{ view: string; movedAt?: number; cut?: boolean }>();
const slots: Readonly<Record<string, (() => unknown) | undefined>> = useSlots();

const USER_MOVE_MS = 600;

const root = ref<HTMLElement>();
const leaving = ref<string>();
/** In the order of the slots, so that turning back halfway never moves the focused element in the page. */
const shown = computed(() => Object.keys(slots).filter((name) => name === props.view || name === leaving.value));
let run = 0;
let goal = 0;

function moves(el: HTMLElement): boolean {
  if (props.movedAt === undefined || performance.now() - props.movedAt > USER_MOVE_MS) return false;
  return Number.parseFloat(getComputedStyle(el).getPropertyValue('--swap-duration')) > 0;
}

function settle(): void {
  run += 1;
  leaving.value = undefined;
  if (root.value) root.value.style.height = '';
}

/** Glides from the present height to the one the arriving content wants. */
async function glide(el: HTMLElement, retarget = false): Promise<void> {
  const arriving = el.querySelector<HTMLElement>(':scope > .swap-pane:not(.is-leaving)');
  if (arriving === null) return settle();
  arriving.style.height = 'auto';
  const to = arriving.getBoundingClientRect().height;
  arriving.style.height = '';
  if (retarget && to === goal) return;
  goal = to;
  run += 1;
  const mine = run;
  el.style.height = `${to}px`;
  const moving = [el, ...el.children].flatMap((item) => item.getAnimations());
  await Promise.allSettled(moving.map((animation) => animation.finished));
  if (mine === run) settle();
}

watch(() => props.view, async (_view, before) => {
  const el = root.value;
  if (el === undefined || !moves(el)) return settle();
  const from = el.getBoundingClientRect().height;
  el.style.height = `${from}px`;
  // Laid out before the box may move, or the glide would start from an automatic height of 0.
  void el.offsetHeight;
  leaving.value = before;
  await nextTick();
  if (leaving.value === before) void glide(el);
});

/** Text typed or pasted on the way changes where it ends. */
function onInput(): void {
  const el = root.value;
  if (el !== undefined && leaving.value !== undefined) void glide(el, true);
}

/** The second click of a double click must not press what just arrived, nor take the focus from it. */
function onMousedown(event: MouseEvent): void {
  if (leaving.value !== undefined) event.preventDefault();
}
</script>

<template>
  <div ref="root" class="swap" :class="{ 'is-moving': leaving !== undefined, 'is-cut': cut }" @input="onInput" @mousedown="onMousedown">
    <div v-for="name in shown" :key="name" class="swap-pane" :class="{ 'is-leaving': name === leaving }" :inert="name === leaving || undefined">
      <slot :name="name" />
    </div>
  </div>
</template>

<style scoped>
.swap { --swap-duration: var(--duration-slow); position: relative; }
.swap.is-moving {
  overflow: clip;
  /* The padding of the section, so the edge of the section is what covers the rest. */
  overflow-clip-margin: 12px;
  transition: height var(--swap-duration) var(--ease-in-out);
}
.is-moving > .swap-pane {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  transition: opacity var(--swap-duration) var(--ease-in-out);
}
.is-moving > .is-leaving { opacity: 0; transition-duration: var(--duration-base); }
.is-cut > .swap-pane { transition: none; }
@starting-style {
  .is-moving > .swap-pane { opacity: 0; }
}
@media (prefers-reduced-motion: reduce) {
  .swap { --swap-duration: 0s; }
}
</style>
