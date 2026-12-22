<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { EmptyState } from '@moonshot-ai/app-ui';
import {
  usePlugins,
  type PluginViewModel,
  matchesPluginSearch,
  type PluginRowAttention,
  type SectionExpansion,
} from '@moonshot-ai/app-client/composables';
import SearchEmpty from './SearchEmpty.vue';
import PageEmptyState from './PageEmptyState.vue';
import PluginSectionList from './PluginSectionList.vue';
import './pluginsRow.css';

const props = withDefaults(defineProps<{
  search?: string;
  layout?: 'card' | 'flat';
  attentionFor?: (row: PluginViewModel) => PluginRowAttention | undefined;
  expansion?: SectionExpansion;
}>(), {
  search: '',
  layout: 'card',
  attentionFor: undefined,
  expansion: undefined,
});

const emit = defineEmits<{
  details: [row: PluginViewModel];
  browseMarketplace: [];
}>();

const { t, locale } = useI18n();
const { installedRows, installedGroups } = usePlugins({ locale });

const sections = computed(() => [
  { key: 'custom', title: t('settings.plugins.custom'), rows: installedGroups.value.custom.filter((row) => matchesPluginSearch(row, props.search)) },
  { key: 'marketplace', title: t('settings.plugins.marketplaceGroup'), rows: installedGroups.value.marketplace.filter((row) => matchesPluginSearch(row, props.search)) },
  { key: 'managed', title: t('settings.plugins.managed'), rows: installedGroups.value.managed.filter((row) => matchesPluginSearch(row, props.search)) },
]);
const hasVisibleRows = computed(() => sections.value.some((section) => section.rows.length > 0));
const searching = computed(() => props.search.trim() !== '');
</script>

<template>
  <div class="pp-view">
    <PluginSectionList
      v-if="installedRows.length > 0"
      :sections="sections"
      installed
      :layout="layout"
      :show-empty-custom="layout === 'flat' && !searching"
      :attention-for="attentionFor"
      :expansion="searching ? undefined : expansion"
      @details="emit('details', $event)"
    >
      <template #empty>
        <div class="ext-inline-empty">
          <p class="ext-inline-empty__title">{{ t('plugins.emptyCustomPluginsTitle') }}</p>
          <p class="ext-inline-empty__hint">{{ t('plugins.emptyCustomPluginsHint') }}</p>
        </div>
      </template>
    </PluginSectionList>
    <SearchEmpty
      v-if="searching && !hasVisibleRows"
      :query="search.trim()"
      :title="t('settings.plugins.searchEmpty')"
      :target="t('plugins.searchTargetPlugins')"
      :hint="t('plugins.searchEmptyPluginsHint')"
    />
    <PageEmptyState
      v-else-if="installedRows.length === 0 && layout === 'flat'"
      icon="plugin"
      :title="t('plugins.emptyInstalledTitle')"
      :hint="t('plugins.emptyInstalledHint')"
      :action-label="t('plugins.browseMarketplace')"
      @action="emit('browseMarketplace')"
    />
    <EmptyState
      v-else-if="installedRows.length === 0"
      :title="t('settings.plugins.installedEmpty')"
    />
  </div>
</template>

<style scoped>
.pp-view {
  display: flex;
  flex-direction: column;
  gap: 28px;
  padding-top: 8px;
}
</style>
