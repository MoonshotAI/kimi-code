<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, watch } from 'vue';
import type { AppProjectThread } from '../../core/api';

const CHUNK_ROWS = 40;
const BASE_ROW_ESTIMATE = 30;
const PROGRESS_ROW_ESTIMATE = 19;
const PR_ROW_ESTIMATE = 21;
const ROW_GAP_ESTIMATE = 2;
const NEARBY = '900px 0px';

const props = defineProps<{ threads: readonly AppProjectThread[]; scroller?: HTMLElement }>();
defineSlots<{ default: (props: { thread: AppProjectThread }) => unknown }>();

const chunks = computed(() => {
  const list: { index: number; threads: readonly AppProjectThread[] }[] = [];
  for (let start = 0; start < props.threads.length; start += CHUNK_ROWS) {
    list.push({ index: list.length, threads: props.threads.slice(start, start + CHUNK_ROWS) });
  }
  return list;
});
const whole = typeof IntersectionObserver === 'undefined';
const near = reactive(new Set<number>([0]));
const measured = reactive(new Map<number, number>());
const elements = new Map<number, HTMLElement>();
let observer: IntersectionObserver | undefined;
let resizeObserver: ResizeObserver | undefined;

function estimateRowHeight(thread: AppProjectThread): number {
  const hasProgress = Boolean(
    thread.statusNote?.trim() ||
      thread.turnProgress?.some((item) => item.status === 'in_progress' && item.content.trim() !== '') ||
      thread.lastSummary?.trim(),
  );
  const hasPrs = (thread.pullRequests?.length ?? 0) > 0;
  return BASE_ROW_ESTIMATE + (hasProgress ? PROGRESS_ROW_ESTIMATE : 0) + (hasPrs ? PR_ROW_ESTIMATE : 0);
}

function estimateChunkHeight(threads: readonly AppProjectThread[]): number {
  if (threads.length === 0) return 0;
  return threads.reduce((sum, thread) => sum + estimateRowHeight(thread), 0) + (threads.length - 1) * ROW_GAP_ESTIMATE;
}

function chunkStyle(chunk: { index: number; threads: readonly AppProjectThread[] }): { height: string } | undefined {
  if (whole || near.has(chunk.index)) return undefined;
  const height = measured.get(chunk.index) ?? estimateChunkHeight(chunk.threads);
  return { height: `${height}px` };
}

function register(index: number, element: unknown): void {
  const previous = elements.get(index);
  if (previous === element) return;
  if (previous !== undefined) {
    observer?.unobserve(previous);
    resizeObserver?.unobserve(previous);
  }
  if (element instanceof HTMLElement) {
    elements.set(index, element);
    observer?.observe(element);
    resizeObserver?.observe(element);
  } else {
    elements.delete(index);
    if (index > 0) near.delete(index);
  }
}

function observe(): void {
  observer?.disconnect();
  observer = undefined;
  resizeObserver?.disconnect();
  resizeObserver = undefined;
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const target = entry.target as HTMLElement;
        const index = Number(target.dataset['chunk']);
        if (!near.has(index) && index !== 0) continue;
        const height = target.offsetHeight;
        if (height > 0 && measured.get(index) !== height) measured.set(index, height);
      }
    });
  }
  if (whole || !props.scroller) {
    for (const element of elements.values()) resizeObserver?.observe(element);
    return;
  }
  observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const index = Number((entry.target as HTMLElement).dataset['chunk']);
      if (entry.isIntersecting) near.add(index);
      else if (!entry.target.contains(document.activeElement)) near.delete(index);
    }
  }, { root: props.scroller, rootMargin: NEARBY });
  for (const element of elements.values()) {
    observer.observe(element);
    resizeObserver?.observe(element);
  }
}

onMounted(observe);
watch(() => props.scroller, observe, { flush: 'post' });
onBeforeUnmount(() => {
  observer?.disconnect();
  resizeObserver?.disconnect();
});
</script>

<template>
  <div
    v-for="chunk in chunks"
    :key="chunk.index"
    :ref="(element) => register(chunk.index, element)"
    :data-chunk="chunk.index"
    :style="chunkStyle(chunk)"
  >
    <template v-if="whole || near.has(chunk.index)">
      <template v-for="thread in chunk.threads" :key="thread.id"><slot :thread="thread" /></template>
    </template>
  </div>
</template>
