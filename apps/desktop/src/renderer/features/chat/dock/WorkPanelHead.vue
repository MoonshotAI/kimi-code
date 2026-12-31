<script setup lang="ts">
import { Icon } from '../../../ui';

defineProps<{
  icon: string;
  title: string;
  meta?: string;
}>();
</script>

<template>
  <span class="wp-head-tab">
    <Icon :name="icon" size="md" />
    <span class="wp-head-title">{{ title }}</span>
    <span v-if="meta" class="wp-head-sep" aria-hidden="true">·</span>
    <span v-if="meta" class="wp-head-meta">{{ meta }}</span>
  </span>
  <span v-if="$slots.actions" class="wp-head-actions">
    <slot name="actions" />
  </span>
</template>

<style scoped>
.wp-head-tab {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1-5);
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: round(calc(var(--text-base) * 1.42), 1px);
  white-space: nowrap;
  flex: 0 1 auto;
  min-width: 0;
}
.wp-head-tab :deep(svg) {
  flex: none;
  width: var(--p-ic-dock);
  height: var(--p-ic-dock);
}
.wp-head-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.wp-head-sep {
  color: var(--color-text-faint);
}
.wp-head-meta {
  flex: none;
  color: var(--color-text-muted);
  font-weight: var(--weight-regular);
  text-autospace: normal;
}
.wp-head-actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  row-gap: var(--space-1);
  column-gap: var(--space-1-5);
  flex: none;
}
.wp-head-actions :deep(.ui-icon-button) {
  width: var(--icon-button-xs);
  height: var(--icon-button-xs);
  border-radius: var(--radius-md);
}
.wp-head-actions :deep(.ui-icon-button svg) {
  width: var(--p-ic-sm);
  height: var(--p-ic-sm);
}
@media (hover: none) {
  .wp-head-actions :deep(.ui-seg__item) {
    min-height: var(--touch-target-min);
  }
}
@media (max-width: 480px) {
  .wp-head-tab:has(+ .wp-head-actions) .wp-head-sep,
  .wp-head-tab:has(+ .wp-head-actions) .wp-head-meta {
    display: none;
  }
}
@media (max-width: 640px), (hover: none) {
  .wp-head-actions {
    column-gap: var(--space-1);
  }
  .wp-head-actions :deep(.ui-seg__item) {
    height: var(--touch-target-min);
  }
  .wp-head-actions :deep(.ui-icon-button) {
    width: var(--touch-target-min);
    height: var(--touch-target-min);
    background: var(--color-hover);
  }
  .wp-head-actions :deep(.ui-icon-button svg) {
    width: var(--p-ic-md);
    height: var(--p-ic-md);
    color: var(--color-text);
  }
  .wp-head-actions :deep(.fc-trigger) {
    min-height: var(--touch-target-min);
  }
}
</style>
