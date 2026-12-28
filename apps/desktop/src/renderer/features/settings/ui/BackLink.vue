<script setup lang="ts">
import { ref } from 'vue';
import { Icon } from '../../../ui';

defineProps<{ label?: string }>();

const el = ref<HTMLButtonElement>();
defineExpose({ el });
</script>

<template>
  <button ref="el" type="button" class="back-link">
    <Icon name="chevron-left" class="back-link__icon" />
    <span class="back-link__label"><slot>{{ label }}</slot></span>
  </button>
</template>

<style scoped>
.back-link {
  display: inline-flex;
  align-items: center;
  gap: var(--space-05);
  height: calc(26px * var(--ui-density));
  padding: 0 var(--space-2) 0 var(--space-1);
  border: none;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: calc(20px * var(--ui-density));
  white-space: nowrap;
  cursor: pointer;
  transition: var(--motion-hover);
}
.back-link:hover {
  background: var(--color-hover);
  color: var(--color-text);
}
.back-link:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.back-link__icon {
  width: 18px;
  height: 18px;
  flex: none;
  color: currentColor;
}
</style>
