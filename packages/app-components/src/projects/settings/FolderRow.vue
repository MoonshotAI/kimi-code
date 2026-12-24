<script setup lang="ts">
import { computed } from 'vue';
import { Icon } from '@moonshot-ai/app-ui';
import { pathText } from './format';

const props = defineProps<{ path?: string; empty?: string }>();
const text = computed(() => (props.path ? pathText(props.path) : props.empty ?? ''));
</script>

<template>
  <div class="folder-row">
    <Icon name="folder-closed" size="md" />
    <span class="path" :title="path">{{ text }}</span>
    <slot />
  </div>
</template>

<style scoped>
.folder-row { display: flex; align-items: center; gap: var(--space-3); min-height: 52px; padding: 10px var(--space-4); }
.folder-row > :first-child { flex: none; color: var(--color-text-muted); }
.path { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--text-sm); font-weight: var(--weight-option-label); line-height: 20px; }
</style>
