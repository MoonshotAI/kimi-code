<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { EmptyState } from '@moonshot-ai/app-ui';
import { usePlugins, type PluginViewModel } from '@moonshot-ai/app-client/composables';
import PluginSectionList from './PluginSectionList.vue';
import { usePluginPresentation } from './pluginPresentation';

const props = withDefaults(defineProps<{
  search?: string;
  layout?: 'card' | 'grid';
}>(), {
  search: '',
  layout: 'card',
});

const emit = defineEmits<{
  details: [row: PluginViewModel];
  installed: [row: PluginViewModel];
}>();

const { t, locale } = useI18n();
const { officialRows, curatedRows } = usePlugins({ locale });
const { marketplaceMeta } = usePluginPresentation();

function matchesSearch(row: PluginViewModel): boolean {
  const query = props.search.trim().toLocaleLowerCase();
  if (query === '') return true;
  return [row.displayName, row.shortDescription ?? '']
    .some((value) => value.toLocaleLowerCase().includes(query));
}

const visibleOfficialRows = computed(() => officialRows.value.filter(matchesSearch));
const visibleCuratedRows = computed(() => curatedRows.value.filter(matchesSearch));
const sections = computed(() => [
  { key: 'official', title: t('settings.plugins.official'), rows: visibleOfficialRows.value },
  { key: 'curated', title: t('settings.plugins.curated'), rows: visibleCuratedRows.value },
]);
</script>

<template>
  <div class="pp-view">
    <PluginSectionList
      :sections="sections"
      :layout="layout"
      :meta-for="layout === 'grid' ? marketplaceMeta : undefined"
      @details="emit('details', $event)"
      @installed="emit('installed', $event)"
    />
    <EmptyState
      v-if="visibleOfficialRows.length === 0 && visibleCuratedRows.length === 0"
      :title="t(search.trim() ? 'settings.plugins.searchEmpty' : 'settings.plugins.empty')"
    />
  </div>
</template>

<style scoped>
.pp-view {
  display: flex;
  flex-direction: column;
  gap: 28px;
}
</style>
