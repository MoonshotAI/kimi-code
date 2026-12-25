<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { aboutResult, metaOf, type FileItem } from './fileItems';
import FileThumb from './FileThumb.vue';
import MiddleName from './MiddleName.vue';
import MoreMenu, { type MoreMenuItem } from './MoreMenu.vue';

const props = defineProps<{ projectId: string; item: FileItem; menu: readonly MoreMenuItem[] }>();
const emit = defineEmits<{ open: []; locate: []; menu: [id: string] }>();

const { t } = useI18n();
const menuOpen = ref(false);
const meta = computed(() => metaOf(props.item, (key, named, plural) => t(key, named, plural)));
const under = computed(() => (props.item.parents?.length ? props.item.parents.join(' / ') : meta.value));
const maker = computed(() => props.item.maker?.title);
const about = computed(() => aboutResult(props.item, (key, named, plural) => t(key, named, plural)));
const label = computed(() =>
  [props.item.name, props.item.note, under.value, maker.value && t('projectDetails.files.madeBy', { thread: maker.value })].filter(Boolean).join(', '));
</script>

<template>
  <div class="file-tile" :class="{ 'is-active': menuOpen }" :data-hint="about ?? [item.name, item.note, maker].filter(Boolean).join('\n')" :data-hint-whole="about && ''">
    <FileThumb class="file-tile-thumb" :project-id="projectId" :item="item" />
    <button type="button" class="dt-main" :aria-label="label" @click="emit('open')">
      <MiddleName :name="item.name" />
    </button>
    <span v-if="item.note" class="file-tile-note" aria-hidden="true">{{ item.note }}</span>
    <span class="file-tile-meta" :class="{ 'has-maker': maker }">
      <span class="file-tile-under">{{ under }}</span>
      <span v-if="maker" class="file-tile-maker">{{ maker }}</span>
      <template v-if="item.missing && item.top && !item.made">
        <span> · </span><button type="button" class="dt-more" @click="emit('locate')">{{ t('projectDetails.files.locate') }}</button>
      </template>
    </span>
    <span v-if="menu.length > 0" class="file-tile-acts">
      <MoreMenu
        class="dt-icon"
        :items="menu"
        :about="about"
        :label="t('projectDetails.more')"
        @select="emit('menu', $event)"
        @toggle="menuOpen = $event"
      />
    </span>
  </div>
</template>

<style scoped src="./details-common.css"></style>
<style scoped>
.file-tile {
  position: relative;
  min-width: 0;
  padding-bottom: var(--tile-gap, 12px);
  border-radius: var(--radius-md);
  font-size: var(--text-sm);
  line-height: 18px;
}
.file-tile:is(:hover, .is-active) { --thumb-line: var(--color-text-muted); }
.file-tile-thumb { margin-bottom: 6px; }
.file-tile .dt-main { display: block; width: 100%; line-height: 18px; }
.file-tile-meta {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-xs);
  line-height: 16px;
  color: var(--color-text-muted);
}
.file-tile-note {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-xs);
  line-height: 16px;
  color: var(--color-text-muted);
}
.file-tile-maker { display: none; }
.file-tile:is(:hover, :focus-within, .is-active) .has-maker > .file-tile-under { display: none; }
.file-tile:is(:hover, :focus-within, .is-active) .file-tile-maker { display: inline; }
.file-tile-meta .dt-more { font-size: var(--text-xs); }
.file-tile-acts {
  position: absolute;
  z-index: var(--z-raised);
  top: 5px;
  right: 5px;
  display: flex;
  border-radius: var(--radius-sm);
  background: var(--color-surface-raised);
  box-shadow: 0 0 0 var(--p-hairline) var(--color-line);
  opacity: 0;
  pointer-events: none;
}
.file-tile:is(:hover, :focus-within, .is-active) .file-tile-acts { opacity: 1; pointer-events: auto; }
@media (hover: none) {
  .file-tile .file-tile-acts { opacity: 1; pointer-events: auto; }
  .file-tile .has-maker > .file-tile-under { display: none; }
  .file-tile .file-tile-maker { display: inline; }
}
</style>
