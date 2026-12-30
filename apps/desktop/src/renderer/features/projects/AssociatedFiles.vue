<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectFile, AppProjectFileSearchHit } from '../../core/api';
import { projectsStore } from '../../client/stores';
import { Icon, IconButton } from '../../ui';
import type { FilesKind, FilesView } from './detailsView';
import ProjectEmpty from './empty/ProjectEmpty.vue';
import FileCollection from './FileCollection.vue';
import { foldersFirst, itemOfEntry, itemOfHit, joinPath, nameMatches, OUTCOME_FILE_ID_PREFIX, pathParts, type FileItem } from './fileItems';
import FilesDropNote from './FilesDropNote.vue';
import FilesViewSwitch from './FilesViewSwitch.vue';
import MoreMenu, { type MoreMenuItem } from './MoreMenu.vue';
import { canShowOnDisk, showOnDisk } from './showOnDisk';
import { useDropZone } from './useDropZone';
import type { AddKind } from './useFileAdding';
import { showOnDiskKey, useFileMenus } from './useFileMenus';
import { projectActions } from '../../client/composables/projectActions';

export interface FolderPlace {
  readonly fileId: string;
  readonly path: string;
}

const SEARCH_DELAY_MS = 150;
/** Same reach as the server's search of Associated Files. */
const MADE_SEARCH_DEPTH = 6;
const MADE_SEARCH_FOLDERS = 2000;
const MADE_SEARCH_LIMIT = 200;
const SKIPPED_FOLDERS: ReadonlySet<string> = new Set(['.git', 'node_modules']);

const props = withDefaults(
  defineProps<{
    projectId: string;
    files: AppProjectFile[];
    added: readonly FileItem[];
    made: readonly FileItem[];
    /** What the old outputs/ folder of the project still holds. */
    others?: readonly FileItem[];
    kind: FilesKind;
    view: FilesView;
    folder?: FolderPlace;
    previewMedia?: (item: FileItem, items: readonly FileItem[]) => boolean;
  }>(),
  { folder: undefined, others: () => [] },
);

const emit = defineEmits<{
  'update:view': [view: FilesView];
  open: [target: { fileId: string; path?: string }];
  showAll: [kind: FilesKind];
  openFolder: [place: FolderPlace];
  openThread: [threadId: string];
  back: [];
  locate: [fileId: string];
  remove: [fileId: string];
  keep: [item: FileItem];
  mention: [item: FileItem];
  add: [kind: AddKind];
  dropItems: [event: DragEvent];
}>();

const { t } = useI18n();
const { addMenu, menuOf, openItem, onItemMenu } = useFileMenus({
  open: (target) => emit('open', target),
  openFolder: (place) => emit('openFolder', place),
  openThread: (threadId) => emit('openThread', threadId),
  locate: (fileId) => emit('locate', fileId),
  remove: (fileId) => emit('remove', fileId),
  keep: (item) => emit('keep', item),
  mention: (item) => emit('mention', item),
});
const { dropping, dropListeners } = useDropZone(
  (event) => emit('dropItems', event),
  () => props.kind === 'files' || props.folder !== undefined,
);

const query = ref('');
const searchInput = ref<HTMLInputElement | null>(null);
const searching = computed(() => query.value.trim() !== '');
const top = computed(() => (props.kind === 'made' ? props.made : props.added));
const tabs = computed(() => [
  { id: 'files' as const, label: t('projectDetails.files.title'), count: props.added.length },
  { id: 'made' as const, label: t('projectDetails.files.madeByThreads'), count: props.made.length + props.others.length },
]);

const inMade = computed(() => /^(?:outcome|output):/.test(props.folder?.fileId ?? ''));
const inOutcome = computed(() =>
  props.folder === undefined ? props.kind === 'made' : props.folder.fileId.startsWith(OUTCOME_FILE_ID_PREFIX),
);
const madeScope = computed(() => (props.folder === undefined ? props.kind === 'made' : inMade.value));
/** What this page lists: the folder's entries, or the tab's items with those of outputs/. */
const listed = computed(() => (props.folder === undefined ? top.value.length + others.value.length : entries.value.length));
const others = computed(() => (props.kind === 'made' && props.folder === undefined ? props.others : []));
const rootFile = computed(() => props.files.find((file) => file.id === props.folder?.fileId));

const entries = ref<FileItem[]>([]);
const folderState = ref<'loading' | 'ready' | 'failed'>('loading');
let folderRequest: AbortController | undefined;

async function loadFolder(): Promise<void> {
  folderRequest?.abort();
  const place = props.folder;
  if (place === undefined) return;
  const { signal } = (folderRequest = new AbortController());
  folderState.value = 'loading';
  entries.value = [];
  try {
    const path = place.path === '' ? undefined : place.path;
    const found = await projectActions().loadFolder(props.projectId, place.fileId, path);
    if (signal.aborted) return;
    entries.value = foldersFirst(found.map((entry) => itemOfEntry(place.fileId, rootFile.value, entry)));
    folderState.value = 'ready';
  } catch {
    if (!signal.aborted) folderState.value = 'failed';
  }
}
watch(
  [
    () => props.kind,
    () => props.folder?.fileId,
    () => props.folder?.path,
    () => props.projectId,
    () => rootFile.value?.path,
  ],
  () => {
    query.value = '';
    void loadFolder();
  },
  { immediate: true },
);

const inside = ref<FileItem[]>([]);
const searchState = ref<'loading' | 'ready' | 'failed'>('ready');
let searchTimer: ReturnType<typeof setTimeout> | undefined;
let searchRequest: AbortController | undefined;

/** The server searches Associated Files only, so folders made by threads are walked here. */
async function searchMade(text: string, signal: AbortSignal): Promise<AppProjectFileSearchHit[]> {
  const hits: AppProjectFileSearchHit[] = [];
  let level = [...props.made, ...props.others]
    .filter((item) => item.kind === 'folder' && props.files.some((file) => file.id === item.fileId))
    .map((item) => ({ fileId: item.fileId, path: undefined as string | undefined }));
  let visited = 0;
  for (let depth = 1; depth <= MADE_SEARCH_DEPTH && level.length > 0; depth += 1) {
    const next: typeof level = [];
    for (const folder of level) {
      if (signal.aborted || visited >= MADE_SEARCH_FOLDERS) return hits;
      visited += 1;
      const entries = await projectActions().loadFolder(props.projectId, folder.fileId, folder.path).catch(() => []);
      for (const entry of entries) {
        if (nameMatches(entry.name, text)) {
          hits.push({ fileId: folder.fileId, path: entry.path, name: entry.name, isDirectory: entry.isDirectory, size: entry.size, updatedAt: entry.updatedAt });
          if (hits.length >= MADE_SEARCH_LIMIT) return hits;
        }
        if (entry.isDirectory && !SKIPPED_FOLDERS.has(entry.name)) next.push({ fileId: folder.fileId, path: entry.path });
      }
    }
    level = next;
  }
  return hits;
}

async function searchInside(text: string): Promise<void> {
  const { signal } = (searchRequest = new AbortController());
  try {
    const hits = madeScope.value ? await searchMade(text, signal) : await projectActions().searchFiles(props.projectId, text);
    if (signal.aborted) return;
    inside.value = hits
      .filter((hit) => hit.path !== undefined && hit.path !== '')
      .map((hit) => itemOfHit(hit, props.files.find((file) => file.id === hit.fileId)));
    searchState.value = 'ready';
  } catch {
    if (!signal.aborted) searchState.value = 'failed';
  }
}
watch(
  () => query.value.trim(),
  (text) => {
    clearTimeout(searchTimer);
    searchRequest?.abort();
    inside.value = [];
    searchState.value = 'loading';
    if (text === '') {
      searchState.value = 'ready';
      return;
    }
    searchTimer = setTimeout(() => void searchInside(text), SEARCH_DELAY_MS);
  },
);

const results = computed(() => [
  ...top.value.filter((item) => nameMatches(item.name, query.value)),
  ...others.value.filter((item) => nameMatches(item.name, query.value)),
  ...inside.value,
]);

onBeforeUnmount(() => {
  clearTimeout(searchTimer);
  folderRequest?.abort();
  searchRequest?.abort();
});

const items = computed(() => {
  if (searching.value) return results.value;
  return props.folder === undefined ? top.value : entries.value;
});
const failure = computed(() => {
  if (searching.value) return searchState.value === 'failed' ? t('projectDetails.files.searchFailed') : '';
  return props.folder !== undefined && folderState.value === 'failed' ? t('projectDetails.files.loadFailed') : '';
});
const empty = computed(() => {
  if (failure.value !== '' || items.value.length > 0) return undefined;
  if (searching.value) return searchState.value === 'ready' ? 'files-search' : undefined;
  if (props.folder === undefined) return others.value.length > 0 ? undefined : props.kind;
  return folderState.value === 'ready' ? 'folder' : undefined;
});
const emptyAction = computed(() => {
  if (empty.value !== 'folder') return undefined;
  return canShowOnDisk() ? t(showOnDiskKey()) : false;
});

function actOnEmpty(): void {
  if (empty.value === 'files-search') {
    query.value = '';
    searchInput.value?.focus();
  } else if (rootFile.value !== undefined) void showOnDisk(joinPath(rootFile.value.path, props.folder?.path ?? ''));
}

interface Crumb {
  readonly name: string;
  readonly path: string;
}
const crumbs = computed<Crumb[]>(() => {
  if (props.folder === undefined) return [];
  const parts = pathParts(props.folder.path);
  return [
    { name: rootFile.value?.name ?? '', path: '' },
    ...parts.map((name, index) => ({ name, path: parts.slice(0, index + 1).join('/') })),
  ];
});
const hiddenCrumbs = computed(() => (crumbs.value.length > 2 ? crumbs.value.slice(0, -2) : []));
const shownCrumbs = computed(() => crumbs.value.slice(hiddenCrumbs.value.length));
const crumbMenu = computed<MoreMenuItem[]>(() =>
  hiddenCrumbs.value.map((crumb) => ({ id: crumb.path, icon: 'folder-closed', label: crumb.name })),
);

function goTo(path: string): void {
  if (props.folder) emit('openFolder', { fileId: props.folder.fileId, path });
}

function onSearchEscape(event: KeyboardEvent): void {
  if (query.value === '') return;
  event.stopPropagation();
  query.value = '';
}

function onOpen(item: FileItem): void {
  if (inOutcome.value && props.previewMedia?.(item, items.value)) return;
  openItem(item);
}
</script>

<template>
  <div class="files is-page" v-on="dropListeners">
    <div class="files-top">
      <IconButton size="sm" :label="t('projectDetails.files.back')" :tooltip="t('projectDetails.files.back')" @click="emit('back')">
        <Icon name="arrow-left" size="md" />
      </IconButton>
      <div v-if="folder === undefined" class="files-tabs" role="group" :aria-label="t('projectDetails.files.title')">
        <button
          v-for="tab in tabs"
          :key="tab.id"
          type="button"
          class="files-tab"
          :aria-pressed="kind === tab.id"
          @click="emit('showAll', tab.id)"
        >
          {{ tab.label }}<span class="files-tab-count">{{ tab.count }}</span>
        </button>
      </div>
      <nav v-else class="files-crumbs" :aria-label="t('projectDetails.files.title')">
        <button type="button" class="is-fixed" @click="emit('showAll', inMade ? 'made' : 'files')">
          {{ t(`projectDetails.files.${inMade ? 'madeByThreads' : 'title'}`) }}
        </button>
        <template v-if="hiddenCrumbs.length > 0">
          <i>/</i>
          <MoreMenu class="files-hidden" :items="crumbMenu" :label="t('projectDetails.files.moreFolders')" @select="goTo">…</MoreMenu>
        </template>
        <template v-for="(crumb, index) in shownCrumbs" :key="crumb.path">
          <i>/</i>
          <b v-if="index === shownCrumbs.length - 1" aria-current="page" :data-hint="crumb.name">{{ crumb.name }}</b>
          <button v-else type="button" :data-hint="crumb.name" @click="goTo(crumb.path)">{{ crumb.name }}</button>
        </template>
      </nav>
    </div>
    <div class="files-bar">
      <label class="files-search">
        <Icon name="search" size="sm" />
        <input
          ref="searchInput"
          v-model="query"
          type="text"
          spellcheck="false"
          autocomplete="off"
          :placeholder="t('projectDetails.files.search', listed)"
          :aria-label="t(`projectDetails.files.${kind === 'made' ? 'searchMadeLabel' : 'searchLabel'}`)"
          @keydown.esc="onSearchEscape"
        />
      </label>
      <FilesViewSwitch :view="view" @change="emit('update:view', $event)" />
      <MoreMenu
        v-if="folder === undefined && kind === 'files'"
        icon="tower-add-file"
        large
        :items="addMenu"
        :label="t('projectDetails.files.add.label')"
        @select="emit('add', $event as AddKind)"
      />
    </div>

    <div class="files-body" :aria-busy="folder !== undefined && folderState === 'loading'">
      <div v-if="searching && results.length > 0" class="files-results" role="status">
        {{ t('projectDetails.files.results', results.length) }}
      </div>
      <FileCollection
        v-if="items.length > 0"
        full
        :project-id="projectId"
        :items="items"
        :view="view"
        :menu-of="menuOf"
        :query="searching ? query : undefined"
        @open="onOpen"
        @locate="emit('locate', $event)"
        @menu="onItemMenu"
      />
      <template v-if="!searching && others.length > 0">
        <h3 class="files-others">{{ t('projectDetails.files.otherOutputs') }}</h3>
        <FileCollection
          full
          :project-id="projectId"
          :items="others"
          :view="view"
          :menu-of="menuOf"
          @open="openItem"
          @locate="emit('locate', $event)"
          @menu="onItemMenu"
        />
      </template>
      <ProjectEmpty
        v-if="empty"
        :key="empty"
        size="lg"
        :kind="empty"
        :query="query.trim()"
        :action="emptyAction"
        @act="actOnEmpty"
      >
        <template v-if="empty === 'files'" #action="{ label }">
          <MoreMenu class="files-first" :text="label" :label="label" :items="addMenu" @select="emit('add', $event as AddKind)" />
        </template>
      </ProjectEmpty>
      <p v-if="failure" class="dt-empty files-notice" role="status">{{ failure }}</p>
    </div>

    <FilesDropNote v-if="dropping" class="files-page-drop" />
  </div>
</template>

<style scoped src="./details-common.css"></style>
<style scoped>
.files { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; font-size: var(--text-sm); }
.files-top {
  flex: none;
  display: flex;
  align-items: center;
  gap: 2px;
  height: 44px;
  padding: 0 12px 0 10px;
  border-bottom: var(--p-hairline) solid var(--color-line);
  user-select: none;
}
.files-crumbs {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--text-base);
  line-height: var(--leading-normal);
  white-space: nowrap;
}
.files-crumbs > :is(button, b) { min-width: 28px; padding: 3px 0; overflow: hidden; text-overflow: ellipsis; font-weight: var(--weight-medium); }
.files-crumbs > button { border: 0; background: none; font: inherit; font-weight: var(--weight-regular); color: var(--color-text-muted); cursor: pointer; }
.files-crumbs > button:hover { color: var(--color-text); }
.files-crumbs > button:focus-visible { outline: 2px solid var(--color-accent); outline-offset: -1px; border-radius: 4px; }
.files-crumbs > .is-fixed { flex: none; min-width: 0; }
.files-crumbs > i { flex: none; font-style: normal; color: var(--color-text-faint); }
.files-crumbs .files-hidden :deep(.more-menu-trigger) { width: auto; padding: 0 2px; font-size: var(--text-base); }

.files-tabs { flex: 1; min-width: 0; display: flex; gap: 2px; }
.files-tab {
  flex: 0 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 8px;
  overflow: hidden;
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--color-text-muted);
  font: inherit;
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.files-tab:is(:hover, [aria-pressed='true']) { color: var(--color-text); }
.files-tab:focus-visible { outline: 2px solid var(--color-accent); outline-offset: -1px; }
.files-tab-count { color: var(--color-text-muted); font-size: var(--text-sm); font-weight: var(--weight-regular); font-variant-numeric: tabular-nums; }

.files-bar { flex: none; display: flex; align-items: center; gap: 6px; padding: 10px 12px 6px; }
.files-search {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 0 8px;
  border-radius: var(--radius-md);
  background: var(--color-fill-1);
  color: var(--color-text-muted);
}
.files-search:focus-within { background: var(--color-fill-2); }
.files-search input {
  flex: 1;
  min-width: 0;
  padding: 0;
  border: 0;
  outline: 0;
  background: none;
  color: var(--color-text);
  font: inherit;
}
.files-search input::placeholder { color: var(--color-text-muted); opacity: 1; }

.files-body { flex: 1; min-height: 0; overflow: hidden auto; padding: 4px 20px 16px; scrollbar-width: none; }
.files-results { margin: 2px 0; color: var(--color-text-muted); font-size: var(--text-xs); line-height: 20px; }
.files-notice { padding: 12px 0; }
.files-page-drop { top: 92px; }
.files-first { margin-top: 14px; }
.files-first :deep(.more-menu-text) { height: 28px; padding: 0 12px; border-radius: var(--radius-md); background: var(--color-fill-1); }
.files-first :deep(.more-menu-text:hover) { background: var(--color-fill-2); text-decoration: none; }
.files-others { margin: 16px 0 6px; font-size: var(--text-xs); font-weight: var(--weight-section-label); color: var(--color-text-muted); }
</style>
