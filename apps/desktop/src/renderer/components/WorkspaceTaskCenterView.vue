<script setup lang="ts">
import { computed } from 'vue';
import type { TaskSessionSource } from '@moonshot-ai/app-core/api';
import { isMacosDesktop } from '@moonshot-ai/app-core/lib';
import { useKimiWebClient } from '@moonshot-ai/app-client/client';
import { workspacesStore } from '@moonshot-ai/app-client/stores';
import { useKimiI18n } from '@moonshot-ai/app-i18n';
import { Button, Icon } from '@moonshot-ai/app-ui';
import WorkspaceTaskProject from './WorkspaceTaskProject.vue';

const props = defineProps<{ mobile?: boolean }>();
const emit = defineEmits<{
  conversation: [source: TaskSessionSource, target?: { turnNumber?: number; toolId?: string; compose?: boolean }];
  addWorkspace: [];
}>();
const client = useKimiWebClient();
const projects = workspacesStore();
const { t } = useKimiI18n();
const target = client.taskCenterTarget;
const missing = computed(() => target.value && 'workspaceId' in target.value && !projects.workspaceById.has(target.value.workspaceId));
</script>

<template>
  <main class="task-center-main dashboard-main conversation-layout" :class="{ 'task-center-macos': isMacosDesktop && !props.mobile }">
    <div v-if="isMacosDesktop && !props.mobile" class="conversation-top-drag macos-desktop" aria-hidden="true" />
    <div class="task-scroll conversation-scroll">
      <div class="task-content">
        <header class="task-header">
          <h1>{{ t('workspace.taskCenter.title') }}</h1>
          <p class="task-description">{{ t('workspace.taskCenter.description') }}</p>
        </header>
        <p v-if="!target" class="page-message" role="alert">{{ t('workspace.taskCenter.invalid') }}</p>
        <template v-else>
          <p v-if="missing" class="page-message" role="alert">{{ t('workspace.taskCenter.missing') }} <Button variant="text" @click="client.openTaskCenter()">{{ t('workspace.taskCenter.back') }}</Button></p>
          <div v-if="!projects.workspacesView.length" class="empty-projects">
            <Icon name="folder-tree" size="lg" />
            <h2>{{ t('workspace.taskCenter.noProjects') }}</h2>
            <p>{{ t('workspace.taskCenter.addProjectHint') }}</p>
            <Button icon="plus" @click="emit('addWorkspace')">{{ t('workspace.taskCenter.addProject') }}</Button>
          </div>
          <div v-else class="task-projects">
            <WorkspaceTaskProject v-for="project in projects.workspacesView" :key="JSON.stringify([project.id, project.hostId ?? null])" :workspace-id="project.id" @conversation="(source, anchor) => emit('conversation', source, anchor)" />
          </div>
        </template>
      </div>
    </div>
  </main>
</template>

<style scoped src="./chat/conversation-layout.css"></style>
<style scoped>
.task-center-main { min-height: 0; overflow: hidden; color: var(--color-text); box-sizing: border-box; }
.task-center-macos { padding-top: var(--panel-head-h, 48px); }
.task-scroll { overflow: auto; padding: 56px clamp(24px, 5vw, 72px); }
.task-content { width: 100%; max-width: 1160px; margin: 0 auto; }
.task-header { margin-bottom: 36px; }
h1 { margin: 0 0 12px; font-size: 28px; font-weight: 600; letter-spacing: -.6px; line-height: 1.25; }
.task-description { color: var(--color-text-muted); font-size: 15px; line-height: 1.7; margin: 0; }
.task-projects { display: flex; flex-direction: column; gap: 36px; }
.page-message { padding: 12px 16px; border-radius: 12px; background: var(--color-fill-1); font-size: 13px; line-height: 1.65; }
.empty-projects { text-align: center; padding: 64px 24px; color: var(--color-text-muted); }
.empty-projects > :deep(svg) { margin: 0 auto 16px; }
.empty-projects h2 { color: var(--color-text); font-size: 18px; font-weight: 500; }
.empty-projects p { margin-bottom: 24px; font-size: 14px; }
@media (max-width: 640px) { .task-scroll { padding: 28px 20px; } h1 { font-size: 24px; } .task-header { margin-bottom: 28px; } }
</style>
