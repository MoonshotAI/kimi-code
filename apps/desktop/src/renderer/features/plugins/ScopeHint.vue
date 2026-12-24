<script setup lang="ts">
import { Icon, Tooltip } from '../../ui';

defineProps<{
  text: string;
  tooltip: string;
}>();
</script>

<template>
  <Tooltip :text="tooltip" placement="bottom" arrow>
    <span class="ext-scope-hint" tabindex="0" role="note" :aria-label="text" :aria-description="tooltip">
      <Icon name="info" size="sm" />
    </span>
  </Tooltip>
</template>

<style scoped>
.ext-scope-hint {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 18px;
  flex: none;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
  line-height: 18px;
  cursor: help;
}
</style>
