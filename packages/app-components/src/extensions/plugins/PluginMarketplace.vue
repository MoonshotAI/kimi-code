<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { EmptyState } from '@moonshot-ai/app-ui';
import { usePlugins, type PluginViewModel } from '@moonshot-ai/app-client/composables';
import ExtensionSearchEmpty from '../ExtensionSearchEmpty.vue';
import PluginSectionList from './PluginSectionList.vue';
import { matchesPluginSearch } from './pluginPresentation';
import type { PluginRowAttention } from './usePluginRowStates';

const props = withDefaults(defineProps<{
  search?: string;
  layout?: 'card' | 'grid';
  catalogUnavailable?: boolean;
  attentionFor?: (row: PluginViewModel) => PluginRowAttention | undefined;
}>(), {
  search: '',
  layout: 'card',
  catalogUnavailable: false,
  attentionFor: undefined,
});

const emit = defineEmits<{
  details: [row: PluginViewModel];
  installed: [row: PluginViewModel];
}>();

const { t, locale } = useI18n();
const { officialRows, curatedRows } = usePlugins({ locale });

const query = computed(() => props.search.trim());
const searching = computed(() => query.value !== '');
const visibleOfficialRows = computed(() => officialRows.value.filter((row) => matchesPluginSearch(row, query.value)));
const visibleCuratedRows = computed(() => curatedRows.value.filter((row) => matchesPluginSearch(row, query.value)));
const searchResults = computed(() => [...visibleOfficialRows.value, ...visibleCuratedRows.value]);
const hasVisibleRows = computed(() => visibleOfficialRows.value.length > 0 || visibleCuratedRows.value.length > 0);
const sections = computed(() => searching.value
  ? [{ key: 'results', title: '', rows: searchResults.value }]
  : [
      { key: 'official', title: t('settings.plugins.official'), rows: visibleOfficialRows.value },
      { key: 'curated', title: t('settings.plugins.curated'), rows: visibleCuratedRows.value },
    ]);
const listLayout = computed(() => {
  if (searching.value) return 'list' as const;
  return props.layout === 'grid' ? 'grid' as const : 'card' as const;
});
</script>

<template>
  <div class="pp-view" :class="{ 'pp-view--results': searching }">
    <PluginSectionList
      :sections="sections"
      :layout="listLayout"
      :highlight="searching ? query : ''"
      :attention-for="attentionFor"
      @details="emit('details', $event)"
      @installed="emit('installed', $event)"
    />
    <ExtensionSearchEmpty
      v-if="searching && !hasVisibleRows"
      :query="query"
      :title="t('settings.plugins.searchEmpty')"
      :target="t('extensions.searchTargetPlugins')"
      :hint="t('extensions.searchEmptyMarketplaceHint')"
    />
    <EmptyState
      v-else-if="!searching && !hasVisibleRows && !catalogUnavailable"
      :title="t('settings.plugins.empty')"
    />
  </div>
</template>

<style scoped>
.pp-view {
  display: flex;
  flex-direction: column;
  gap: 32px;
  padding-top: 16px;
}

.pp-view--results {
  padding-top: 4px;
}
</style>
