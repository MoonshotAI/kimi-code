<script setup lang="ts">
import type { ModelSelectMenuOption } from '@moonshot-ai/app-core/model-select-menu';
import { Icon } from '@moonshot-ai/app-ui';
import './model-menu-caption.css';

defineProps<{
  option: ModelSelectMenuOption;
  variant: 'menu' | 'sheet';
}>();
</script>

<template>
  <component :is="variant === 'sheet' ? 'button' : 'div'" class="mmo" :class="`mmo--${variant}`">
    <span class="mmo-text">
      <span class="mmo-label">{{ option.label }}</span>
      <span v-if="option.description !== undefined" class="mmo-description model-menu-caption">{{ option.description }}</span>
    </span>
    <span v-if="option.value !== undefined" class="mmo-value">{{ option.value }}</span>
    <Icon v-if="option.selected === true" name="check" :size="variant === 'sheet' ? 'md' : 'sm'" class="mmo-check" />
  </component>
</template>

<style scoped>
.mmo-text {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
}
.mmo--menu .mmo-text {
  flex-direction: column;
}
.mmo--sheet .mmo-text {
  align-items: center;
  gap: 8px;
}
.mmo-label {
  min-width: 0;
  overflow: hidden;
  color: var(--color-text);
  text-overflow: ellipsis;
}
.mmo--sheet .mmo-label {
  flex: 0 1 auto;
}
.mmo-description {
  min-width: 0;
}
.mmo--sheet .mmo-description {
  flex: 0 100000 auto;
}
.mmo.is-disabled .mmo-label {
  color: var(--color-text-muted);
}
.mmo-value {
  flex: 0 0 auto;
  max-width: 96px;
  overflow: hidden;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  text-overflow: ellipsis;
}
.mmo--sheet .mmo-value {
  max-width: 120px;
  color: var(--color-text-faint);
  line-height: calc(18px + var(--ui-shift));
}
.mmo-check {
  flex: none;
  color: var(--color-text-muted);
}
.mmo--menu:has(.mmo-description) .mmo-check {
  margin-top: calc((calc(20px + var(--ui-shift)) - var(--p-ic-sm)) / 2);
}
.mmo--sheet .mmo-check {
  color: var(--color-text);
}
</style>
