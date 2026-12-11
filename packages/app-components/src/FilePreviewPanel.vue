<script setup lang="ts">
import { ref, watch } from 'vue';
import { safeGetString, safeSetString } from '@moonshot-ai/app-core/lib';
import FilePreview from './FilePreview.vue';
import FileTreeRootSelect from './FileTreeRootSelect.vue';
import FileTreeSidebar from './FileTreeSidebar.vue';
import FileTreeSidebarFrame from './FileTreeSidebarFrame.vue';
import { useFileTreePosition } from './composables/useFileTreePosition';

type FilePreviewProps = InstanceType<typeof FilePreview>['$props'];

export interface FilePreviewPanelPreview
  extends Pick<
    FilePreviewProps,
    | 'file'
    | 'loading'
    | 'error'
    | 'line'
    | 'downloadUrl'
    | 'mediaUrl'
    | 'displayPath'
    | 'closable'
    | 'externalActions'
    | 'stale'
    | 'refreshing'
    | 'openFile'
  > {
  onClose?: () => void;
  onOpenExternal?: () => void;
  onReveal?: () => void;
  onRefresh?: () => void;
}

export interface FilePreviewPanelTree {
  available: boolean;
  sessionId: string | null;
  roots: readonly string[];
  root: string;
  cwd: string;
  selectedPath: string | null;
  onSelectRoot: (root: string) => void;
  onSelectFile: (path: string) => void;
}

const TREE_OPEN_KEY = 'kimi-web.file-tree-open';

defineProps<{
  preview: FilePreviewPanelPreview;
  tree: FilePreviewPanelTree;
}>();

const treeOpen = ref(safeGetString(TREE_OPEN_KEY) === '1');

watch(treeOpen, (open) => {
  safeSetString(TREE_OPEN_KEY, open ? '1' : '0');
});

const { position: treePosition } = useFileTreePosition();
</script>

<template>
  <FilePreview
    v-bind="preview"
    :tree-available="tree.available && tree.sessionId !== null"
    :tree-open="treeOpen && tree.sessionId !== null"
    :tree-position="treePosition"
    @toggle-tree="treeOpen = !treeOpen"
  >
    <template v-if="tree.sessionId" #sidebar>
      <FileTreeSidebarFrame :position="treePosition">
        <FileTreeRootSelect
          v-if="tree.roots.length > 1"
          :roots="tree.roots"
          :root="tree.root"
          @select="tree.onSelectRoot"
        />
        <FileTreeSidebar
          :session-id="tree.sessionId"
          :cwd="tree.cwd"
          :root="tree.roots.length > 1 ? tree.root : undefined"
          :selected-path="tree.selectedPath"
          @select="tree.onSelectFile"
        />
      </FileTreeSidebarFrame>
    </template>
  </FilePreview>
</template>
