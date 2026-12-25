<script setup lang="ts">
import { inject } from 'vue';
import { useI18n } from 'vue-i18n';
import { ThreadsDot } from '../../features';
import { ProjectShellKey } from './useProjectShell';

const { t } = useI18n();
const shell = inject(ProjectShellKey, null);
</script>

<template>
  <div v-if="shell && !shell.panelOpen.value" class="project-head-links">
    <button v-if="shell.threads.value.length > 0" type="button" @click="shell.showThreads()">
      {{ t('panel.tabs.projectThreads') }}<ThreadsDot :threads="shell.threads.value" />
    </button>
    <button type="button" @click="shell.showDetails()">{{ t('panel.tabs.projectDetails') }}</button>
  </div>
</template>

<style scoped>
.project-head-links {
  flex: none;
  display: flex;
  align-items: center;
}
.project-head-links button {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  height: var(--panel-tab-h);
  padding: 0 var(--space-2);
  border: none;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  white-space: nowrap;
  cursor: pointer;
}
.project-head-links button:hover {
  color: var(--color-text);
}
.project-head-links button:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
</style>
