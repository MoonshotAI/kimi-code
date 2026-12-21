<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, EmptyState, Icon } from '@moonshot-ai/app-ui';
import {
  usePlugins,
  type PluginViewModel,
  matchesPluginSearch,
  type PluginRowAttention,
  type SectionExpansion,
} from '@moonshot-ai/app-client/composables';
import SearchEmpty from './SearchEmpty.vue';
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
  { key: 'managed', title: t('settings.plugins.managed'), rows: installedGroups.value.managed.filter((row) => matchesPluginSearch(row, props.search)) },
  { key: 'marketplace', title: t('settings.plugins.marketplaceGroup'), rows: installedGroups.value.marketplace.filter((row) => matchesPluginSearch(row, props.search)) },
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
    <div
      v-else-if="installedRows.length === 0 && layout === 'flat'"
      class="pp-empty-installed"
    >
      <Icon name="plugin" size="lg" class="pp-empty-installed__icon" />
      <p class="pp-empty-installed__title">{{ t('plugins.emptyInstalledTitle') }}</p>
      <p class="pp-empty-installed__hint">{{ t('plugins.emptyInstalledHint') }}</p>
      <Button variant="secondary" @click="emit('browseMarketplace')">
        {{ t('plugins.browseMarketplace') }}
      </Button>
    </div>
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

.pp-empty-installed {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 120px 16px 64px;
  text-align: center;
}

.pp-empty-installed__icon {
  width: 24px;
  height: 24px;
  margin-bottom: 16px;
  color: var(--color-text-faint);
}

.pp-empty-installed__title {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-base);
  line-height: 20px;
}

.pp-empty-installed__hint {
  margin: 6px 0 20px;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
}
</style>
