<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon } from '@moonshot-ai/app-ui';

const props = defineProps<{ file: string; firstLine: string; when: string; unsaved: boolean; changed: boolean }>();
const { t } = useI18n();

const status = computed(() => {
  if (props.unsaved) return t('projectSettings.notSaved');
  return props.changed ? t('projectSettings.memory.justChanged') : props.when;
});
</script>

<template>
  <button type="button" class="note" :data-note="file">
    <b :title="file">{{ file }}</b>
    <span class="first">{{ firstLine || t('projectSettings.memory.emptyNote') }}</span>
    <span class="when" :class="{ 'is-new': changed && !unsaved }">{{ status }}</span>
    <Icon name="chevron-right" size="sm" />
  </button>
</template>

<style scoped>
.note { display: grid; grid-template-columns: 140px minmax(0, 1fr) auto 14px; align-items: center; gap: var(--space-3); width: 100%; min-height: 52px; padding: 10px var(--space-4); border: 0; background: none; color: inherit; font: inherit; line-height: 20px; text-align: left; cursor: pointer; }
.note:hover { background: var(--color-hover); }
.note:focus-visible { outline: none; box-shadow: inset var(--p-focus-ring); }
.note:first-child { border-radius: var(--radius-xl) var(--radius-xl) 0 0; }
.note:last-child { border-radius: 0 0 var(--radius-xl) var(--radius-xl); }
.note:only-child { border-radius: var(--radius-xl); }
.note b, .first { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.note b { font-weight: var(--weight-option-label); }
.first { color: var(--color-text-muted); }
.when { font-size: var(--text-xs); color: var(--color-text-muted); }
.when.is-new { font-weight: var(--weight-medium); color: var(--color-text); }
.note > :last-child { color: var(--color-text-faint); }
</style>
