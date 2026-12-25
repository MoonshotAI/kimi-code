<script setup lang="ts">
import { computed, onBeforeUnmount, ref, toRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectFile, AppProjectRole, PutProjectRoleInput } from '../../core/api';
import { phoneStepBack, useConfirmDialog, useProjectPane, type ProjectDetailsPath } from '../../client/composables';
import { modelsStore, projectsStore } from '../../client/stores';
import { Button, Spinner } from '../../ui';
import AddFileDialog from './AddFileDialog.vue';
import AssociatedFiles, { type FolderPlace } from './AssociatedFiles.vue';
import DetailsSection from './DetailsSection.vue';
import { useDetailsView, type FilesKind } from './detailsView';
import ProjectEmpty from './empty/ProjectEmpty.vue';
import { filesAdded, filesPinned, otherOutputs, PIN_FILE_ID_PREFIX, type FileItem } from './fileItems';
import FilesSection from './FilesSection.vue';
import InstructionsSection from './InstructionsSection.vue';
import MemoryEditor from './MemoryEditor.vue';
import MemorySection from './MemorySection.vue';
import MoreMenu, { type MoreMenuItem } from './MoreMenu.vue';
import NotInMainSection from './NotInMainSection.vue';
import { reportFailure } from './reportFailure';
import { firstOf, projectModelChoice } from './roleModels';
import RoleDialog from './RoleDialog.vue';
import RoleRow from './RoleRow.vue';
import './phone.css';
import { useFileAdding } from './useFileAdding';
import { projectActions } from '../../client/composables/projectActions';

const TALL_PANE = 1000;

const props = defineProps<{ projectId: string; sessionId?: string; pickFolder?: () => Promise<string | undefined>; askBlocked?: boolean }>();
const emit = defineEmits<{
  previewFile: [target: { fileId: string; path?: string }];
  requestRolePrompt: [request: { roleId?: string; mode: 'describe' | 'change' }];
  openSettings: [section?: string];
  askAbout: [title: string];
  showChanges: [threadId: string];
  openPr: [url: string];
}>();

const { t } = useI18n();
const { confirm } = useConfirmDialog();
const store = projectsStore();

const project = computed(() => store.detailById[props.projectId]);
const loading = computed(() => store.detailLoadingById[props.projectId] === true);

const { isFolded, setFolded, viewOf, setView } = useDetailsView(() => props.projectId);
const added = computed(() => filesAdded(project.value?.files ?? []));
const projectThreads = computed(() => store.threadsFor(project.value?.coordinatorSessionId));
const made = computed(() => filesPinned(project.value?.pins ?? [], project.value?.files ?? [], projectThreads.value));
const others = computed(() => {
  const detail = project.value;
  if (detail === undefined) return [];
  const listed = otherOutputs(detail.outputs, detail.pins, detail.files, projectThreads.value, detail.paths.outputsDir);
  return listed.map((item) => (outputCounts.value[item.key] === undefined ? item : { ...item, count: outputCounts.value[item.key] }));
});
/** outputs/ lists files only, so a subfolder's count comes from what it lists when opened, empty folders included. */
const outputCounts = ref<Record<string, number>>({});
const outputFolders = computed(() => {
  const detail = project.value;
  if (detail === undefined) return [];
  return otherOutputs(detail.outputs, detail.pins, detail.files, [], detail.paths.outputsDir)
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
/** Pinned folders and subfolders of outputs/ open like folders of the project. */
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
  return fileId.startsWith(PIN_FILE_ID_PREFIX) || fileId.startsWith('output:') ? 'made' : 'files';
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

async function unpin(pinId: string): Promise<void> {
  try {
    await projectActions().unpinFile(props.projectId, pinId);
  } catch (error) {
    reportFailure(t, error);
  }
}

async function removeFile(fileId: string): Promise<void> {
  const output = project.value?.outputs.find((o) => o.id === fileId);
  if (output) {
    const ok = await confirm({
      title: t('projectDetails.files.deleteTitle', { name: output.name }),
      message: t('projectDetails.files.deleteBody'),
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

const roleOpen = ref(false);
const openedRole = ref<AppProjectRole>();
const editedRole = computed(
  () => project.value?.roles.find((role) => role.id === openedRole.value?.id) ?? openedRole.value,
);
const savingRole = ref(false);

const roleMenu = computed<MoreMenuItem[]>(() => [
  { id: 'describe', icon: 'tower-ask-coordinator', label: t('projectDetails.roles.describeIt') },
  { id: 'form', icon: 'file-edit', label: t('projectDetails.roles.fillInForm') },
]);

function openRole(role?: AppProjectRole): void {
  if (roleOpen.value) return;
  openedRole.value = role;
  roleOpen.value = true;
}

function addRole(how: string): void {
  if (how === 'form') openRole();
  else emit('requestRolePrompt', { mode: 'describe' });
}

async function refreshRoles(): Promise<void> {
  const loaded = await projectActions().loadProject(props.projectId, { background: true });
  if (loaded === null) throw new Error(store.loadErrorById[props.projectId] ?? '');
}

async function saveRole(input: PutProjectRoleInput): Promise<void> {
  savingRole.value = true;
  try {
    await projectActions().putRole(props.projectId, editedRole.value?.id ?? 'new', input);
    roleOpen.value = false;
  } catch (error) {
    reportFailure(t, error);
  } finally {
    savingRole.value = false;
  }
}

async function deleteRole(role: AppProjectRole | undefined): Promise<void> {
  if (role === undefined) return;
  const ok = await confirm({
    title: t('projectDetails.roles.deleteTitle', { name: role.name }),
    message: t('projectDetails.roles.deleteConfirm'),
    confirmLabel: t('projectDetails.roles.delete'),
    cancelLabel: t('projectDetails.roleDialog.cancel'),
    variant: 'danger',
  });
  if (!ok) return;
  try {
    await projectActions().deleteRole(props.projectId, role.id);
    roleOpen.value = false;
  } catch (error) {
    reportFailure(t, error);
  }
}

const inherited = computed(() =>
  firstOf([projectModelChoice(project.value, 'defaultThreadModels'), projectModelChoice(project.value, 'coordinatorModels')], modelsStore().defaultModel));

const note = ref<{ file?: string }>();

const roleAsked = ref<string>();
watch(
  [roleAsked, project],
  () => {
    const wanted = roleAsked.value;
    if (wanted === undefined || project.value === undefined) return;
    roleAsked.value = undefined;
    const role = project.value.roles.find((r) => r.id === wanted);
    if (role) openRole(role);
  },
  { flush: 'post' },
);

function editRole(roleId: string): void {
  roleAsked.value = roleId;
}
defineExpose({ editRole });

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
    roleOpen.value = false;
    note.value = undefined;
    request.value = undefined;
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
        @update:view="setView(pageKind, $event)"
        @open="emit('previewFile', $event)"
        @show-all="showAll"
        @open-folder="goTo({ section: 'files', ...$event })"
        @open-thread="openThread"
        @back="goBack"
        @locate="locateById"
        @remove="removeFile"
        @keep="keepFile"
        @unpin="unpin"
        @add="add"
        @drop-items="drop"
      />
      <div v-else ref="scroller" class="details-scroll">
        <NotInMainSection
          :project-id="projectId"
          :threads="projectThreads"
          :roles="project.roles"
          :folded="isFolded('not-in-main')"
          :ask-blocked="askBlocked"
          @toggle="setFolded('not-in-main', !isFolded('not-in-main'))"
          @open-thread="openThread"
          @show-changes="emit('showChanges', $event)"
          @open-pr="emit('openPr', $event)"
          @ask="emit('askAbout', $event)"
        />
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
          @add="add"
          @drop-items="drop"
        />
        <FilesSection
          kind="made"
          :project-id="projectId"
          :items="made"
          :others="others.length"
          :view="viewOf('made')"
          :folded="isFolded('made')"
          :tall="tall"
          @toggle="setFolded('made', !isFolded('made'))"
          @update:view="setView('made', $event)"
          @open="emit('previewFile', $event)"
          @show-all="showAll('made')"
          @open-thread="openThread"
          @open-folder="goTo({ section: 'files', ...$event })"
          @remove="removeFile"
          @keep="keepFile"
          @unpin="unpin"
        />
        <DetailsSection
          :title="t('projectDetails.roles.title')"
          :about="t('projectDetails.about.roles')"
          :count="project.roles.length"
          :folded="isFolded('roles')"
          @toggle="setFolded('roles', !isFolded('roles'))"
        >
          <template #action>
            <MoreMenu
              class="dt-icon"
              icon="tower-add-role"
              :items="roleMenu"
              :label="t('projectDetails.roles.add')"
              @select="addRole"
            />
          </template>
          <RoleRow
            v-for="role in project.roles"
            :key="role.id"
            :role="role"
            @edit="openRole(role)"
            @prompt="emit('requestRolePrompt', { roleId: role.id, mode: 'change' })"
            @delete="deleteRole(role)"
          />
          <ProjectEmpty v-if="project.roles.length === 0" kind="roles">
            <template #action="{ label }">
              <MoreMenu class="roles-first" :text="label" :label="label" :items="roleMenu" @select="addRole" />
            </template>
          </ProjectEmpty>
        </DetailsSection>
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

    <RoleDialog
      :open="roleOpen"
      :role="editedRole"
      :roles="project?.roles"
      :models="modelsStore().models"
      :project-model="inherited.model"
      :project-thinking="inherited.thinking"
      :saving="savingRole"
      :refresh="refreshRoles"
      :load-servers="() => projectActions().projectTools(projectId)"
      @save="saveRole"
      @delete="deleteRole(editedRole)"
      @close="roleOpen = false"
    />
    <MemoryEditor
      v-if="note"
      :project-id="projectId"
      :file="note.file"
      :taken="project?.memory.map((entry) => entry.file)"
      @open="note = { file: $event }"
      @close="note = undefined"
    />
    <AddFileDialog :request="request" :busy="busy" @answer="answer" @close="request = undefined" />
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
.roles-first { margin-top: 4px; }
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
