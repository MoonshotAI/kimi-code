<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectThread } from '../../core/api';
import { projectNewsStore } from '../../client/stores';
import { StatusDot } from '../../ui';

const props = defineProps<{ threads: readonly AppProjectThread[]; corner?: boolean }>();

const { t } = useI18n();
const label = computed(() => {
  const { waiting, finished } = projectNewsStore().threadsNews(props.threads);
  return [
    waiting > 0 ? t('projects.sidebar.waiting', waiting) : '',
    finished > 0 ? t('projects.sidebar.finished', finished) : '',
  ].filter(Boolean).join('\n');
});
</script>

<template>
  <span v-if="label" class="threads-dot" :class="{ 'is-corner': corner }" role="img" :aria-label="label" :data-hint="label"><StatusDot status="unread" size="sm" /></span>
</template>

<style scoped>
.threads-dot { flex: none; display: inline-flex; align-items: center; }
.threads-dot.is-corner { position: absolute; top: 2px; right: 2px; pointer-events: none; }
</style>
