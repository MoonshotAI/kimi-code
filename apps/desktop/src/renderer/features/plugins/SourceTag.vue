<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Tooltip } from '../../ui';

defineProps<{
  projectName?: string;
  projectDir?: string;
  pluginName?: string;
  pluginTooltip?: string;
}>();

const { t } = useI18n();
</script>

<template>
  <span v-if="projectName !== undefined" class="ext-source" :title="projectDir">
    <span class="ext-source__text">{{ projectName }}</span>
  </span>
  <Tooltip
    v-else-if="pluginName !== undefined && pluginTooltip !== undefined"
    :text="pluginTooltip"
    placement="right"
    :max-width="320"
    :max-lines="4"
    arrow
  >
    <span class="ext-source ext-source--hint" tabindex="0" role="note" :aria-description="pluginTooltip">
      <span class="ext-source__text">{{ t('plugins.skills.fromPlugin', { name: pluginName }) }}</span>
    </span>
  </Tooltip>
  <span v-else-if="pluginName !== undefined" class="ext-source">
    <span class="ext-source__text">{{ t('plugins.skills.fromPlugin', { name: pluginName }) }}</span>
  </span>
</template>

<style scoped>
.ext-source {
  display: inline-flex;
  align-items: center;
  flex: none;
  min-width: 0;
  max-width: 220px;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
  line-height: 18px;
}

.ext-source--hint {
  cursor: help;
  border-radius: var(--radius-xs);
}

.ext-source--hint:focus-visible {
  box-shadow: var(--p-focus-ring-strong);
}

.ext-source__text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
