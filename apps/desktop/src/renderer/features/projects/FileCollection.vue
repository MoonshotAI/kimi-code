<script setup lang="ts">
import type { FilesView } from './detailsView';
import type { FileItem } from './fileItems';
import FileRow from './FileRow.vue';
import FileTile from './FileTile.vue';
import type { MoreMenuItem } from './MoreMenu.vue';

defineProps<{
  projectId: string;
  items: readonly FileItem[];
  view: FilesView;
  menuOf: (item: FileItem) => MoreMenuItem[];
  full?: boolean;
  query?: string;
}>();
const emit = defineEmits<{ open: [item: FileItem]; locate: [fileId: string]; menu: [item: FileItem, id: string] }>();
</script>

<template>
  <div v-if="view === 'gallery'" class="files-grid" :class="{ 'is-full': full }">
    <FileTile
      v-for="item in items"
      :key="item.key"
      :project-id="projectId"
      :item="item"
      :menu="menuOf(item)"
      @open="emit('open', item)"
      @locate="emit('locate', item.fileId)"
      @menu="emit('menu', item, $event)"
    />
  </div>
  <div v-else class="files-rows" :class="{ 'is-full': full }">
    <FileRow
      v-for="item in items"
      :key="item.key"
      :item="item"
      :menu="menuOf(item)"
      :full="full"
      :query="query"
      @open="emit('open', item)"
      @locate="emit('locate', item.fileId)"
      @menu="emit('menu', item, $event)"
    />
  </div>
</template>

<style scoped>
.files-grid {
  --tile-gap: 4px;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
  gap: 8px 12px;
}
.files-grid.is-full { --tile-gap: 12px; row-gap: 0; padding-top: 4px; }
.files-grid.is-full > * { content-visibility: auto; contain-intrinsic-block-size: 136px; }
.files-rows { container-type: inline-size; }
.files-rows.is-full > * { content-visibility: auto; contain-intrinsic-block-size: 30px; }
</style>
