<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import type { AppProvider } from '../../core/api';
import { Badge, Icon } from '../../ui';
import ProviderBrandIcon from './ProviderBrandIcon.vue';
import { SettingsRow, StatusLabel } from './ui';

defineProps<{
  provider: AppProvider;
  name: string;
  modelCount: number;
  flash?: boolean;
}>();

const emit = defineEmits<{ open: [] }>();
const { t } = useI18n();
</script>

<template>
  <SettingsRow class="pp-row" :class="{ flash }" interactive @click="emit('open')">
    <template #lead>
      <ProviderBrandIcon :id="provider.id" :base-url="provider.baseUrl" size="sm" />
    </template>
    <span class="pp-name">
      <span class="pp-id">{{ name }}</span>
      <Badge size="sm">{{ provider.type }}</Badge>
      <StatusLabel v-if="!provider.hasApiKey" status="pending" :label="t('providers.pendingConfig')" />
    </span>
    <template #trail>
      <span v-if="provider.hasApiKey" class="pp-count">
        {{ t('providers.modelCount', { count: modelCount }) }}
      </span>
      <Icon name="chevron-right" size="sm" class="pp-chev" />
    </template>
  </SettingsRow>
</template>

<style scoped>
.pp-row {
  min-height: 52px;
  padding: var(--space-3) 0;
}
.pp-row :deep(.settings-row__main) {
  gap: var(--space-3);
}
.pp-row :deep(.settings-row__trail) {
  gap: var(--space-3);
}
.pp-name {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}
.pp-id {
  font-size: var(--text-base);
  line-height: var(--leading-settings-body);
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pp-count {
  flex: none;
  font-size: var(--text-base);
  line-height: var(--leading-settings-body);
  color: var(--color-text-muted);
  white-space: nowrap;
}
.pp-chev {
  flex: none;
  color: var(--color-text-faint);
}
.pp-row.flash { animation: ui-row-flash var(--duration-flash) var(--ease-out); }
</style>
