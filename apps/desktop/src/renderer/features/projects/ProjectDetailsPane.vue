<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, toRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectFile } from '../../core/api';
import { MentionProjectFileKey } from '../../client/contracts';
import { phoneStepBack, useConfirmDialog, useProjectPane, type ProjectDetailsPath } from '../../client/composables';
import { projectsStore } from '../../client/stores';
import { Button, Spinner } from '../../ui';
import AddFileDialog from './AddFileDialog.vue';
import AssociatedFiles, { type FolderPlace } from './AssociatedFiles.vue';
import { useDetailsView, type FilesKind } from './detailsView';
import { filesAdded, filesInOutcome, mediaKind, otherOutputs, OUTCOME_FILE_ID_PREFIX, type FileItem } from './fileItems';
import FilesSection from './FilesSection.vue';
import OutcomeMediaLightbox from './OutcomeMediaLightbox.vue';
import InstructionsSection from './InstructionsSection.vue';
import MemoryEditor from './MemoryEditor.vue';
import MemorySection from './MemorySection.vue';
import { reportFailure } from './reportFailure';
import './phone.css';
import { useFileAdding } from './useFileAdding';
import { projectActions } from '../../client/composables/projectActions';

const FALLBACK_MEDIA_MIME = { image: 'image/png', video: 'video/mp4' } as const;

const TALL_PANE = 1000;

const props = defineProps<{ projectId: string; sessionId?: string; pickFolder?: () => Promise<string | undefined> }>();
const emit = defineEmits<{
  previewFile: [target: { fileId: string; path?: string }];
  openSettings: [section?: string];
}>();

const { t } = useI18n();
const { confirm } = useConfirmDialog();
const store = projectsStore();

const project = computed(() => store.detailById[props.projectId]);
const loading = computed(() => store.detailLoadingById[props.projectId] === true);

const { isFolded, setFolded, viewOf, setView } = useDetailsView(() => props.projectId);
const added = computed(() => filesAdded(project.value?.files ?? []));
const projectThreads = computed(() => store.threadsFor(project.value?.coordinatorSessionId));
const made = computed(() => filesInOutcome(project.value?.outcome ?? [], projectThreads.value));
const others = computed(() => {
  const detail = project.value;
  if (detail === undefined) return [];
  const listed = otherOutputs(detail.outputs, detail.files, projectThreads.value, detail.paths.outputsDir);
  return listed.map((item) => (outputCounts.value[item.key] === undefined ? item : { ...item, count: outputCounts.value[item.key] }));
});
/** outputs/ lists files only, so a subfolder's count comes from what it lists when opened, empty folders included. */
const outputCounts = ref<Record<string, number>>({});
const outputFolders = computed(() => {
  const detail = project.value;
  if (detail === undefined) return [];
  return otherOutputs(detail.outputs, detail.files, [], detail.paths.outputsDir)
    .filter((item) => item.outputsFolder === true)
    .map((item) => ({ key: item.key, fileId: item.fileId, at: item.at }));
});
watch(
  () => `${props.projectId}|${outputFolders.value.map((folder) => `${folder.key}@${folder.at}`).join('|')}`,
  () => {
    const projectId = props.projectId;
    outputCounts.value = {};
    for (const folder of outputFolders.value) {
      void projectActions().loadFolder(projectId, folder.fileId).then(
        (entries) => {
          if (props.projectId === projectId) outputCounts.value = { ...outputCounts.value, [folder.key]: entries.length };
        },
        () => undefined,
      );
    }
  },
  { immediate: true },
);
/** Folders in Outcome and subfolders of outputs/ open like folders of the project. */
const browsable = computed<AppProjectFile[]>(() => [
  ...(project.value?.files ?? []),
  ...[...made.value, ...others.value]
    .filter((item) => item.kind === 'folder' && item.target !== undefined)
    .map((item) => ({ id: item.fileId, kind: 'folder' as const, name: item.name, path: item.target!, createdAt: item.at, updatedAt: item.at })),
]);

type Place = { mode: 'summary' } | { mode: 'all'; kind: FilesKind } | { mode: 'folder'; folder: FolderPlace };
const { state: pane, openThread } = useProjectPane(toRef(props, 'sessionId'));
const place = computed<Place>(() => {
  const path = pane.value.detailsPath;
  if (path?.section === 'files-all') return { mode: 'all', kind: path.kind ?? 'files' };
  if (path?.fileId === undefined || !browsable.value.some((f) => f.id === path.fileId)) return { mode: 'summary' };
  return { mode: 'folder', folder: { fileId: path.fileId, path: path.path ?? '' } };
});
const scroller = ref<HTMLElement | null>(null);
let summaryScroll = 0;

/** A folder keeps the view of the list it belongs to. */
const pageKind = computed<FilesKind>(() => {
  if (place.value.mode === 'all') return place.value.kind;
  const fileId = place.value.mode === 'folder' ? place.value.folder.fileId : '';
  return fileId.startsWith(OUTCOME_FILE_ID_PREFIX) || fileId.startsWith('output:') ? 'made' : 'files';
});

const tall = ref(false);
let heights: ResizeObserver | undefined;
watch(scroller, (el) => {
  heights?.disconnect();
  if (!el || typeof ResizeObserver === 'undefined') return;
  heights = new ResizeObserver(() => { tall.value = el.clientHeight >= TALL_PANE; });
  heights.observe(el);
}, { flush: 'post' });
onBeforeUnmount(() => heights?.disconnect());

function showAll(kind: FilesKind): void {
  goTo({ section: 'files-all', ...(kind === 'made' ? { kind } : {}) });
}

function goTo(next: ProjectDetailsPath): void {
  if (place.value.mode === 'summary') summaryScroll = scroller.value?.scrollTop ?? 0;
  pane.value.detailsPath = next;
}

function goBack(): void {
  if (!phoneStepBack()) pane.value.detailsPath = undefined;
}
watch(() => place.value.mode, (mode) => {
  if (mode === 'summary' && scroller.value) scroller.value.scrollTop = summaryScroll;
}, { flush: 'post' });

const { request, busy, add, keep, locate, answer, drop, paste } = useFileAdding(() => props.projectId, () => props.pickFolder);

function locateById(fileId: string): void {
  const file = project.value?.files.find((f) => f.id === fileId);
  if (file) void locate(file);
}

async function keepFile(item: FileItem): Promise<void> {
  if (item.target !== undefined && (await keep(item.target))) setFolded('files', false);
}

async function removeFile(fileId: string): Promise<void> {
  const result = project.value?.outcome?.find((entry) => entry.id === fileId);
  const made = result ?? project.value?.outputs.find((output) => output.id === fileId);
  if (made) {
    const ok = await confirm({
      title: t('projectDetails.files.deleteTitle', { name: made.name }),
      message: t(`projectDetails.files.${result ? 'deleteResultBody' : 'deleteBody'}`),
      confirmLabel: t('projectDetails.files.delete'),
      cancelLabel: t('projectDetails.files.add.cancel'),
      variant: 'danger',
    });
    if (!ok) return;
  }
  try {
    await projectActions().deleteFile(props.projectId, fileId);
  } catch (error) {
    reportFailure(t, error);
  }
}

function onPaste(event: ClipboardEvent): void {
  const target = event.target as HTMLElement | null;
  if (target?.closest('input, textarea, [contenteditable]:not([contenteditable="false"]), [role="dialog"]') || !event.clipboardData) return;
  event.preventDefault();
  void paste(event.clipboardData);
}

const note = ref<{ file?: string }>();

const outcomeLightbox = ref<{ items: readonly FileItem[]; index: number }>();

function openOutcomeMedia(item: FileItem, displayed: readonly FileItem[]): boolean {
  if (mediaKind(item) === undefined) return false;
  const gallery = displayed.filter((entry) => mediaKind(entry) !== undefined);
  const index = gallery.findIndex((entry) => entry.key === item.key);
  outcomeLightbox.value = { items: gallery, index: Math.max(0, index) };
  return true;
}

const mentionProjectFile = inject(MentionProjectFileKey, undefined);
async function mentionItem(item: FileItem): Promise<void> {
  if (mentionProjectFile === undefined) return;
  const kind = mediaKind(item);
  try {
    if (kind !== undefined) {
      const blob = await projectActions().downloadFile(
        props.projectId,
        item.fileId,
        item.path === undefined ? undefined : { path: item.path },
      );
      const type = item.mimeType ?? (blob.type !== '' && blob.type !== 'application/octet-stream' ? blob.type : FALLBACK_MEDIA_MIME[kind]);
      const file = new File([blob], item.name, { type });
      await mentionProjectFile({ kind: 'file', file });
      return;
    }
    if (item.kind === 'link') return;
    const targetPath = item.target ?? item.path ?? item.name;
    await mentionProjectFile({ kind: item.kind === 'folder' ? 'folder' : 'file', path: targetPath });
  } catch (error) {
    reportFailure(t, error);
  }
}

const failed = ref(false);
async function load(): Promise<void> {
  failed.value = false;
  const id = props.projectId;
  const loaded = await projectActions().loadProject(id).catch(() => null);
  if (id === props.projectId) failed.value = loaded === null;
}
watch(
  () => props.projectId,
  () => {
    note.value = undefined;
    request.value = undefined;
    outcomeLightbox.value = undefined;
    void load();
  },
  { immediate: true },
);
</script>

<template>
  <div class="details" tabindex="-1" @paste="onPaste">
    <template v-if="project">
      <AssociatedFiles
        v-if="place.mode !== 'summary'"
        :project-id="projectId"
        :files="browsable"
        :added="added"
        :made="made"
        :others="others"
        :kind="pageKind"
        :view="viewOf(pageKind)"
        :folder="place.mode === 'folder' ? place.folder : undefined"
        :preview-media="openOutcomeMedia"
        @update:view="setView(pageKind, $event)"
        @open="emit('previewFile', $event)"
        @show-all="showAll"
        @open-folder="goTo({ section: 'files', ...$event })"
        @open-thread="openThread"
        @back="goBack"
        @locate="locateById"
        @remove="removeFile"
        @keep="keepFile"
        @add="add"
        @drop-items="drop"
        @mention="mentionItem"
      />
      <div v-else ref="scroller" class="details-scroll">
        <InstructionsSection
          :project-id="projectId"
          :instructions="project.instructions"
          :folded="isFolded('instructions')"
          @toggle="setFolded('instructions', !isFolded('instructions'))"
        />
        <FilesSection
          kind="files"
          :project-id="projectId"
          :items="added"
          :view="viewOf('files')"
          :folded="isFolded('files')"
          :tall="tall"
          @toggle="setFolded('files', !isFolded('files'))"
          @update:view="setView('files', $event)"
          @open="emit('previewFile', $event)"
          @show-all="showAll('files')"
          @open-folder="goTo({ section: 'files', ...$event })"
          @locate="locateById"
          @remove="removeFile"
          @mention="mentionItem"
          @add="add"
          @drop-items="drop"
        />
        <FilesSection
          kind="made"
          :project-id="projectId"
          :items="made"
          :outcome-dir="project.paths.outcomeDir"
          :others="others.length"
          :view="viewOf('made')"
          :folded="isFolded('made')"
          :tall="tall"
          :preview-media="openOutcomeMedia"
          @toggle="setFolded('made', !isFolded('made'))"
          @update:view="setView('made', $event)"
          @open="emit('previewFile', $event)"
          @show-all="showAll('made')"
          @open-thread="openThread"
          @open-folder="goTo({ section: 'files', ...$event })"
          @remove="removeFile"
          @keep="keepFile"
          @mention="mentionItem"
        />
        <MemorySection
          :project-id="projectId"
          :entries="project.memory"
          :folded="isFolded('memory')"
          @toggle="setFolded('memory', !isFolded('memory'))"
          @open="note = { file: $event }"
          @add="note = {}"
        />
      </div>
    </template>
    <div v-else class="details-state">
      <template v-if="failed && !loading">
        <span role="alert">{{ t('projectDetails.loadFailed') }}</span>
        <Button size="xs" variant="secondary" @click="load">{{ t('projectDetails.retry') }}</Button>
      </template>
      <Spinner v-else />
    </div>

    <MemoryEditor
      v-if="note"
      :project-id="projectId"
      :file="note.file"
      :taken="project?.memory.map((entry) => entry.file)"
      @open="note = { file: $event }"
      @close="note = undefined"
    />
    <AddFileDialog :request="request" :busy="busy" @answer="answer" @close="request = undefined" />
    <OutcomeMediaLightbox
      v-if="outcomeLightbox"
      :project-id="projectId"
      :items="outcomeLightbox.items"
      :initial-index="outcomeLightbox.index"
      @close="outcomeLightbox = undefined"
    />
  </div>
</template>

<style scoped src="./details-common.css"></style>
<style scoped>
.details {
  flex: 1;
  min-width: 0;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--color-bg);
  color: var(--color-text);
  font-family: var(--font-ui);
  line-height: var(--leading-normal);
  outline: none;
}
.details-scroll {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px;
  overflow: hidden auto;
  scrollbar-width: none;
  overscroll-behavior: contain;
  /* What scrolls into view, the caret included, stops short of the sticky head and foot of a section. */
  scroll-padding-block: 48px;
}
.details-state {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--color-text-muted);
  font-size: var(--text-sm);
}
</style>
