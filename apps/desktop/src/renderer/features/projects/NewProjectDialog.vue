<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectCloneFailure, AppProjectDetail } from '../../core/api';
import { basename, copyTextToClipboard, nativePath, workspaceRootKey } from '../../core/lib';
import { useIsMobile } from '../../client/composables';
import { projectsStore, workspacesStore } from '../../client/stores';
import { Button, Dialog, FormField, Icon, IconButton, Input, isImeKeyEvent, ProgressBar, SegmentedControl, Spinner } from '../../ui';
import MiddleName from './MiddleName.vue';
import ProjectFolderMenu from './ProjectFolderMenu.vue';
import { useLocalProjectFolders } from './useProjectFolders';
import { useProjectClone } from './useProjectClone';
import { shortenHomePath } from '../worktree/sessionDirectoryDisplay';
import BranchSelectList, { matchesBranchQuery, type BranchSelectGroup, type BranchSelectRow } from '../worktree/BranchSelectList.vue';
import CreatePicker from '../worktree/CreatePicker.vue';
import { projectActions } from '../../client/composables/projectActions';

const props = defineProps<{
  open: boolean;
  defaultFolder?: string;
  onPickWorkspaceFolder?: () => Promise<string | null | undefined>;
}>();
const emit = defineEmits<{ created: [project: AppProjectDetail]; close: [] }>();

type Source = 'folder' | 'clone';

const { t, locale } = useI18n();
const isMobile = useIsMobile();
const source = ref<Source>('folder');
const name = ref('');
/** The name the folder or the repository filled in; a name someone typed is never replaced. */
const filledName = ref('');
const folder = ref('');
const address = ref('');
const parent = ref('');
const picking = ref(false);
const creating = ref(false);
const failure = ref('');
/** The finished clone when making its project failed, so Create only tries that again. */
const cloned = ref('');
const form = ref<HTMLElement | null>(null);
const menu = ref<InstanceType<typeof ProjectFolderMenu> | null>(null);
const menuOpen = computed(() => menu.value?.open === true);
const knownFolders = useLocalProjectFolders();
const canChoose = computed(() => knownFolders.value.length > 0 || props.onPickWorkspaceFolder !== undefined);
const knownPaths = computed(() => [
  ...new Set([
    ...knownFolders.value.map((ws) => ws.root),
    ...projectsStore().projects.flatMap((project) => (project.workspacePath ? [project.workspacePath] : [])),
  ]),
]);

const clone = useProjectClone({
  address,
  parent,
  knownFolders: knownPaths,
  active: computed(() => source.value === 'clone'),
});
const cloning = computed(() => clone.running.value !== null);
const busy = computed(() => cloning.value || creating.value);

function parentOf(path: string | undefined): string {
  const trimmed = (path ?? '').trim().replace(/[\\/]+$/, '');
  const at = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return at <= 0 ? '' : trimmed.slice(0, at);
}

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) return;
    source.value = 'folder';
    name.value = '';
    filledName.value = '';
    folder.value = props.defaultFolder ?? '';
    address.value = '';
    cloned.value = '';
    parent.value =
      parentOf(props.defaultFolder) || parentOf(knownPaths.value[0]) || (workspacesStore().fsHome ?? '');
    failure.value = '';
  },
  { immediate: true },
);

const shown = (path: string): string => shortenHomePath(nativePath(path), workspacesStore().fsHome);
const shownFolder = computed(() => shown(folder.value));
const ready = computed(() => {
  if (name.value.trim() === '' || picking.value || busy.value) return false;
  if (source.value === 'folder') return folder.value.trim() !== '';
  return cloned.value !== '' || clone.ready.value;
});

/** Fills an empty name, or one filled in before, selected so typing replaces it. */
async function fillName(value: string): Promise<void> {
  if (name.value.trim() !== '' && name.value !== filledName.value) return;
  name.value = value;
  filledName.value = value;
  if (isMobile.value || value === '') return;
  await nextTick();
  const input = form.value?.querySelector<HTMLInputElement>('.np-name input, input.np-name');
  input?.focus();
  input?.select();
}

/** Sets the folder; an empty name takes the folder's name. */
async function choose(path: string): Promise<void> {
  folder.value = path;
  await fillName(basename(nativePath(path)));
}

watch(
  () => clone.check.value?.repository?.name,
  (repoName) => {
    if (source.value !== 'clone' || repoName === undefined) return;
    if (name.value.trim() === '' || name.value === filledName.value) {
      name.value = repoName;
      filledName.value = repoName;
    }
  },
);

function toggleMenu(event: MouseEvent): void {
  if (!picking.value) menu.value?.toggle(event);
}

function onTriggerKeydown(event: KeyboardEvent): void {
  if (event.key !== 'ArrowDown' || menuOpen.value) return;
  event.preventDefault();
  (event.currentTarget as HTMLElement).click();
}

async function pick(): Promise<void> {
  if (picking.value || !props.onPickWorkspaceFolder) return;
  picking.value = true;
  try {
    const picked = await props.onPickWorkspaceFolder();
    if (picked) await choose(picked);
  } finally {
    picking.value = false;
  }
}

async function pickParent(): Promise<void> {
  if (picking.value || busy.value || !props.onPickWorkspaceFolder) return;
  picking.value = true;
  try {
    const picked = await props.onPickWorkspaceFolder();
    if (picked) parent.value = picked;
  } finally {
    picking.value = false;
  }
}

/** Switches to Existing folder with the folder that already holds the repository. */
async function useExisting(path: string): Promise<void> {
  source.value = 'folder';
  await choose(path);
}

async function makeProject(workspacePath: string): Promise<void> {
  const workspace = workspacesStore().workspaces.find(
    (ws) => !ws.hostId && ws.additionalDirs.length === 0 && workspaceRootKey(ws.root) === workspaceRootKey(workspacePath),
  );
  const project = await projectActions().createProject({
    name: name.value.trim(),
    workspacePath,
    ...(workspace === undefined ? {} : { workspaceId: workspace.id }),
    locale: locale.value,
  });
  emit('created', project);
  emit('close');
}

async function create(): Promise<void> {
  if (!ready.value) return;
  failure.value = '';
  if (source.value === 'folder') {
    creating.value = true;
    try {
      await makeProject(folder.value.trim());
    } catch (error) {
      failure.value = messageOf(error);
    } finally {
      creating.value = false;
    }
    return;
  }
  let path = cloned.value;
  if (path === '') {
    try {
      const result = await clone.start();
      if (result.path === undefined) return;
      path = result.path;
      cloned.value = path;
      if (result.stopped) return;
    } catch (error) {
      failure.value = messageOf(error);
      return;
    }
  }
  creating.value = true;
  try {
    await makeProject(path);
  } catch (error) {
    failure.value = messageOf(error);
  } finally {
    creating.value = false;
  }
}

/** Cancel stops a clone and goes back to the form; otherwise it closes. */
async function onCancel(): Promise<void> {
  if (cloning.value) await clone.cancel();
  else emit('close');
}

/** The X stops a clone first, then closes. */
async function onClose(): Promise<void> {
  if (cloning.value) await clone.cancel();
  emit('close');
}

function onEnter(event: KeyboardEvent): void {
  if (isImeKeyEvent(event)) return;
  event.preventDefault();
  void create();
}

function onAddressEnter(event: KeyboardEvent): void {
  if (isImeKeyEvent(event)) return;
  event.preventDefault();
  if (ready.value) void create();
  else void clone.recheck();
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const sources = computed(() => [
  { value: 'folder', label: t('projectDetails.newProject.existing') },
  { value: 'clone', label: t('projectDetails.newProject.clone') },
]);

const repository = computed(() => clone.check.value?.repository);
const host = computed(() => repository.value?.host ?? '');

/** What went wrong, newest first: the clone's failure, else the check's. */
const problem = computed<AppProjectCloneFailure | null>(() => {
  if (clone.failure.value !== null) return clone.failure.value;
  return clone.check.value?.status === 'failed' ? (clone.check.value.failure ?? null) : null;
});

function problemText(problem: AppProjectCloneFailure): string {
  const branch = clone.branch.value ?? '';
  switch (problem.reason) {
    case 'access':
      return t('projectDetails.newProject.access', { host: host.value });
    case 'offline':
      return t('projectDetails.newProject.offline', { host: host.value });
    case 'connection_lost':
      return t('projectDetails.newProject.connectionLost', { host: host.value });
    case 'disk_full':
      return t('projectDetails.newProject.diskFull');
    case 'branch_missing':
      return t('projectDetails.newProject.branchMissing', { branch });
    case 'git_missing':
      return t('projectDetails.newProject.gitMissing');
    default:
      return problem.message;
  }
}

const branchCount = computed(() => clone.check.value?.branches.length ?? 0);
const branchOpen = ref(false);
const branchQuery = ref('');
const branchPicker = ref<InstanceType<typeof CreatePicker> | null>(null);
const branchList = ref<InstanceType<typeof BranchSelectList> | null>(null);
const branchGroups = computed<BranchSelectGroup[]>(() => [
  {
    key: 'branches',
    rows: (clone.check.value?.branches ?? [])
      .filter((branch) => matchesBranchQuery(branchQuery.value, branch))
      .map((branch) => ({ key: branch, name: branch, selected: branch === clone.branch.value })),
  },
]);

watch(branchOpen, (isOpen) => {
  if (!isOpen) branchQuery.value = '';
});

function selectBranch(row: BranchSelectRow): void {
  clone.branch.value = row.name;
  branchPicker.value?.close({ focusTrigger: !isMobile.value });
}

const target = computed(() => clone.check.value?.target);
const sentenceGap = computed(() => (locale.value.startsWith('zh') ? '' : ' '));
const existingFolder = computed(() => clone.check.value?.existingFolder);

const progress = computed(() => clone.running.value);
const progressText = computed(() => {
  const state = progress.value;
  if (state === null) return '';
  if (state.phase === 'connecting') return t('projectDetails.newProject.connecting', { host: state.repository.host });
  if (state.phase === 'writing') return t('projectDetails.newProject.writing');
  if (state.receivedBytes === undefined) return t('projectDetails.newProject.downloading');
  return t('projectDetails.newProject.downloadingSize', { size: `${(state.receivedBytes / 1024 ** 2).toFixed(1)} MB` });
});

async function copyCommand(command: string): Promise<void> {
  await copyTextToClipboard(command);
}
</script>

<template>
  <Dialog
    :open="open"
    :title="t('projectDetails.newProject.title')"
    :initial-focus="isMobile ? '.np-folder' : '.np-name input'"
    :close-on-esc="!busy"
    :close-on-overlay="!busy"
    @close="onClose"
  >
    <div ref="form" class="np-form" :class="{ 'is-busy': busy }">
      <p class="np-hint">{{ t('projectDetails.newProject.hint') }}</p>
      <SegmentedControl
        v-model="source"
        class="np-source"
        size="sm"
        :options="sources"
        :disabled="busy || cloned !== ''"
        :aria-label="t('projectDetails.newProject.source')"
      />
      <FormField v-if="source === 'folder'" :label="t('projectDetails.newProject.folder')">
        <button
          v-if="canChoose"
          type="button"
          class="np-folder"
          :class="{ 'is-open': menuOpen }"
          :disabled="picking || busy"
          :data-hint="folder || undefined"
          :aria-description="folder || undefined"
          :aria-label="t('projectDetails.newProject.folder')"
          aria-haspopup="dialog"
          :aria-expanded="menuOpen"
          @click="toggleMenu"
          @keydown="onTriggerKeydown"
        >
          <Icon name="folder-closed" size="sm" />
          <span class="np-path" :class="{ 'is-empty': !folder }">{{ folder ? shownFolder : t('projectDetails.newProject.choose') }}</span>
          <Icon class="np-chev" name="chevron-down" size="sm" />
        </button>
        <Input
          v-else
          v-model="folder"
          :aria-label="t('projectDetails.newProject.folder')"
          :placeholder="t('projectDetails.newProject.folderPlaceholder')"
          @keydown.enter="onEnter"
        />
      </FormField>
      <template v-else>
        <FormField :label="t('projectDetails.newProject.repository')">
          <Input
            v-model="address"
            class="np-address"
            spellcheck="false"
            autocomplete="off"
            :disabled="busy || cloned !== ''"
            :aria-label="t('projectDetails.newProject.repository')"
            :placeholder="t('projectDetails.newProject.repositoryPlaceholder')"
            aria-describedby="np-repo-status"
            @keydown.enter="onAddressEnter"
          />
          <div id="np-repo-status" class="np-status" aria-live="polite">
            <template v-if="problem">
              <div class="np-line is-problem" role="alert">
                <Icon class="np-warn" name="alert-triangle" size="sm" />
                <span>{{ problemText(problem) }}</span>
              </div>
              <div v-if="problem.reason === 'access' && problem.command" class="np-command">
                <code>{{ problem.command }}</code>
                <IconButton
                  size="sm"
                  :label="t('projectDetails.newProject.copyCommand')"
                  :data-hint="t('projectDetails.newProject.copyCommand')"
                  @click="copyCommand(problem.command)"
                >
                  <Icon name="copy" size="sm" />
                </IconButton>
              </div>
              <button
                v-if="!busy && ['access', 'offline', 'connection_lost', 'failed'].includes(problem.reason)"
                type="button"
                class="np-link"
                @click="clone.recheck()"
              >{{ t('projectDetails.newProject.checkAgain') }}</button>
            </template>
            <div v-else-if="clone.checking.value" class="np-line">
              <Spinner size="xs" />
              <span>{{ t('projectDetails.newProject.checking') }}</span>
            </div>
            <div v-else-if="clone.check.value?.status === 'invalid'" class="np-line is-problem">
              <Icon class="np-warn" name="alert-triangle" size="sm" />
              <span>{{ t('projectDetails.newProject.invalid') }}</span>
            </div>
            <div v-else-if="clone.check.value?.status === 'found'" class="np-line">
              <Icon class="np-ok" name="check" size="sm" />
              <span class="np-grow">{{ t('projectDetails.newProject.found', { host }) }}</span>
              <CreatePicker
                v-if="clone.branch.value && branchCount > 1 && !busy && cloned === ''"
                ref="branchPicker"
                v-model:open="branchOpen"
                class="np-branch"
                data-clone-branch
                in-dialog
                popup="dialog"
                chip-class="np-branch-chip"
                panel-class="wsb-panel"
                :panel-width="320"
                :label="t('projectDetails.newProject.branch', { branch: clone.branch.value })"
                :panel-label="t('projectDetails.newProject.branchMenu')"
                @panel-keydown="branchList?.onPanelKeydown($event)"
              >
                <template #chip>{{ t('projectDetails.newProject.branch', { branch: clone.branch.value }) }}</template>
                <BranchSelectList
                  ref="branchList"
                  v-model:query="branchQuery"
                  :groups="branchGroups"
                  :label="t('projectDetails.newProject.branchMenu')"
                  :placeholder="t('worktreeCreate.branch.searchPlaceholder')"
                  :empty-text="t('worktreeCreate.branch.empty')"
                  @select="selectBranch"
                />
              </CreatePicker>
              <span v-else-if="clone.branch.value" class="np-branch-text">{{ t('projectDetails.newProject.branch', { branch: clone.branch.value }) }}</span>
            </div>
          </div>
        </FormField>
        <FormField :label="t('projectDetails.newProject.saveIn')">
          <button
            v-if="onPickWorkspaceFolder"
            type="button"
            class="np-folder np-parent"
            :disabled="picking || busy || cloned !== ''"
            :data-hint="parent || undefined"
            :aria-label="t('projectDetails.newProject.saveIn')"
            @click="pickParent"
          >
            <Icon name="folder-closed" size="sm" />
            <span class="np-path" :class="{ 'is-empty': !parent }">{{ parent ? shown(parent) : t('projectDetails.newProject.choose') }}</span>
            <Icon class="np-chev" name="chevron-down" size="sm" />
          </button>
          <Input
            v-else
            v-model="parent"
            :disabled="busy || cloned !== ''"
            :aria-label="t('projectDetails.newProject.saveIn')"
            :placeholder="t('projectDetails.newProject.folderPlaceholder')"
          />
          <div class="np-status">
            <div v-if="cloned" class="np-line">
              <Icon class="np-ok" name="check" size="sm" />
              <span>{{ t('projectDetails.newProject.cloned', { path: shown(cloned) }) }}</span>
            </div>
            <template v-else>
              <div v-if="existingFolder" class="np-line">
                <Icon name="folder-closed" size="sm" />
                <span>
                  {{ t('projectDetails.newProject.alreadyHere', { path: shown(existingFolder) }) }}{{ sentenceGap }}<button v-if="!busy" type="button" class="np-link" @click="useExisting(existingFolder)">{{ t('projectDetails.newProject.useFolder') }}</button>
                </span>
              </div>
              <template v-if="target && clone.check.value?.status === 'found'">
                <div v-if="existingFolder" class="np-line is-quiet">
                  <span>{{ t('projectDetails.newProject.secondCopy', { name: target.name }) }}</span>
                </div>
                <template v-else>
                  <div v-if="target.renamed && repository" class="np-line is-quiet">
                    <span>{{ t('projectDetails.newProject.nameTaken', { name: repository.name }) }}</span>
                  </div>
                  <div class="np-line is-quiet np-target" :data-hint="target.path">
                    <span class="np-target-label">{{ t('projectDetails.newProject.newFolder') }}</span>
                    <MiddleName class="np-target-path" :name="shown(target.path)" />
                  </div>
                </template>
              </template>
            </template>
          </div>
        </FormField>
      </template>
      <FormField :label="t('projectDetails.newProject.name')">
        <Input
          v-model="name"
          class="np-name"
          :disabled="busy"
          :aria-label="t('projectDetails.newProject.name')"
          :placeholder="t('projectDetails.newProject.name')"
          @keydown.enter="onEnter"
        />
      </FormField>
      <div v-if="progress" class="np-progress">
        <div class="np-progress-head">
          <span class="np-grow">{{ progressText }}</span>
          <span class="np-percent">{{ Math.floor(progress.percent) }}%</span>
        </div>
        <ProgressBar class="np-bar" :value="progress.percent / 100" :label="t('projectDetails.newProject.cloning')" />
      </div>
      <p v-if="failure" class="np-error" role="alert">{{ failure }}</p>
    </div>
    <ProjectFolderMenu
      ref="menu"
      :current="folder"
      :label="t('projectDetails.newProject.folder')"
      :can-add="onPickWorkspaceFolder !== undefined"
      match-width
      @choose="choose"
      @add="pick"
    />
    <template #foot>
      <Button variant="secondary" :disabled="clone.stopping.value" @click="onCancel">{{ t('projectDetails.newProject.cancel') }}</Button>
      <Button :disabled="!ready && !busy" :loading="busy" @click="create">{{ t('projectDetails.newProject.create') }}</Button>
    </template>
  </Dialog>
</template>

<style scoped>
.np-form { display: flex; flex-direction: column; gap: 16px; }
.np-form :deep(.ui-field__label) { line-height: var(--leading-tight); }
.np-source { align-self: flex-start; }
.np-folder {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 38px;
  padding: 0 12px;
  border: var(--p-hairline) solid var(--color-line-strong);
  border-radius: var(--radius-md);
  background: var(--color-surface-overlay);
  box-shadow: var(--shadow-xs);
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-base);
  text-align: left;
  cursor: pointer;
}
.np-folder:disabled { cursor: default; opacity: 0.6; }
.np-folder.is-open { border-color: var(--color-accent); }
.np-folder:focus-visible { outline: none; border-color: var(--color-accent); box-shadow: var(--p-focus-ring); }
.np-folder > svg { flex: none; color: var(--color-text-muted); }
.np-path { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.np-path.is-empty { color: var(--color-text-faint); }
.np-chev { flex: none; color: var(--color-text-muted); transition: transform var(--duration-base) var(--ease-out); }
.np-folder.is-open .np-chev { transform: rotate(180deg); }
.np-hint { margin: 0; font-size: var(--text-sm); line-height: 19px; color: var(--color-text-muted); }
.np-error { margin: 0; font-size: var(--text-sm); color: var(--color-danger); overflow-wrap: anywhere; }
.np-status { display: flex; flex-direction: column; gap: 6px; margin-top: 6px; }
.np-status:empty { display: none; }
.np-line {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  min-height: 20px;
  font-size: var(--text-sm);
  line-height: 19px;
  color: var(--color-text-muted);
  overflow-wrap: anywhere;
}
.np-line > svg, .np-line > .ui-spinner { flex: none; margin-top: 2px; }
.np-line.is-problem { color: var(--color-text); }
.np-line.is-quiet { color: var(--color-text-faint); }
.np-ok { color: var(--color-success); }
.np-warn { color: var(--color-warning); }
.np-grow { flex: 1; min-width: 0; }
.np-branch, .np-branch-text { flex: none; margin-left: auto; }
.np-branch { min-width: 0; }
.np-branch :deep(.np-branch-chip) {
  gap: 2px;
  height: auto;
  margin: 0;
  padding: 0;
  border-radius: 2px;
  background: none;
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  line-height: 19px;
}
.np-branch :deep(.np-branch-chip):hover, .np-branch :deep(.np-branch-chip.open) { color: var(--color-text); }
.np-branch :deep(.np-branch-chip:focus-visible) { box-shadow: none; outline: 2px solid var(--color-accent); outline-offset: 2px; }
.np-target { white-space: nowrap; }
.np-target-label { flex: none; }
.np-target-path { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; }
.np-command {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 4px 2px 10px;
  border-radius: var(--radius-sm);
  background: var(--color-surface-sunken);
  font-size: var(--text-sm);
}
.np-command code { flex: 1; min-width: 0; font-family: var(--font-mono); overflow-wrap: anywhere; }
.np-link {
  padding: 0;
  border: 0;
  background: none;
  color: var(--color-accent);
  font: inherit;
  font-size: var(--text-sm);
  cursor: pointer;
  align-self: flex-start;
}
.np-link:hover { text-decoration: underline; }
.np-progress { display: flex; flex-direction: column; gap: 6px; }
.np-progress-head { display: flex; gap: 8px; font-size: var(--text-sm); color: var(--color-text-muted); }
.np-percent { flex: none; font-variant-numeric: tabular-nums; color: var(--color-text); }
.np-bar { border-radius: var(--radius-full); }
</style>
