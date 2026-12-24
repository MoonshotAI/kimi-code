<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectMemoryEntry } from '@moonshot-ai/app-core/api';
import { Icon, IconButton } from '@moonshot-ai/app-ui';
import { formatDay } from './fileItems';

const props = defineProps<{ projectId: string; entries: AppProjectMemoryEntry[] }>();
const emit = defineEmits<{ open: [file: string]; add: [] }>();

const { t, locale } = useI18n();
const rows = computed(() =>
  props.entries
    .toSorted((a, b) => Number(b.isIndex) - Number(a.isIndex))
    .map((entry) => ({
      file: entry.file,
      day: formatDay(entry.updatedAt, locale.value, t('projectDetails.files.today')),
    })),
);
</script>

<template>
  <section class="dt-section">
    <div class="dt-head">
      <h3 class="dt-title">{{ t('projectDetails.memory.title') }}</h3>
      <IconButton
        class="dt-icon"
        size="sm"
        :label="t('projectDetails.memory.add')"
        :title="t('projectDetails.memory.add')"
        @click="emit('add')"
      >
        <Icon name="plus" size="sm" />
      </IconButton>
    </div>
    <div v-for="row in rows" :key="row.file" class="dt-row" :title="row.file">
      <button type="button" class="dt-main" @click="emit('open', row.file)">
        <span class="dt-name">{{ row.file }}</span>
      </button>
      <span class="dt-meta">{{ row.day }}</span>
    </div>
    <p v-if="rows.length === 0" class="dt-empty">{{ t('projectDetails.memory.empty') }}</p>
  </section>
</template>

<style scoped src="./details-common.css"></style>
