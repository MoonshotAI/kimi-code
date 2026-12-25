<script setup lang="ts">
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectSummary } from '../../core/api';
import { useWarningActions } from '../../client/composables';
import { projectsStore } from '../../client/stores';
import { DeleteProjectDialog, RoleIcon } from '../../features';
import { Button, Icon } from '../../ui';
import { projectActions } from '../../client/composables/projectActions';

defineProps<{ projects: readonly AppProjectSummary[]; formatTime: (iso: string) => string }>();
const { t } = useI18n();
const { pushOperationFailure } = useWarningActions();
const deletingId = ref<string | null>(null);
const restoringId = ref<string | null>(null);

async function restore(id: string): Promise<void> {
  if (restoringId.value !== null) return;
  restoringId.value = id;
  try {
    await projectActions().archiveProject(id, false);
  } catch (error) {
    pushOperationFailure('restore-project', error, { title: t('sidebar.projectRestoreFailed') });
  } finally {
    restoringId.value = null;
  }
}
</script>

<template>
  <section class="archived-projects">
    <div class="archived-projects-head">
      <span>{{ t('projects.page.title') }}</span>
      <span class="archived-projects-count">{{ t('settings.archivedProjectsCount', { n: projects.length }, projects.length) }}</span>
    </div>
    <div class="archived-projects-card">
      <div v-for="project in projects" :key="project.id" class="archived-project" :data-archived-project="project.id">
        <RoleIcon v-if="project.icon" :icon="project.icon" :color="project.color ?? 'grey'" :size="16" />
        <Icon v-else class="archived-project-folder" name="folder-closed" size="md" />
        <div class="archived-project-text">
          <div class="archived-project-name">{{ project.name }}</div>
          <div class="archived-project-time">{{ t('settings.archivedAt', { time: formatTime(project.archivedAt ?? project.updatedAt) }) }}</div>
        </div>
        <Button variant="secondary" :loading="restoringId === project.id" data-project-restore @click="restore(project.id)">
          <Icon name="undo" size="sm" />
          <span>{{ t('settings.archivedRestore') }}</span>
        </Button>
        <Button variant="secondary" danger data-project-delete @click="deletingId = project.id">
          <Icon name="trash" size="sm" />
          <span>{{ t('admin.delete') }}</span>
        </Button>
      </div>
    </div>
    <DeleteProjectDialog v-if="deletingId !== null" :project-id="deletingId" @deleted="deletingId = null" @close="deletingId = null" />
  </section>
</template>

<style scoped>
.archived-projects {
  margin-bottom: var(--space-4);
}
.archived-projects-head {
  display: flex;
  align-items: center;
  margin: 0 2px var(--space-2);
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
}
.archived-projects-count {
  margin-left: auto;
  color: var(--color-text-faint);
}
.archived-projects-card {
  overflow: hidden;
  border-radius: var(--radius-xl);
  background: var(--color-surface);
}
.archived-project {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border-top: var(--p-hairline) solid var(--color-line);
}
.archived-project:first-child {
  border-top: none;
}
.archived-project:hover {
  background: var(--color-hover);
}
.archived-project-folder {
  flex: none;
  color: var(--color-text-muted);
}
.archived-project-text {
  flex: 1;
  min-width: 0;
}
.archived-project-name {
  overflow: hidden;
  color: var(--color-text);
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.archived-project-time {
  margin-top: 2px;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
}
</style>
