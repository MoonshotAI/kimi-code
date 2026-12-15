<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { EmptyState } from '@moonshot-ai/app-ui';
import { usePlugins, type PluginViewModel } from '@moonshot-ai/app-client/composables';
import PluginSectionList from './PluginSectionList.vue';

const emit = defineEmits<{
  details: [row: PluginViewModel];
}>();

const { t, locale } = useI18n();
const { installedRows, installedGroups } = usePlugins({ locale });

const sections = computed(() => [
  { key: 'custom', title: t('settings.plugins.custom'), rows: installedGroups.value.custom },
  { key: 'marketplace', title: t('settings.plugins.marketplaceGroup'), rows: installedGroups.value.marketplace },
]);
</script>

<template>
  <div class="pp-view">
    <PluginSectionList :sections="sections" installed @details="emit('details', $event)" />
    <EmptyState
      v-if="installedRows.length === 0"
      :title="t('settings.plugins.installedEmpty')"
    />
  </div>
</template>

<style scoped>
.pp-view {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
</style>
