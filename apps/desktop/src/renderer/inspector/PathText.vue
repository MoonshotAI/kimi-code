<script setup lang="ts">
import { computed } from 'vue';
import { splitDisplayPath } from './contextProfilerHelpers';

const props = defineProps<{
  path?: string;
}>();

const parts = computed(() => splitDisplayPath(props.path ?? ''));
</script>

<template>
  <span class="path-dir">{{ parts.dir }}</span><span class="path-base">{{ parts.base }}</span>
</template>

<style scoped>
.path-dir {
  color: var(--color-text-muted);
}

.path-base {
  color: var(--color-text);
  font-weight: var(--weight-medium);
}
</style>
