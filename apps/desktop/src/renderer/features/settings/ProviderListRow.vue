<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Icon } from '../../ui';
import ProviderBrandIcon from './ProviderBrandIcon.vue';
import { SettingsRow } from './ui';

defineProps<{
  iconId: string;
  baseUrl?: string;
  name: string;
  modelCount?: number;
  flash?: boolean;
}>();

const emit = defineEmits<{ open: [] }>();
const { t } = useI18n();
</script>

<template>
  <SettingsRow class="pp-row" :class="{ flash }" interactive @click="emit('open')">
    <template #lead>
      <ProviderBrandIcon :id="iconId" :base-url="baseUrl" size="sm" />
    </template>
    <span class="pp-name">
      <span class="pp-id">{{ name }}</span>
      <slot name="badges" />
    </span>
    <template #trail>
      <slot name="trail">
        <span v-if="modelCount !== undefined" class="pp-count">
          {{ t('providers.modelCount', { count: modelCount }, modelCount) }}
        </span>
        <Icon name="chevron-right" size="sm" class="pp-chev" />
      </slot>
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
