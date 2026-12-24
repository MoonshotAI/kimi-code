<script setup lang="ts">
import { Tooltip } from '../../ui';

defineProps<{
  text: string;
  tooltip: string;
}>();
</script>

<template>
  <Tooltip :text="tooltip" placement="bottom" arrow>
    <span class="ext-scope-hint" tabindex="0">{{ text }}</span>
  </Tooltip>
</template>

<style scoped>
.ext-scope-hint {
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
  line-height: 18px;
  cursor: help;
}
</style>
