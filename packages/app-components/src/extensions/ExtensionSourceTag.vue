<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Icon } from '@moonshot-ai/app-ui';

defineProps<{
  projectName?: string;
  pluginName?: string;
  managed?: boolean;
}>();

const { t } = useI18n();
</script>

<template>
  <span v-if="projectName !== undefined" class="ext-tag">
    <Icon name="folder" size="sm" />
    <span class="ext-tag__text">{{ projectName }}</span>
  </span>
  <span v-else-if="pluginName !== undefined" class="ext-tag ext-tag--plain">
    <span class="ext-tag__text">{{ t('extensions.skills.fromPlugin', { name: pluginName }) }}</span>
  </span>
  <span v-if="managed" class="ext-tag">
    <span class="ext-tag__text">{{ t('extensions.mcp.managedByOrg') }}</span>
  </span>
</template>

<style scoped>
.ext-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  max-width: 220px;
  padding: 1px 6px;
  border-radius: var(--radius-sm);
  background: var(--color-hover);
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 16px;
}

.ext-tag--plain {
  padding: 0;
  background: transparent;
}

.ext-tag__text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
