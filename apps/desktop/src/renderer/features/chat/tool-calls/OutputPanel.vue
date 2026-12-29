<script setup lang="ts">
import { computed } from 'vue';

const props = withDefaults(
  defineProps<{
    lines?: string[];
    emptyText?: string;
  }>(),
  { lines: undefined, emptyText: '' },
);

const outputLines = computed(() => props.lines ?? []);
</script>

<template>
  <div class="op">
    <div v-if="outputLines.length === 0 && emptyText" class="op-empty">{{ emptyText }}</div>
    <div v-for="(line, i) in outputLines" :key="i">{{ line }}</div>
  </div>
</template>

<style scoped>
.op {
  font-family: var(--font-mono);
  font-size: var(--tool-panel-font-size);
  line-height: var(--tool-panel-line-height);
  font-feature-settings: "liga" 0, "calt" 0;
  font-variant-ligatures: none;
  color: var(--color-text-muted);
  white-space: pre-wrap;
  word-break: break-word;
  text-autospace: no-autospace;
  max-height: calc(12 * var(--tool-panel-line-height));
  overflow: auto;
  overscroll-behavior-y: auto;
  overscroll-behavior-x: contain;
  scrollbar-gutter: auto;
}
.op-empty {
  color: var(--color-text-quaternary);
  font-style: normal;
}
</style>
