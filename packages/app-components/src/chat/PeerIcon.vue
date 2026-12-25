<script setup lang="ts">
import { computed } from 'vue';
import { Icon } from '@moonshot-ai/app-ui';
import RoleIcon from '../projects/RoleIcon.vue';
import { roleColorVar } from '../projects/roleIcons';
import { useProjectChatContext } from './projectChatContext';

const props = defineProps<{ agent?: string; tile?: boolean; icon?: string }>();

const { roleOf } = useProjectChatContext();
const isCoordinator = computed(() => props.agent === 'main');
const found = computed(() => (props.agent === undefined || isCoordinator.value ? undefined : roleOf(props.agent)));
const name = computed(() => found.value?.name || undefined);
const tint = computed(() => (props.tile && found.value?.role ? { '--peer-tint': roleColorVar(found.value.role.color) } : undefined));
</script>

<template>
  <span
    class="peer-icon"
    :class="{ 'is-tile': tile }"
    :style="tint"
    :data-peer="isCoordinator ? 'coordinator' : found?.role ? 'role' : 'neutral'"
    :role="name ? 'img' : undefined"
    :aria-label="name"
    :aria-hidden="name ? undefined : true"
    :title="name"
  >
    <Icon v-if="isCoordinator" name="coordinator" />
    <RoleIcon v-else-if="found?.role" :icon="found.role.icon" :color="found.role.color" :size="tile ? 15 : 16" />
    <Icon v-else :name="icon ?? 'thread'" />
  </span>
</template>

<style scoped>
.peer-icon { flex: none; display: inline-flex; width: 16px; height: 16px; color: var(--color-role-grey); }
.peer-icon[data-peer='coordinator'] { color: var(--color-text); }
.peer-icon > :deep(svg) { width: 16px; height: 16px; }
/* A soft tile in the role's colour; neutral for the coordinator or a thread without a role. */
.peer-icon.is-tile {
  --peer-tile: 24px;
  align-items: center;
  justify-content: center;
  width: var(--peer-tile);
  height: var(--peer-tile);
  border-radius: 7px;
  background: color-mix(in srgb, var(--color-text-strong) 6%, transparent);
}
.peer-icon.is-tile[data-peer='role'] { background: color-mix(in srgb, var(--peer-tint) 14%, transparent); }
.peer-icon.is-tile > :deep(svg) { width: 15px; height: 15px; }
</style>
