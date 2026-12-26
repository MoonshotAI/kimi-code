<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectMemoryEntry } from '../../core/api';
import { Icon, IconButton } from '../../ui';
import DetailsSection from './DetailsSection.vue';
import ProjectEmpty from './empty/ProjectEmpty.vue';
import { formatDay } from './fileItems';
import { memoryIndexOf } from './memoryIndex';

const props = defineProps<{ projectId: string; entries: AppProjectMemoryEntry[]; folded?: boolean }>();
const emit = defineEmits<{ open: [file: string]; add: []; toggle: [] }>();

const { t, locale } = useI18n();
const known = computed(() => {
  const all = [memoryIndexOf(props.entries), ...props.entries.filter((entry) => !entry.isIndex)];
  return all.some((entry) => entry.size > 0 || !entry.isIndex) ? all : [];
});
const rows = computed(() =>
  known.value.map((entry) => ({
    file: entry.file,
    meta:
      entry.size === 0
        ? t('projectDetails.memory.emptyNote')
        : formatDay(entry.updatedAt, locale.value, t('projectDetails.files.today')),
  })),
);
</script>

<template>
  <DetailsSection :title="t('projectDetails.memory.title')" :about="t('projectDetails.about.memory')" :count="rows.length" :folded="folded" @toggle="emit('toggle')">
    <template #action>
      <IconButton
        class="dt-icon"
        size="sm"
        :label="t('projectDetails.memory.add')"
        :tooltip="t('projectDetails.memory.add')"
        @click="emit('add')"
      >
        <Icon name="tower-add-note" size="sm" />
      </IconButton>
    </template>
    <div v-for="row in rows" :key="row.file" class="dt-row" :data-hint="row.file">
      <Icon name="file-text" size="sm" />
      <button type="button" class="dt-main" @click="emit('open', row.file)">
        <span class="dt-name">{{ row.file }}</span>
      </button>
      <span class="dt-meta">{{ row.meta }}</span>
    </div>
    <ProjectEmpty v-if="rows.length === 0" kind="memory" @act="emit('add')" />
  </DetailsSection>
</template>

<style scoped src="./details-common.css"></style>
