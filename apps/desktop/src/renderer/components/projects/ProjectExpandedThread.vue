<script setup lang="ts">
import { inject, ref } from 'vue';
import type { OpenMediaRequest } from '../../types';
import { isMacosDesktop } from '../../core/lib';
import { ProjectThreadHost } from '../../features';
import ProjectHeadLinks from './ProjectHeadLinks.vue';
import { ProjectShellKey } from './useProjectShell';

const emit = defineEmits<{ openMedia: [payload: OpenMediaRequest]; openFile: [path: string]; openBrowserTab: [browserId: string] }>();
const shell = inject(ProjectShellKey, null);
const hostRef = ref<InstanceType<typeof ProjectThreadHost> | null>(null);

function insertPathMention(path: string, kind: 'file' | 'folder'): boolean {
  return hostRef.value?.insertPathMention(path, kind) ?? false;
}

function addFiles(files: File[]): boolean {
  return hostRef.value?.addFiles(files) ?? false;
}

defineExpose({ insertPathMention, addFiles });
</script>

<template>
  <section class="con project-left" :class="{ 'macos-desktop': isMacosDesktop }">
    <ProjectThreadHost
      v-if="shell && shell.projectId.value && shell.sessionId.value && shell.expandedThreadId.value"
      ref="hostRef"
      :key="`${shell.sessionId.value}:${shell.expandedThreadId.value}`"
      :session-id="shell.sessionId.value"
      :project-id="shell.projectId.value"
      :thread-id="shell.expandedThreadId.value"
      :expanded="true"
      @open-media="(payload: OpenMediaRequest) => emit('openMedia', payload)"
      @open-file="(path: string) => emit('openFile', path)"
      @open-browser-tab="(id: string) => emit('openBrowserTab', id)"
    >
      <template #header-end>
        <ProjectHeadLinks />
      </template>
    </ProjectThreadHost>
  </section>
</template>

<style scoped>
.project-left {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  height: 100%;
  background: var(--color-bg);
  container-type: inline-size;
}
</style>
