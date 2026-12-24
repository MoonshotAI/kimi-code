<script setup lang="ts">
import { computed } from 'vue';
import { Icon } from '@moonshot-ai/app-ui';
import RoleIcon from '../projects/RoleIcon.vue';
import { useProjectChatContext } from './projectChatContext';

const props = defineProps<{ agent?: string }>();

const { roleOf } = useProjectChatContext();
const isCoordinator = computed(() => props.agent === 'main');
const found = computed(() => (props.agent === undefined || isCoordinator.value ? undefined : roleOf(props.agent)));
const name = computed(() => found.value?.name || undefined);
</script>

<template>
  <span
    class="peer-icon"
    :data-peer="isCoordinator ? 'coordinator' : found?.role ? 'role' : 'neutral'"
    :role="name ? 'img' : undefined"
    :aria-label="name"
    :aria-hidden="name ? undefined : true"
    :title="name"
  >
    <Icon v-if="isCoordinator" name="coordinator" />
    <RoleIcon v-else-if="found?.role" :icon="found.role.icon" :color="found.role.color" :size="16" />
    <Icon v-else name="thread" />
  </span>
</template>

<style scoped>
.peer-icon { flex: none; display: inline-flex; width: 16px; height: 16px; color: var(--color-role-grey); }
.peer-icon[data-peer='coordinator'] { color: var(--color-text); }
.peer-icon > :deep(svg) { width: 16px; height: 16px; }
</style>
