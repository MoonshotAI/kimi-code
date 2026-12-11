<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, EmptyState, Icon } from '@moonshot-ai/app-ui';
import { usePlugins, type PluginViewModel } from '@moonshot-ai/app-client/composables';
import PluginSectionList from './PluginSectionList.vue';
import { usePluginPresentation } from './pluginPresentation';
import type { PluginRowAttention } from './usePluginRowStates';

const props = withDefaults(defineProps<{
  search?: string;
  layout?: 'card' | 'flat';
  attentionFor?: (row: PluginViewModel) => PluginRowAttention | undefined;
}>(), {
  search: '',
  layout: 'card',
  attentionFor: undefined,
});

const emit = defineEmits<{
  details: [row: PluginViewModel];
  browseMarketplace: [];
}>();

const { t, locale } = useI18n();
const { installedRows, installedGroups } = usePlugins({ locale });
const { installedMeta } = usePluginPresentation();

function matchesSearch(row: PluginViewModel): boolean {
  const query = props.search.trim().toLocaleLowerCase();
  if (query === '') return true;
  return [row.displayName, row.shortDescription ?? '']
    .some((value) => value.toLocaleLowerCase().includes(query));
}

const sections = computed(() => [
  { key: 'custom', title: t('settings.plugins.custom'), rows: installedGroups.value.custom.filter(matchesSearch) },
  { key: 'marketplace', title: t('settings.plugins.marketplaceGroup'), rows: installedGroups.value.marketplace.filter(matchesSearch) },
]);
const hasVisibleRows = computed(() => sections.value.some((section) => section.rows.length > 0));
const searching = computed(() => props.search.trim() !== '');
</script>

<template>
  <div class="pp-view">
    <PluginSectionList
      :sections="sections"
      installed
      :layout="layout"
      :show-count="layout === 'flat'"
      :meta-for="layout === 'flat' ? installedMeta : undefined"
      :attention-for="attentionFor"
      @details="emit('details', $event)"
    />
    <EmptyState
      v-if="searching && !hasVisibleRows"
      :title="t('settings.plugins.searchEmpty')"
    />
    <div
      v-else-if="installedRows.length === 0 && layout === 'flat'"
      class="pp-empty-installed"
    >
      <Icon name="plugin" size="lg" class="pp-empty-installed__icon" />
      <p class="pp-empty-installed__title">{{ t('extensions.emptyInstalledTitle') }}</p>
      <p class="pp-empty-installed__hint">{{ t('extensions.emptyInstalledHint') }}</p>
      <Button size="sm" variant="secondary" @click="emit('browseMarketplace')">
        {{ t('extensions.browseMarketplace') }}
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
}

.pp-empty-installed {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 96px var(--space-4) 40px;
  text-align: center;
}

.pp-empty-installed__icon {
  color: var(--color-text-faint);
  margin-bottom: 4px;
}

.pp-empty-installed__title {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  line-height: 20px;
}

.pp-empty-installed__hint {
  margin: 0 0 8px;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
}
</style>
