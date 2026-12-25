<script setup lang="ts">
import Icon from './Icon.vue';

withDefaults(
  defineProps<{
    active: boolean;
    icon: string;
    label: string;
    padding?: 'wide' | 'compact';
    fixed?: boolean;
  }>(),
  { padding: 'wide', fixed: false },
);
</script>

<template>
  <div
    class="ui-drop-overlay"
    :class="{ 'ui-drop-overlay--active': active, 'ui-drop-overlay--fixed': fixed }"
    aria-hidden="true"
  >
    <div class="ui-drop-overlay__card" :class="`ui-drop-overlay__card--${padding}`">
      <Icon :name="icon" size="lg" />
      <span class="ui-drop-overlay__label">{{ label }}</span>
    </div>
  </div>
</template>

<style scoped>
.ui-drop-overlay {
  position: absolute;
  inset: 0;
  z-index: var(--z-raised);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-3);
  box-sizing: border-box;
  background: color-mix(in srgb, var(--color-bg) 72%, transparent);
  pointer-events: none;
  opacity: 0;
  visibility: hidden;
  transition:
    opacity var(--duration-base) ease,
    visibility var(--duration-base);
}
.ui-drop-overlay--fixed {
  position: fixed;
  z-index: var(--z-modal);
}
.ui-drop-overlay--active {
  opacity: 1;
  visibility: visible;
}
.ui-drop-overlay__card {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  max-width: 100%;
  box-sizing: border-box;
  border-radius: var(--radius-lg);
  border: var(--p-hairline) dashed var(--color-accent);
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-size: var(--ui-b1);
  font-weight: var(--weight-medium);
  box-shadow: var(--shadow-md);
}
.ui-drop-overlay__card--wide {
  padding: var(--space-4) var(--space-6);
}
.ui-drop-overlay__card--compact {
  padding: var(--space-4);
}
.ui-drop-overlay__card svg {
  flex: none;
}
.ui-drop-overlay__label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
