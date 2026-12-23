<script setup lang="ts">
import { Spinner, Tooltip } from '@moonshot-ai/app-ui';
import './pluginsRow.css';

withDefaults(defineProps<{
  tone: 'warning' | 'danger' | 'success' | 'muted';
  text: string;
  loading?: boolean;
  tooltip?: string;
}>(), {
  loading: false,
  tooltip: undefined,
});
</script>

<template>
  <Tooltip v-if="tooltip" :text="tooltip" placement="bottom" arrow>
    <span class="ext-status-badge" :class="`ext-status-badge--${tone}`" tabindex="0">
      <Spinner v-if="loading" size="sm" />
      <span v-else class="ext-status-badge__dot" aria-hidden="true" />
      <span>{{ text }}</span>
    </span>
  </Tooltip>
  <span v-else class="ext-status-badge" :class="`ext-status-badge--${tone}`">
    <Spinner v-if="loading" size="sm" />
    <span v-else class="ext-status-badge__dot" aria-hidden="true" />
    <span>{{ text }}</span>
  </span>
</template>
