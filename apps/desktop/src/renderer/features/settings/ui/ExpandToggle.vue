<script setup lang="ts">
import { computed } from 'vue';
import { Icon } from '../../../ui';

const props = withDefaults(
  defineProps<{
    expanded: boolean;
    label: string;
    disabled?: boolean;
  }>(),
  {
    disabled: false,
  },
);

const emit = defineEmits<{ 'update:expanded': [value: boolean] }>();

const icon = computed(() => (props.expanded ? 'chevron-up' : 'chevron-down'));
</script>

<template>
  <button
    type="button"
    class="expand-toggle"
    :aria-expanded="expanded"
    :disabled="disabled"
    @click="emit('update:expanded', !expanded)"
  >
    <span class="expand-toggle__label">{{ label }}</span>
    <Icon :name="icon" size="sm" />
  </button>
</template>

<style scoped>
.expand-toggle {
  display: inline-flex;
  align-items: center;
  gap: var(--space-05);
  height: 18px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: var(--leading-settings-caption);
  white-space: nowrap;
  cursor: pointer;
  transition: color var(--duration-base) var(--ease-out);
}
.expand-toggle:hover:not(:disabled) {
  color: var(--color-text);
}
.expand-toggle:hover:not(:disabled) .expand-toggle__label {
  text-decoration: underline;
  text-underline-offset: 2px;
}
.expand-toggle:focus-visible {
  outline: none;
  border-radius: var(--radius-xs);
  box-shadow: var(--p-focus-ring);
}
.expand-toggle:disabled {
  color: var(--color-text-quaternary);
  cursor: not-allowed;
}
.expand-toggle :deep(svg) {
  flex: none;
}
</style>
