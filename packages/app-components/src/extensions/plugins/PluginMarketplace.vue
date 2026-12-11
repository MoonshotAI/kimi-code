<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { EmptyState } from '@moonshot-ai/app-ui';
import { usePlugins, type PluginViewModel } from '@moonshot-ai/app-client/composables';
import ExtensionSearchEmpty from '../ExtensionSearchEmpty.vue';
import PluginSectionList from './PluginSectionList.vue';
import { matchesPluginSearch, usePluginPresentation } from './pluginPresentation';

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

const visibleOfficialRows = computed(() => officialRows.value.filter((row) => matchesPluginSearch(row, props.search)));
const visibleCuratedRows = computed(() => curatedRows.value.filter((row) => matchesPluginSearch(row, props.search)));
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
    <ExtensionSearchEmpty
      v-if="search.trim() !== '' && visibleOfficialRows.length === 0 && visibleCuratedRows.length === 0"
      :query="search.trim()"
      :target="t('extensions.searchTargetPlugins')"
      :hint="t('extensions.searchEmptyMarketplaceHint')"
    />
    <EmptyState
      v-else-if="visibleOfficialRows.length === 0 && visibleCuratedRows.length === 0"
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
</style>
