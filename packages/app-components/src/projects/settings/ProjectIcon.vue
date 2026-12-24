<script setup lang="ts">
import { Icon } from '@moonshot-ai/app-ui';
import RoleIcon from '../RoleIcon.vue';

withDefaults(defineProps<{ icon?: string | null; color?: string | null; size?: number }>(), {
  icon: undefined,
  color: undefined,
  size: 16,
});
</script>

<template>
  <RoleIcon v-if="icon" :icon="icon" :color="color ?? 'grey'" :size="size" />
  <span v-else class="folder" aria-hidden="true"><Icon name="folder-closed" size="md" /></span>
</template>

<style scoped>
.folder { flex: none; display: inline-flex; color: var(--color-text-muted); }
</style>
