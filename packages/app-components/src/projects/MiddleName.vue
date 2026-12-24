<script lang="ts">
const callbacks = new WeakMap<Element, () => void>();
let observer: ResizeObserver | undefined;

function observeWidth(el: Element, onChange: () => void): () => void {
  if (typeof ResizeObserver === 'undefined') return () => {};
  observer ??= new ResizeObserver((entries) => {
    for (const entry of entries) callbacks.get(entry.target)?.();
  });
  callbacks.set(el, onChange);
  observer.observe(el);
  return () => {
    callbacks.delete(el);
    observer?.unobserve(el);
  };
}
</script>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { measurerFor, shortenMiddle } from './middleName';

const props = defineProps<{ name: string }>();

const el = ref<HTMLElement | null>(null);
const shown = ref(props.name);
let stop: (() => void) | undefined;
let alive = true;

function fit(): void {
  const target = el.value;
  if (!alive || !target) return;
  const measure = measurerFor(target);
  shown.value = measure === undefined ? props.name : shortenMiddle(props.name, target.clientWidth, measure);
}

watch(() => props.name, fit, { flush: 'post' });
onMounted(() => {
  if (!el.value) return;
  fit();
  stop = observeWidth(el.value, fit);
  void document.fonts?.ready.then(fit);
});
onBeforeUnmount(() => {
  alive = false;
  stop?.();
});
</script>

<template>
  <span ref="el" class="middle-name" aria-hidden="true">{{ shown }}</span>
</template>

<style scoped>
.middle-name { display: block; min-width: 0; width: 100%; overflow: hidden; text-overflow: clip; white-space: pre; }
</style>
