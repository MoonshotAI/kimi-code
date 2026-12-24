<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Icon, IconButton } from '@moonshot-ai/app-ui';
import type { FilesView } from './detailsView';

defineProps<{ view: FilesView }>();
const emit = defineEmits<{ change: [view: FilesView] }>();

const { t } = useI18n();
const OPTIONS = [
  { id: 'gallery', icon: 'layout-grid' },
  { id: 'list', icon: 'list' },
] as const;
</script>

<template>
  <span class="files-views" role="group" :aria-label="t('projectDetails.files.view')">
    <IconButton
      v-for="option in OPTIONS"
      :key="option.id"
      class="dt-icon"
      size="sm"
      :label="t(`projectDetails.files.${option.id}`)"
      :title="t(`projectDetails.files.${option.id}`)"
      :pressed="view === option.id"
      @click="emit('change', option.id)"
    >
      <Icon :name="option.icon" size="sm" />
    </IconButton>
  </span>
</template>

<style scoped src="./details-common.css"></style>
<style scoped>
.files-views { flex: none; display: flex; gap: 2px; }
</style>
