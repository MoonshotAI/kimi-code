<script setup lang="ts">
import { computed } from 'vue';
import type { StructuredArgField } from './contextProfilerHelpers';

const props = defineProps<{
  fields: readonly StructuredArgField[];
}>();

const inlineFields = computed(() =>
  props.fields.filter((field) => field.kind === 'scalar' || field.kind === 'path'),
);
</script>

<template>
  <div v-if="inlineFields.length > 0" class="call-inline-pills">
    <span v-for="field in inlineFields" :key="field.key" class="call-kv-pill">
      <code class="kv-key">{{ field.key }}</code>
      <span class="kv-val">{{ field.scalarText }}</span>
    </span>
  </div>
</template>

<style scoped>
.call-inline-pills {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1-5);
}

.call-kv-pill {
  display: inline-flex;
  align-items: baseline;
  gap: var(--space-1-5);
  padding: 2px var(--space-2);
  border-radius: var(--radius-xs);
  background: var(--color-fill-1);
  font-size: 11px;
  user-select: text;
}

.kv-key {
  font-family: var(--font-mono);
  color: var(--color-text-muted);
}

.kv-val {
  font-family: var(--font-mono);
  color: var(--color-text);
  overflow-wrap: anywhere;
}
</style>
