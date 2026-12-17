<script setup lang="ts">
import { computed } from 'vue';
import { splitHighlightSegments } from './contextProfilerHelpers';

const props = defineProps<{
  text?: string;
  query: string;
}>();

const segments = computed(() => splitHighlightSegments(props.text ?? '', props.query));
</script>

<template>
  <template v-for="(seg, idx) in segments" :key="idx">
    <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
    <template v-else>{{ seg.text }}</template>
  </template>
</template>

<style scoped>
.ctx-hl {
  background: var(--color-search-match);
  color: inherit;
  border-radius: 2px;
  padding: 0 1px;
}
</style>
