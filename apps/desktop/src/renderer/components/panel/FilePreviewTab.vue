<script setup lang="ts">
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { FileData, FilePreviewRequest } from '@moonshot-ai/app-core/client';
import { isAbsoluteLocalPath, resolveLocalPath } from '@moonshot-ai/app-core/lib';
import { useKimiWebClient } from '@moonshot-ai/app-client/client';
import { useFilePreview, type PanelTab, type usePanelTabs } from '@moonshot-ai/app-client/composables';
import { workspacesStore } from '@moonshot-ai/app-client/stores';
import { FilePreviewPanel, useFileStaleness } from '@moonshot-ai/app-components';
import { filePreviewPanelProps } from './panelAdapters';

const props = defineProps<{
  tab: PanelTab;
  panel: ReturnType<typeof usePanelTabs>;
  active: boolean;
  openFile: (target: FilePreviewRequest) => void;
}>();
const emit = defineEmits<{ fileChange: [file: FileData | null] }>();
const client = useKimiWebClient();
const { t } = useI18n();
const cwd = computed(() => workspacesStore().activePanelRoots.root);
const documentPreviewEnabled = computed(() => client.experimentalFlags.value['document_preview'] === true);
const filePreview = useFilePreview({
  client: {
    ...client,
    status: computed(() => ({ ...client.status.value, cwd: cwd.value })),
    getFsHome: () => client.getFsHome(client.visibleWorkspace.value?.hostId),
    readFileContent: (path) => client.activeSessionId.value
      ? client.readFileContent(path)
      : client.readHostFileContent(isAbsoluteLocalPath(path) ? path : resolveLocalPath(cwd.value, path)),
  },
  t: (key, params) => params === undefined ? t(key) : t(key, params),
  documentPreviewEnabled,
});
const staleness = useFileStaleness({ turns: client.turns, sessionId: client.activeSessionId, cwd });
const tracker = staleness.createTracker('preview', () => {
  const target = filePreview.previewTarget.value;
  if (!target || typeof target.content === 'string') return [];
  return [filePreview.previewAbsolutePath.value, filePreview.previewNormalizedPath.value, target.path];
});
let startMarkers: ReadonlyMap<string, string> | undefined;
watch(filePreview.previewLoadStartedSeq, () => { startMarkers = staleness.markers.value; });
watch(filePreview.previewLoadedSeq, () => tracker.markLoaded(startMarkers));
watch(filePreview.previewTarget, target => {
  if (typeof target?.content === 'string') tracker.markLoaded();
});
watch(filePreview.previewFile, file => emit('fileChange', file), { immediate: true });
let loadedPayload: FilePreviewRequest | undefined;
watch(() => [props.active, props.tab.payload as FilePreviewRequest | undefined] as const, ([active, payload]) => {
  if (!active || payload === undefined || loadedPayload === payload) return;
  loadedPayload = payload;
  void filePreview.openFilePreview(payload, { preserveCurrent: true });
}, { immediate: true });
const binding = computed(() => filePreviewPanelProps(props.tab, {
  panel: props.panel,
  client,
  filePreview,
  previewStale: tracker.stale,
  openFile: props.openFile,
}));
</script>

<template>
  <FilePreviewPanel :preview="{ ...binding.preview, active }" :tree="binding.tree" :aria-hidden="!active" :inert="!active" />
</template>
