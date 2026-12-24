<script setup lang="ts">
import { inject } from 'vue';
import { DeleteProjectDialog, NewProjectDialog, ProjectSettings } from './parts';
import { ProjectShellKey, type ProjectSettingsTab } from './useProjectShell';

defineProps<{
  defaultFolder?: string;
  pickFolder: (defaultPath?: string) => Promise<string | undefined>;
  revealPath: (path: string) => void;
}>();
const emit = defineEmits<{ openAppNotifications: []; installGit: [] }>();
const shell = inject(ProjectShellKey, null);

async function openThread(threadId: string): Promise<void> {
  const id = shell?.settings.value?.projectId;
  if (!shell || id === undefined) return;
  shell.settings.value = null;
  await shell.openProjectThread(id, threadId);
}
</script>

<template>
  <template v-if="shell">
    <NewProjectDialog
      v-if="shell.newProjectOpen.value"
      :open="true"
      :default-folder="defaultFolder"
      :on-pick-workspace-folder="pickFolder"
      @created="shell.onCreated"
      @close="shell.newProjectOpen.value = false"
    />
    <ProjectSettings
      v-if="shell.settings.value"
      :key="shell.settings.value.projectId"
      :project-id="shell.settings.value.projectId"
      :tab="shell.settings.value.tab"
      :pick-folder="pickFolder"
      :reveal-path="revealPath"
      @update:tab="(tab: ProjectSettingsTab) => { if (shell?.settings.value) shell.settings.value = { ...shell.settings.value, tab }; }"
      @archived="shell.settings.value && shell.onArchived(shell.settings.value.projectId)"
      @deleted="shell.settings.value && shell.onDeleted(shell.settings.value.projectId)"
      @open-thread="openThread"
      @open-app-notifications="shell.settings.value = null; emit('openAppNotifications')"
      @install-git="emit('installGit')"
      @close="shell.settings.value = null"
    />
    <DeleteProjectDialog
      v-if="shell.deletingId.value"
      :project-id="shell.deletingId.value"
      @deleted="shell.deletingId.value && shell.onDeleted(shell.deletingId.value)"
      @close="shell.deletingId.value = null"
    />
  </template>
</template>
