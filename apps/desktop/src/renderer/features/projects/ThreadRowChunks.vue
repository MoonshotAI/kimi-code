<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, watch } from 'vue';
import { useIsMobile } from '../../client/composables';
import type { AppProjectThread } from '../../core/api';

const CHUNK_ROWS = 40;
const ROW_HEIGHT = 30;
const PHONE_ROW_HEIGHT = 60;
const NEARBY = '900px 0px';

const props = defineProps<{ threads: readonly AppProjectThread[]; scroller?: HTMLElement }>();
defineSlots<{ default: (props: { thread: AppProjectThread }) => unknown }>();

const rowHeight = useIsMobile().value ? PHONE_ROW_HEIGHT : ROW_HEIGHT;

const chunks = computed(() => {
  const list: { index: number; threads: readonly AppProjectThread[] }[] = [];
  for (let start = 0; start < props.threads.length; start += CHUNK_ROWS) {
    list.push({ index: list.length, threads: props.threads.slice(start, start + CHUNK_ROWS) });
  }
  return list;
});
const whole = typeof IntersectionObserver === 'undefined';
const near = reactive(new Set<number>([0]));
const elements = new Map<number, HTMLElement>();
let observer: IntersectionObserver | undefined;

function register(index: number, element: unknown): void {
  const previous = elements.get(index);
  if (previous === element) return;
  if (previous !== undefined) observer?.unobserve(previous);
  if (element instanceof HTMLElement) {
    elements.set(index, element);
    observer?.observe(element);
  } else {
    elements.delete(index);
    if (index > 0) near.delete(index);
  }
}

function observe(): void {
  observer?.disconnect();
  observer = undefined;
  if (whole || !props.scroller) return;
  observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const index = Number((entry.target as HTMLElement).dataset['chunk']);
      if (entry.isIntersecting) near.add(index);
      else if (!entry.target.contains(document.activeElement)) near.delete(index);
    }
  }, { root: props.scroller, rootMargin: NEARBY });
  for (const element of elements.values()) observer.observe(element);
}

onMounted(observe);
watch(() => props.scroller, observe, { flush: 'post' });
onBeforeUnmount(() => observer?.disconnect());
</script>

<template>
  <div
    v-for="chunk in chunks"
    :key="chunk.index"
    :ref="(element) => register(chunk.index, element)"
    :data-chunk="chunk.index"
    :style="{ height: `${chunk.threads.length * rowHeight}px` }"
  >
    <template v-if="whole || near.has(chunk.index)">
      <template v-for="thread in chunk.threads" :key="thread.id"><slot :thread="thread" /></template>
    </template>
  </div>
</template>
