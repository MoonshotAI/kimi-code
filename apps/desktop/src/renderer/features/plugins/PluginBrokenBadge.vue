<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Icon, Tooltip } from '../../ui';

const { t } = useI18n();
</script>

<template>
  <Tooltip :text="t('plugins.pluginBrokenTooltip')" placement="bottom" arrow>
    <span
      class="plugin-broken-badge"
      role="img"
      tabindex="0"
      :aria-label="t('plugins.pluginBrokenTooltip')"
    >
      <Icon name="exclamation" size="sm" />
    </span>
  </Tooltip>
</template>

<style scoped>
.plugin-broken-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  height: 18px;
  color: var(--color-danger);
  cursor: default;
}
</style>
