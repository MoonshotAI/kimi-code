<script setup lang="ts">
import { inject } from 'vue';
import { DeleteProjectDialog, DeleteThreadsDialogHost, NewProjectDialog, ProjectHints, ProjectSettings } from '../../features';
import { useBackStep } from '../../client/composables';
import { ProjectShellKey, type ProjectSettingsTab, type RolePromptRequest } from './useProjectShell';

defineProps<{
  defaultFolder?: string;
  pickFolder: () => Promise<string | undefined>;
}>();
const emit = defineEmits<{ openAppSettings: [] }>();
const shell = inject(ProjectShellKey, null);
useBackStep(() => shell?.newProjectOpen.value === true, () => { if (shell) shell.newProjectOpen.value = false; });

function openGitDownload(): void {
  window.open('https://git-scm.com/downloads', '_blank', 'noopener');
}

async function openThread(threadId: string): Promise<void> {
  const id = shell?.settings.value?.projectId;
  if (!shell || id === undefined) return;
  shell.settings.value = null;
  await shell.openProjectThread(id, threadId);
}

async function ask(title: string): Promise<void> {
  const id = shell?.settings.value?.projectId;
  if (!shell || id === undefined) return;
  shell.settings.value = null;
  await shell.askInProject(id, title);
}

async function rolePrompt(request: RolePromptRequest): Promise<void> {
  const id = shell?.settings.value?.projectId;
  if (!shell || id === undefined) return;
  shell.settings.value = null;
  await shell.requestRolePrompt(id, request);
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
      :role-id="shell.settings.value.roleId"
      :on-pick-folder="pickFolder"
      :ask-blocked="shell.settings.value.projectId === shell.projectId.value && shell.askBlocked.value"
      @update:tab="(tab: ProjectSettingsTab) => { if (shell?.settings.value) shell.settings.value = { projectId: shell.settings.value.projectId, tab }; }"
      @archived="shell.settings.value && shell.onArchived(shell.settings.value.projectId)"
      @deleted="shell.settings.value && shell.onDeleted(shell.settings.value.projectId)"
      @open-thread="openThread"
      @ask="ask"
      @role-prompt="rolePrompt"
      @open-app-settings="shell.settings.value = null; emit('openAppSettings')"
      @install-git="openGitDownload"
      @close="shell.settings.value = null"
    />
    <DeleteProjectDialog
      v-if="shell.deletingId.value"
      :project-id="shell.deletingId.value"
      @deleted="shell.deletingId.value && shell.onDeleted(shell.deletingId.value)"
      @close="shell.deletingId.value = null"
    />
  </template>
  <DeleteThreadsDialogHost />
  <ProjectHints />
</template>
