<script setup lang="ts">
import { useI18n } from 'vue-i18n';

defineProps<{
  projectName?: string;
  projectDir?: string;
  pluginName?: string;
}>();

const { t } = useI18n();
</script>

<template>
  <span v-if="projectName !== undefined" class="ext-source" :title="projectDir">
    <span class="ext-source__text">{{ projectName }}</span>
  </span>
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

.ext-source__text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
