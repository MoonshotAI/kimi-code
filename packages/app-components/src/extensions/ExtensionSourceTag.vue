<script setup lang="ts">
import { useI18n } from 'vue-i18n';

defineProps<{
  projectName?: string;
  projectDir?: string;
  pluginName?: string;
  managed?: boolean;
}>();

const { t } = useI18n();
</script>

<template>
  <span v-if="projectName !== undefined" class="ext-tag" :title="projectDir">
    <span class="ext-tag__text">{{ projectName }}</span>
  </span>
  <span v-else-if="pluginName !== undefined" class="ext-tag">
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
  flex: none;
  max-width: 220px;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
  line-height: 18px;
}

.ext-tag__text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
