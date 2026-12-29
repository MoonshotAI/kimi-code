<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { FilesKind, FilesView } from './detailsView';
import DetailsSection from './DetailsSection.vue';
import ProjectEmpty from './empty/ProjectEmpty.vue';
import FileCollection from './FileCollection.vue';
import type { FileItem } from './fileItems';
import FilesDropNote from './FilesDropNote.vue';
import FilesViewSwitch from './FilesViewSwitch.vue';
import MoreMenu from './MoreMenu.vue';
import { canShowOnDisk, showOnDisk } from './showOnDisk';
import { useDropZone } from './useDropZone';
import type { AddKind } from './useFileAdding';
import { useFileMenus } from './useFileMenus';

const LIST_ROWS = 4;
const TILE_MIN = 112;
const TILE_GAP = 12;

const props = defineProps<{
  projectId: string;
  kind: FilesKind;
  items: readonly FileItem[];
  view: FilesView;
  folded: boolean;
  tall?: boolean;
  /** For the section of threads: the folder that holds what it shows. */
  outcomeDir?: string;
  /** For the section of threads: how many files and folders the old outputs/ folder still holds. */
  others?: number;
  previewMedia?: (item: FileItem, items: readonly FileItem[]) => boolean;
}>();
const emit = defineEmits<{
  toggle: [];
  'update:view': [view: FilesView];
  open: [target: { fileId: string; path?: string }];
  showAll: [];
  openFolder: [place: { fileId: string; path: string }];
  openThread: [threadId: string];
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
const { dropping, dropListeners } = useDropZone((event) => emit('dropItems', event), () => props.kind === 'files');

const body = ref<HTMLElement | null>(null);
const perRow = ref(4);
let sizes: ResizeObserver | undefined;
function measure(): void {
  const width = body.value?.clientWidth ?? 0;
  if (width > 0) perRow.value = Math.max(1, Math.floor((width + TILE_GAP) / (TILE_MIN + TILE_GAP)));
}
watch(body, (el) => {
  sizes?.disconnect();
  measure();
  if (el && typeof ResizeObserver !== 'undefined') {
    sizes = new ResizeObserver(measure);
    sizes.observe(el);
  }
}, { flush: 'post' });
onBeforeUnmount(() => sizes?.disconnect());

const limit = computed(() => (props.view === 'gallery' ? perRow.value * (props.tall ? 2 : 1) : LIST_ROWS));
const shown = computed(() => props.items.slice(0, limit.value));

function onOpen(item: FileItem): void {
  if (props.kind === 'made' && props.previewMedia?.(item, shown.value)) return;
  openItem(item);
}
const others = computed(() => props.others ?? 0);
const outputsLink = computed(() => (others.value > 0 ? t('projectDetails.files.outputsLink', { count: others.value }) : undefined));
const title = computed(() => t(`projectDetails.files.${props.kind === 'made' ? 'madeByThreads' : 'title'}`));
</script>

<template>
  <DetailsSection
    class="files"
    :class="`is-${kind}`"
    :title="title"
    :about="t(`projectDetails.about.${kind === 'made' ? 'outcome' : 'files'}`)"
    :count="items.length"
    :folded="folded"
    @toggle="emit('toggle')"
    v-on="dropListeners"
  >
    <template v-if="items.length > 0" #tools>
      <FilesViewSwitch :view="view" @change="emit('update:view', $event)" />
    </template>
    <template v-if="kind === 'files'" #action>
      <MoreMenu
        class="dt-icon files-add"
        icon="tower-add-file"
        :items="addMenu"
        :label="t('projectDetails.files.add.label')"
        @select="emit('add', $event as AddKind)"
      />
    </template>
    <div ref="body" class="files-body">
      <p v-if="kind === 'made'" class="dt-empty files-about">
        {{ t('projectDetails.files.outcomeAbout') }}
        <button v-if="outcomeDir !== undefined && canShowOnDisk()" type="button" class="dt-quiet files-open" @click="showOnDisk(outcomeDir)">{{ t('projectDetails.files.openFolder') }}</button>
      </p>
      <template v-if="items.length > 0">
        <FileCollection
          :project-id="projectId"
          :items="shown"
          :view="view"
          :menu-of="menuOf"
          @open="onOpen"
          @locate="emit('locate', $event)"
          @menu="onItemMenu"
        />
        <button
          v-if="items.length > shown.length || others > 0"
          type="button"
          class="dt-quiet files-all"
          :class="{ 'is-indented': view === 'list' }"
          @click="emit('showAll')"
        >
          {{ t('projectDetails.files.showAll', { count: items.length + others }) }}
        </button>
      </template>
      <ProjectEmpty v-else-if="kind === 'made'" kind="made" :action="outputsLink" @act="emit('showAll')" />
      <ProjectEmpty v-else :kind="kind">
        <template #action="{ label }">
          <MoreMenu class="files-first" :text="label" :label="label" :items="addMenu" @select="emit('add', $event as AddKind)" />
        </template>
      </ProjectEmpty>
    </div>
    <template v-if="dropping" #after><FilesDropNote :compact="folded" /></template>
  </DetailsSection>
</template>

<style scoped src="./details-common.css"></style>
<style scoped>
.files-body { --thumb-back: var(--color-bg); }
.files-all { display: block; height: 28px; }
.files-all.is-indented { margin-left: 22px; }
.files-first { margin-top: 4px; }
.files-about { margin-bottom: 8px; }
.files-open { color: var(--color-text); }
</style>
