<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import type { ProjectOrder } from '@moonshot-ai/app-client/stores';
import { Icon, MenuItem, StatusDot } from '@moonshot-ai/app-ui';
import '../lib/anchored-menu.css';

defineProps<{ title: string; order: ProjectOrder }>();
const emit = defineEmits<{ choose: [order: ProjectOrder] }>();

const { t } = useI18n();
const OPTIONS: readonly { id: ProjectOrder; label: string; icon?: string }[] = [
  { id: 'recent', label: 'sidebar.sortRecent', icon: 'clock' },
  { id: 'waiting', label: 'sidebar.sortWaiting' },
  { id: 'name', label: 'sidebar.sortName', icon: 'typography' },
  { id: 'created', label: 'sidebar.sortCreated', icon: 'calendar-schedule' },
  { id: 'manual', label: 'sidebar.sortManual', icon: 'grip' },
];
</script>

<template>
  <div class="anchored-menu-label">{{ title }}</div>
  <MenuItem
    v-for="option in OPTIONS"
    :key="option.id"
    role="menuitemradio"
    :aria-checked="order === option.id"
    :data-sort="option.id"
    @click="emit('choose', option.id)"
  >
    <Icon v-if="option.icon" :name="option.icon" size="sm" />
    <span v-else class="sort-dot"><StatusDot status="unread" /></span>
    {{ t(option.label) }}
    <span class="anchored-menu-check">
      <Icon v-if="order === option.id" name="check" size="sm" />
    </span>
  </MenuItem>
</template>

<style scoped>
.sort-dot { flex: none; display: flex; align-items: center; justify-content: center; width: 16px; }
</style>
