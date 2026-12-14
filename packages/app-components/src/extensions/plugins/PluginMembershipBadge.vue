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
  max-width: 120px;
  overflow: hidden;
  padding: 1px 4px;
  border-radius: var(--radius-xs);
  background: color-mix(in srgb, var(--color-accent) 10%, transparent);
  color: var(--color-accent);
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: default;
}
</style>
