<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { EmptyState } from '@moonshot-ai/app-ui';
import {
  usePlugins,
  type PluginCustomMarketplaceGroup,
  type PluginViewModel,
  matchesPluginSearch,
  type PluginRowAttention,
} from '@moonshot-ai/app-client/composables';
import SearchEmpty from './SearchEmpty.vue';
import PluginSectionList from './PluginSectionList.vue';

const props = withDefaults(defineProps<{
  search?: string;
  layout?: 'card' | 'grid';
  customGroup?: PluginCustomMarketplaceGroup;
  catalogUnavailable?: boolean;
  attentionFor?: (row: PluginViewModel) => PluginRowAttention | undefined;
}>(), {
  search: '',
  layout: 'card',
  customGroup: undefined,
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
const filteredSections = computed(() => {
  const baseSections = props.customGroup !== undefined
    ? [{ key: props.customGroup.key, title: '', rows: props.customGroup.rows }]
    : [
        { key: 'official', title: t('settings.plugins.official'), rows: officialRows.value },
        { key: 'curated', title: t('settings.plugins.curated'), rows: curatedRows.value },
      ];
  return baseSections.map((section) => ({
    ...section,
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
  props.customGroup !== undefined &&
  props.customGroup.error !== undefined &&
  props.customGroup.rows.length === 0
    ? props.customGroup
    : undefined,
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
