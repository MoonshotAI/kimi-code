<script setup lang="ts">
import { Icon } from '@moonshot-ai/app-ui';

defineProps<{ modelValue: number; options: { value: number; label: string }[]; label: string; disabled?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [value: number] }>();
</script>

<template>
  <span class="pick" :class="{ 'is-disabled': disabled }">
    <select
      :value="modelValue"
      :aria-label="label"
      :disabled="disabled"
      @change="emit('update:modelValue', Number(($event.target as HTMLSelectElement).value))"
    >
      <option v-for="option in options" :key="option.value" :value="option.value">{{ option.label }}</option>
    </select>
    <Icon name="chevron-down" size="sm" />
  </span>
</template>

<style scoped>
.pick { position: relative; display: inline-flex; align-items: center; margin: 0 1px; padding: 0 var(--space-1) 0 6px; border-radius: 5px; background: var(--color-fill-2); color: var(--color-text); }
.pick:focus-within { box-shadow: var(--p-focus-ring); }
.pick.is-disabled { opacity: 0.5; }
select { appearance: none; field-sizing: content; padding: 0 var(--space-1) 0 0; border: 0; outline: 0; background: none; color: inherit; font: inherit; cursor: pointer; }
select:disabled { cursor: not-allowed; }
option { background: var(--color-surface-raised); color: var(--color-text); }
.pick :deep(svg) { width: 10px; height: 10px; color: var(--color-text-muted); pointer-events: none; }
</style>
