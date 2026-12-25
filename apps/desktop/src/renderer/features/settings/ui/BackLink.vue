<script setup lang="ts">
import { ref } from 'vue';
import { Icon } from '../../../ui';

defineProps<{ label?: string }>();

const el = ref<HTMLButtonElement>();
defineExpose({ el });
</script>

<template>
  <button ref="el" type="button" class="back-link ui-quiet-row">
    <Icon name="chevron-left" class="back-link__icon" />
    <span class="back-link__label"><slot>{{ label }}</slot></span>
  </button>
</template>

<style scoped src="../../../ui/components/ui/quiet-row.css"></style>

<style scoped>
.back-link {
  display: inline-flex;
  align-items: center;
  gap: var(--space-05);
  height: 26px;
  padding: 0 var(--space-2) 0 var(--space-1);
  border-radius: var(--radius-md);
  transition: var(--motion-hover);
}
.back-link__icon {
  width: 18px;
  height: 18px;
  flex: none;
  color: currentColor;
}
</style>
