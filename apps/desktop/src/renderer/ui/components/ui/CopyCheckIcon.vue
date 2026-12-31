<script setup lang="ts">
import type { IconSize } from '../../iconResolver';
import Icon from './Icon.vue';

withDefaults(
  defineProps<{
    copied?: boolean;
    size?: IconSize;
    icon?: string;
  }>(),
  { copied: false, size: 'sm', icon: 'copy' },
);
</script>

<template>
  <span class="ui-copy-check" :class="{ 'is-copied': copied }" aria-hidden="true">
    <Icon class="ui-copy-check__icon ui-copy-check__copy" :name="icon" :size="size" />
    <Icon class="ui-copy-check__icon ui-copy-check__check" name="check" :size="size" />
  </span>
</template>

<style scoped>
.ui-copy-check {
  position: relative;
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
}
.ui-copy-check__icon {
  transition:
    opacity 180ms cubic-bezier(0.25, 0.1, 0, 1),
    transform 180ms cubic-bezier(0.25, 0.1, 0, 1),
    filter 180ms cubic-bezier(0.25, 0.1, 0, 1);
}
.ui-copy-check__check {
  position: absolute;
  inset: 0;
  opacity: 0;
  transform: scale(0.4);
  filter: blur(2px);
}
.ui-copy-check.is-copied .ui-copy-check__copy {
  opacity: 0;
  transform: scale(0.4);
  filter: blur(2px);
}
.ui-copy-check.is-copied .ui-copy-check__check {
  opacity: 1;
  transform: scale(1);
  filter: blur(0);
}
@media (prefers-reduced-motion: reduce) {
  .ui-copy-check__icon {
    transition: opacity 150ms ease-out;
    transform: none;
    filter: none;
  }
}
</style>
