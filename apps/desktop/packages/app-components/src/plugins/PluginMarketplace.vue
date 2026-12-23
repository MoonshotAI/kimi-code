<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { EmptyState } from '@moonshot-ai/app-ui';
import {
  usePlugins,
  type PluginViewModel,
  matchesPluginSearch,
  type PluginRowAttention,
} from '@moonshot-ai/app-client/composables';
import SearchEmpty from './SearchEmpty.vue';
import PluginSectionList from './PluginSectionList.vue';

const props = withDefaults(defineProps<{
  search?: string;
  layout?: 'card' | 'grid';
  filter?: string;
  catalogUnavailable?: boolean;
  attentionFor?: (row: PluginViewModel) => PluginRowAttention | undefined;
}>(), {
  search: '',
  layout: 'card',
  filter: 'all',
  catalogUnavailable: false,
  attentionFor: undefined,
});

const emit = defineEmits<{
  details: [row: PluginViewModel];
  installed: [row: PluginViewModel];
}>();

const { t, locale } = useI18n();
const { officialRows, curatedRows, customMarketplaceGroups } = usePlugins({ locale });

const query = computed(() => props.search.trim());
const searching = computed(() => query.value !== '');
const filteredSections = computed(() => {
  const all = [
    ...customMarketplaceGroups.value.map((group) => ({ key: group.key, title: group.title, rows: group.rows })),
    { key: 'official', title: t('settings.plugins.official'), rows: officialRows.value },
    { key: 'curated', title: t('settings.plugins.curated'), rows: curatedRows.value },
  ];
  const selected = props.filter === 'all' ? all : all.filter((section) => section.key === props.filter);
  return (selected.length > 0 ? selected : all).map((section) => ({
    ...section,
    title: selected.length === 1 ? '' : section.title,
    rows: section.rows.filter((row) => matchesPluginSearch(row, query.value)),
  }));
});
const searchResults = computed(() => {
  const seen = new Set<string>();
  return filteredSections.value
    .flatMap((section) => section.rows)
    .filter((row) => !seen.has(row.id) && seen.add(row.id));
});
const hasVisibleRows = computed(() => filteredSections.value.some((section) => section.rows.length > 0));
const sections = computed(() => searching.value
  ? [{ key: 'results', title: '', rows: searchResults.value }]
  : filteredSections.value);
const unreachableMarketplace = computed(() =>
  customMarketplaceGroups.value.find(
    (group) => group.key === props.filter && group.error !== undefined && group.rows.length === 0,
  ),
);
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
    <SearchEmpty
      v-if="searching && !hasVisibleRows"
      :query="query"
      :title="t('settings.plugins.searchEmpty')"
      :target="t('plugins.searchTargetPlugins')"
      :hint="t('plugins.searchEmptyMarketplaceHint')"
    />
    <EmptyState
      v-else-if="unreachableMarketplace !== undefined"
      :title="t('plugins.customMarketplaceUnavailable')"
      :hint="unreachableMarketplace.error"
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
