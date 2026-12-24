<script setup lang="ts">
import { computed } from 'vue';
import { Icon } from '@moonshot-ai/app-ui';
import { roleColorVar, roleIconName } from './roleIcons';

const props = withDefaults(defineProps<{ icon?: string; color?: string; size?: number }>(), {
  size: 14,
});

const name = computed(() => roleIconName(props.icon));
const style = computed(() => ({
  color: roleColorVar(props.color),
  '--role-icon-size': `${props.size}px`,
}));
</script>

<template>
  <span class="role-icon" :style="style" aria-hidden="true"><Icon :name="name" /></span>
</template>

<style scoped>
.role-icon { flex: none; display: inline-flex; }
.role-icon :deep(svg) {
  display: block;
  width: var(--role-icon-size);
  height: var(--role-icon-size);
  color: inherit;
}
</style>
