<script setup lang="ts">
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
</script>

<template>
  <span class="plugin-membership-badge" :title="t('settings.plugins.membershipTooltip')">
    {{ t('settings.plugins.membership') }}
  </span>
</template>

<style scoped>
.plugin-membership-badge {
  display: inline-flex;
  align-items: center;
  flex: none;
  height: 16px;
  padding: 0 5px;
  border: var(--p-hairline) solid var(--color-accent-bd);
  border-radius: var(--radius-xs);
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
  line-height: 1;
  white-space: nowrap;
  cursor: default;
}
</style>
