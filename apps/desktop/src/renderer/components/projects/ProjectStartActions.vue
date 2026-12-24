<script setup lang="ts">
import { computed, inject } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon } from '@moonshot-ai/app-ui';
import { ProjectShellKey } from './useProjectShell';

const { t } = useI18n();
const shell = inject(ProjectShellKey, null);
const visible = computed(
  () => shell !== null && shell.projectId.value !== undefined && shell.threadsLoaded.value && shell.threads.value.length === 0,
);
</script>

<template>
  <div v-if="shell && visible" class="project-start">
    <button type="button" data-project-start="files" @click="void shell.openDetailsAt('files')">
      <Icon name="file-text" size="sm" />{{ t('projects.welcome.addFiles') }}
    </button>
    <button type="button" data-project-start="instructions" @click="void shell.openDetailsAt('instructions')">
      <Icon name="pencil" size="sm" />{{ t('projects.welcome.writeInstructions') }}
    </button>
    <button type="button" data-project-start="role" @click="void shell.openDetailsAt('new-role')">
      <Icon name="user" size="sm" />{{ t('projects.welcome.addRole') }}
    </button>
  </div>
</template>

<style scoped>
.project-start {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1-5);
  margin: var(--space-3) 0 0 calc(-1 * var(--space-2));
}
.project-start button {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1-5);
  height: 28px;
  padding: 0 var(--space-2);
  border: none;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  cursor: pointer;
}
.project-start button:hover {
  background: var(--color-hover);
  color: var(--color-text);
}
.project-start button:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
</style>
