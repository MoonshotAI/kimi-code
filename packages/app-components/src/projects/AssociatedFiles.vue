<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectFile, AppProjectOutput } from '@moonshot-ai/app-core/api';
import { copyTextToClipboard, isMacosDesktop } from '@moonshot-ai/app-core/lib';
import { projectsStore } from '@moonshot-ai/app-client/stores';
import { Icon, IconButton } from '@moonshot-ai/app-ui';
import {
  foldersFirst,
  itemOfEntry,
  itemOfFile,
  itemOfHit,
  itemOfOutput,
  nameMatches,
  newestFirst,
  pathParts,
  type FileItem,
} from './fileItems';
import FileRow from './FileRow.vue';
import FileTile from './FileTile.vue';
import MoreMenu, { type MoreMenuItem } from './MoreMenu.vue';
import { canShowOnDisk, showOnDisk } from './showOnDisk';
import type { AddKind } from './useFileAdding';

export interface FolderPlace {
  readonly fileId: string;
  readonly path: string;
}

const LIST_ROWS = 5;
const TILE_MIN = 112;
const TILE_GAP = 12;
const SEARCH_DELAY_MS = 150;

const props = withDefaults(
  defineProps<{
    projectId: string;
    files: AppProjectFile[];
    outputs: AppProjectOutput[];
    outputsDir?: string;
    view: 'list' | 'gallery';
    mode: 'summary' | 'all' | 'folder';
    folder?: FolderPlace;
  }>(),
  { outputsDir: undefined, folder: undefined },
);

const emit = defineEmits<{
  'update:view': [view: 'list' | 'gallery'];
  open: [target: { fileId: string; path?: string }];
  showAll: [];
  openFolder: [place: FolderPlace];
  back: [];
  locate: [fileId: string];
  remove: [fileId: string];
  add: [kind: AddKind];
  dropItems: [event: DragEvent];
}>();

const { t } = useI18n();
const bodyId = useId();

const root = ref<HTMLElement | null>(null);
const folded = ref(false);
const perRow = ref(4);
const query = ref('');

const mine = computed(() => foldersFirst(newestFirst(props.files.map(itemOfFile))));
const made = computed(() => newestFirst(props.outputs.map((o) => itemOfOutput(o, props.outputsDir))));
const total = computed(() => mine.value.length + made.value.length);
const searching = computed(() => props.mode !== 'summary' && query.value.trim() !== '');

const limit = computed(() => (props.view === 'gallery' ? perRow.value * 2 : LIST_ROWS));
const cutOff = computed(() => mine.value.length > limit.value || made.value.length > limit.value);

let sizes: ResizeObserver | undefined;
function measure(): void {
  const width = root.value?.clientWidth ?? 0;
  if (width > 0) perRow.value = Math.max(1, Math.floor((width - 32 + TILE_GAP) / (TILE_MIN + TILE_GAP)));
}
watch(root, (el) => {
  sizes?.disconnect();
  measure();
  if (el && typeof ResizeObserver !== 'undefined') {
    sizes = new ResizeObserver(measure);
    sizes.observe(el);
  }
});
onMounted(measure);

const rootFile = computed(() => props.files.find((file) => file.id === props.folder?.fileId));

const entries = ref<FileItem[]>([]);
const folderState = ref<'loading' | 'ready' | 'failed'>('loading');
let folderRequest: AbortController | undefined;

async function loadFolder(): Promise<void> {
  folderRequest?.abort();
  const place = props.mode === 'folder' ? props.folder : undefined;
  if (place === undefined) return;
  const { signal } = (folderRequest = new AbortController());
  folderState.value = 'loading';
  entries.value = [];
  try {
    const path = place.path === '' ? undefined : place.path;
    const found = await projectsStore().loadFolder(props.projectId, place.fileId, path);
    if (signal.aborted) return;
    entries.value = foldersFirst(found.map((entry) => itemOfEntry(place.fileId, rootFile.value, entry)));
    folderState.value = 'ready';
  } catch {
    if (!signal.aborted) folderState.value = 'failed';
  }
}
watch(
  [
    () => props.mode,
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

async function searchInside(text: string): Promise<void> {
  const { signal } = (searchRequest = new AbortController());
  try {
    const hits = await projectsStore().searchFiles(props.projectId, text);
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
    searchState.value = text === '' ? 'ready' : 'loading';
    if (text !== '') searchTimer = setTimeout(() => void searchInside(text), SEARCH_DELAY_MS);
  },
);

const results = computed(() => [
  ...[...mine.value, ...made.value].filter((item) => nameMatches(item.name, query.value)),
  ...inside.value,
]);

onBeforeUnmount(() => {
  sizes?.disconnect();
  clearTimeout(searchTimer);
  folderRequest?.abort();
  searchRequest?.abort();
});

interface Group {
  readonly id: string;
  readonly label?: string;
  readonly items: readonly FileItem[];
}

const groups = computed<Group[]>(() => {
  if (searching.value) {
    return results.value.length === 0
      ? []
      : [{ id: 'results', label: t('projectDetails.files.results', results.value.length), items: results.value }];
  }
  if (props.mode === 'folder') return entries.value.length === 0 ? [] : [{ id: 'folder', items: entries.value }];
  const cut = (items: readonly FileItem[]): readonly FileItem[] =>
    props.mode === 'summary' ? items.slice(0, limit.value) : items;
  return [
    { id: 'mine', items: cut(mine.value) },
    { id: 'made', label: t('projectDetails.files.madeByThreads'), items: cut(made.value) },
  ].filter((group) => group.items.length > 0);
});

const notice = computed(() => {
  if (searching.value) {
    if (searchState.value === 'failed') return t('projectDetails.files.searchFailed');
    if (searchState.value === 'loading' || results.value.length > 0) return '';
    return t('projectDetails.files.noResults', { query: query.value.trim() });
  }
  if (props.mode === 'folder') {
    if (folderState.value === 'failed') return t('projectDetails.files.loadFailed');
    return folderState.value === 'ready' && entries.value.length === 0 ? t('projectDetails.files.emptyFolder') : '';
  }
  return total.value === 0 ? t('projectDetails.files.empty') : '';
});

interface Crumb {
  readonly name: string;
  readonly path: string;
}
const crumbs = computed<Crumb[]>(() => {
  if (props.mode !== 'folder' || props.folder === undefined) return [];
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

const addMenu = computed<MoreMenuItem[]>(() => [
  { id: 'files', icon: 'file-text', label: t('projectDetails.files.add.files') },
  { id: 'folder', icon: 'folder-closed', label: t('projectDetails.files.add.folder') },
  { id: 'link', icon: 'link', label: t('projectDetails.files.add.link') },
  { id: 'text', icon: 'typography', label: t('projectDetails.files.add.text') },
]);

function menuOf(item: FileItem): MoreMenuItem[] {
  const list: MoreMenuItem[] = [];
  if (item.missing) list.push({ id: 'locate', icon: 'search', label: t('projectDetails.files.locate') });
  else {
    const icon = { link: 'browser', folder: 'folder', file: 'file-text', text: 'file-text' }[item.kind];
    list.push({ id: 'open', icon, label: t('projectDetails.files.open') });
    if (item.kind === 'link') list.push({ id: 'copy', icon: 'copy', label: t('projectDetails.files.copyLink') });
    else if (item.kind !== 'text' && item.target !== undefined && canShowOnDisk()) {
      const label = isMacosDesktop ? 'showInFinder' : 'showInFolder';
      list.push({ id: 'show', icon: 'folder-jump', label: t(`projectDetails.files.${label}`) });
    }
  }
  if (item.made) {
    list.push({ id: 'remove', icon: 'trash', label: t('projectDetails.files.delete'), danger: true, separated: true });
  } else if (item.top) {
    list.push({ id: 'remove', icon: 'close', label: t('projectDetails.files.remove'), separated: true });
  }
  return list;
}

function openItem(item: FileItem): void {
  if (item.missing) emit('locate', item.fileId);
  else if (item.kind === 'folder') emit('openFolder', { fileId: item.fileId, path: item.path ?? '' });
  else emit('open', { fileId: item.fileId, ...(item.path === undefined ? {} : { path: item.path }) });
}

function onItemMenu(item: FileItem, id: string): void {
  if (id === 'open') openItem(item);
  else if (id === 'locate') emit('locate', item.fileId);
  else if (id === 'remove') emit('remove', item.fileId);
  else if (id === 'copy') void copyTextToClipboard(item.target ?? '');
  else if (id === 'show') void showOnDisk(item.target ?? '');
}

const dragDepth = ref(0);
const dropping = computed(() => dragDepth.value > 0);

function onDragEnter(event: DragEvent): void {
  if (!event.dataTransfer?.types.some((type) => type === 'Files' || type === 'text/uri-list' || type === 'text/plain')) return;
  event.preventDefault();
  dragDepth.value += 1;
}
function onDragOver(event: DragEvent): void {
  if (!dropping.value) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
}
function onDragLeave(): void {
  dragDepth.value = Math.max(0, dragDepth.value - 1);
}
function onDrop(event: DragEvent): void {
  if (!dropping.value) return;
  event.preventDefault();
  event.stopPropagation();
  dragDepth.value = 0;
  emit('dropItems', event);
}

const DRAG_END_EVENTS = ['dragend', 'pointermove'] as const;
function endDrag(): void {
  dragDepth.value = 0;
}
watch(dropping, (now, _before, onCleanup) => {
  if (!now) return;
  for (const type of DRAG_END_EVENTS) document.addEventListener(type, endDrag, true);
  onCleanup(() => {
    for (const type of DRAG_END_EVENTS) document.removeEventListener(type, endDrag, true);
  });
});

function onSearchEscape(event: KeyboardEvent): void {
  if (query.value === '') return;
  event.stopPropagation();
  query.value = '';
}
</script>

<template>
  <component
    :is="mode === 'summary' ? 'section' : 'div'"
    class="files"
    :class="mode === 'summary' ? 'dt-section' : 'is-page'"
    @dragenter="onDragEnter"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <div v-if="mode === 'summary'" class="dt-head">
      <h3 class="dt-title files-title">
        <button type="button" class="files-fold" :aria-expanded="!folded" :aria-controls="bodyId" @click="folded = !folded">
          {{ t('projectDetails.files.title') }}
          <span v-if="total > 0" class="files-total">{{ total }}</span>
          <Icon class="files-chevron" :class="{ 'is-open': !folded }" name="chevron-right" size="sm" />
        </button>
      </h3>
      <span v-if="total > 0 && !folded" class="files-views" role="group" :aria-label="t('projectDetails.files.view')">
        <IconButton
          v-for="option in (['list', 'gallery'] as const)"
          :key="option"
          class="dt-icon files-view"
          size="sm"
          :label="t(`projectDetails.files.${option}`)"
          :title="t(`projectDetails.files.${option}`)"
          :pressed="view === option"
          @click="emit('update:view', option)"
        >
          <Icon :name="option === 'list' ? 'list' : 'layout-grid'" size="sm" />
        </IconButton>
      </span>
      <MoreMenu
        class="dt-icon files-add"
        icon="plus"
        :items="addMenu"
        :label="t('projectDetails.files.add.label')"
        @select="emit('add', $event as AddKind)"
      />
    </div>

    <template v-else>
      <div class="files-top">
        <IconButton size="sm" :label="t('projectDetails.files.back')" :title="t('projectDetails.files.back')" @click="emit('back')">
          <Icon name="arrow-left" size="md" />
        </IconButton>
        <nav class="files-crumbs" :aria-label="t('projectDetails.files.title')">
          <b v-if="mode === 'all'">{{ t('projectDetails.files.title') }}</b>
          <template v-else>
            <button type="button" class="is-fixed" @click="emit('showAll')">{{ t('projectDetails.files.title') }}</button>
            <template v-if="hiddenCrumbs.length > 0">
              <i>/</i>
              <MoreMenu class="files-hidden" :items="crumbMenu" :label="t('projectDetails.files.moreFolders')" @select="goTo">…</MoreMenu>
            </template>
            <template v-for="(crumb, index) in shownCrumbs" :key="crumb.path">
              <i>/</i>
              <b v-if="index === shownCrumbs.length - 1" aria-current="page" :title="crumb.name">{{ crumb.name }}</b>
              <button v-else type="button" :title="crumb.name" @click="goTo(crumb.path)">{{ crumb.name }}</button>
            </template>
          </template>
        </nav>
      </div>
      <div class="files-bar">
        <label class="files-search">
          <Icon name="search" size="sm" />
          <input
            v-model="query"
            type="text"
            spellcheck="false"
            autocomplete="off"
            :placeholder="t('projectDetails.files.search', total)"
            :aria-label="t('projectDetails.files.searchLabel')"
            @keydown.esc="onSearchEscape"
          />
        </label>
        <span class="files-views" role="group" :aria-label="t('projectDetails.files.view')">
          <IconButton
            v-for="option in (['list', 'gallery'] as const)"
            :key="option"
            class="dt-icon files-view"
            size="sm"
            :label="t(`projectDetails.files.${option}`)"
            :title="t(`projectDetails.files.${option}`)"
            :pressed="view === option"
            @click="emit('update:view', option)"
          >
            <Icon :name="option === 'list' ? 'list' : 'layout-grid'" size="sm" />
          </IconButton>
        </span>
        <MoreMenu
          v-if="mode === 'all'"
          icon="plus"
          large
          :items="addMenu"
          :label="t('projectDetails.files.add.label')"
          @select="emit('add', $event as AddKind)"
        />
      </div>
    </template>

    <div v-if="mode !== 'summary' || !folded" :id="bodyId" ref="root" class="files-body" :aria-busy="folderState === 'loading' && mode === 'folder'">
      <template v-for="group in groups" :key="group.id">
        <div v-if="group.label" class="files-group" :role="group.id === 'results' ? 'status' : undefined">{{ group.label }}</div>
        <div v-if="view === 'gallery'" class="files-grid">
          <FileTile
            v-for="item in group.items"
            :key="item.key"
            :project-id="projectId"
            :item="item"
            :menu="menuOf(item)"
            @open="openItem(item)"
            @locate="emit('locate', item.fileId)"
            @menu="onItemMenu(item, $event)"
          />
        </div>
        <template v-else>
          <FileRow
            v-for="item in group.items"
            :key="item.key"
            :item="item"
            :menu="menuOf(item)"
            :full="mode !== 'summary'"
            :query="searching ? query : undefined"
            @open="openItem(item)"
            @locate="emit('locate', item.fileId)"
            @menu="onItemMenu(item, $event)"
          />
        </template>
      </template>
      <button
        v-if="mode === 'summary' && cutOff"
        type="button"
        class="dt-quiet files-all"
        :class="{ 'is-indented': view === 'list' }"
        @click="emit('showAll')"
      >
        {{ t('projectDetails.files.showAll', { count: total }) }}
      </button>
      <p v-if="notice" class="dt-empty" :class="{ 'files-notice': mode !== 'summary' }" role="status">{{ notice }}</p>
    </div>

    <div v-if="dropping" class="files-drop" :class="{ 'is-page': mode !== 'summary' }">
      <span><Icon name="plus" size="sm" />{{ t('projectDetails.files.drop') }}</span>
    </div>
  </component>
</template>

<style scoped src="./details-common.css"></style>
<style scoped>
.files { position: relative; }
.files.is-page { flex: 1; min-height: 0; display: flex; flex-direction: column; font-size: var(--text-sm); }
.files-title { margin-right: auto; }
.files-fold {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.files-fold:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; border-radius: 2px; }
.files-total { font-size: var(--text-sm); font-weight: var(--weight-regular); color: var(--color-text-muted); }
.files-chevron { margin-left: -2px; color: var(--color-text-faint); transition: transform var(--duration-base) var(--ease-out); }
.files-chevron.is-open { transform: rotate(90deg); }
.files-views { flex: none; display: flex; gap: 2px; }
.files-view.is-pressed { box-shadow: inset 0 0 0 1px var(--color-line-strong); }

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

.files.is-page > .files-body { flex: 1; min-height: 0; overflow: hidden auto; padding: 2px 16px 16px; scrollbar-width: none; }
.files-group { margin: 10px 0 2px; color: var(--color-text-muted); font-size: var(--text-xs); line-height: 20px; }
.files.is-page .files-group:first-child { margin-top: 2px; }
.files-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(112px, 1fr)); column-gap: 12px; padding-top: 4px; }
.files-all { display: block; height: 28px; }
.files-all.is-indented { margin: 4px 0 0 22px; }
.files-notice { padding: 12px 0; }

.files-drop {
  position: absolute;
  z-index: 2;
  inset: 42px 8px 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1.5px dashed var(--color-accent);
  border-radius: var(--radius-button);
  background: color-mix(in srgb, var(--color-bg) 94%, transparent);
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  pointer-events: none;
}
.files-drop.is-page { top: 92px; }
.files-drop span { display: flex; align-items: center; gap: 6px; }
</style>
