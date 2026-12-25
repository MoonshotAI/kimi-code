<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon } from '@moonshot-ai/app-ui';
import { extensionOf, hostOf, previewKind, type FileItem } from './fileItems';
import { previewLines, titleOfPdf, usePreview } from './filePreviews';

defineOptions({ name: 'FileThumb' });

const props = defineProps<{ projectId: string; item: FileItem; mini?: boolean }>();

const PAGE_LINES = [90, 100, 80, 100, 100, 60];

const { t } = useI18n();
const el = ref<HTMLElement | null>(null);
const imageFailed = ref(false);

const wanted = computed(() => previewKind(props.item));
const { text, image, children, done } = usePreview(
  el,
  () => props.projectId,
  () => props.item,
  () => {
    if (wanted.value === 'image') return 'image';
    if (props.mini) return undefined;
    if (wanted.value === 'folder') return 'folder';
    return wanted.value === 'prose' || wanted.value === 'code' ? 'text' : undefined;
  },
);

watch(
  image,
  () => {
    imageFailed.value = false;
  },
);

const kind = computed(() => {
  if (wanted.value === 'image') {
    if (image.value !== '' && !imageFailed.value) return 'image';
    return done.value ? 'none' : 'loading';
  }
  if (props.mini) return wanted.value;
  if ((wanted.value === 'prose' || wanted.value === 'code') && !done.value) return 'loading';
  if ((wanted.value === 'prose' || wanted.value === 'code') && done.value && text.value.trim() === '') return 'none';
  return wanted.value;
});
const lines = computed(() => previewLines(text.value, kind.value === 'prose'));
const label = computed(() => extensionOf(props.item.name).toUpperCase() || t('projectDetails.files.file'));
</script>

<template>
  <span ref="el" class="thumb" :class="{ 'is-mini': mini }" aria-hidden="true">
    <img
      v-if="kind === 'image'"
      class="thumb-image"
      :src="image"
      alt=""
      decoding="async"
      draggable="false"
      @error="imageFailed = true"
    />
    <span v-else-if="kind === 'loading'" class="thumb-loading" />
    <span v-else-if="kind === 'folder' && !mini" class="thumb-folder">
      <span class="thumb-folder-in">
        <span v-for="child in children" :key="child.key" class="thumb-slot">
          <FileThumb :project-id="projectId" :item="child" mini />
        </span>
      </span>
    </span>
    <span v-else-if="kind === 'missing'" class="thumb-plain">
      <Icon :name="item.kind === 'folder' ? 'folder-closed' : 'file'" size="lg" />
    </span>
    <span v-else-if="kind === 'link'" class="thumb-link">
      <b>{{ item.name }}</b>
      <span>{{ hostOf(item.target ?? '') }}</span>
    </span>
    <span v-else-if="kind === 'pdf'" class="thumb-pdf">
      <span>
        <b>{{ titleOfPdf(item.name) }}</b>
        <i v-for="(width, index) in PAGE_LINES" :key="index" :style="{ width: `${width}%` }" />
      </span>
    </span>
    <span v-else-if="mini" class="thumb-mini-text"><i /><i /><i /></span>
    <span v-else-if="kind === 'none'" class="thumb-plain">
      <Icon name="file" size="lg" />
      <span>{{ label }}</span>
    </span>
    <span v-else class="thumb-text" :class="{ 'is-code': kind === 'code' }">
      <template v-for="(line, index) in lines" :key="index">
        <b v-if="line.heading">{{ line.text }}</b>
        <span v-else>{{ line.text }}</span>
      </template>
    </span>
  </span>
</template>

<style scoped>
.thumb {
  --thumb-inset: 10px;
  position: relative;
  display: block;
  height: 84px;
  border-radius: var(--radius-md);
  overflow: hidden;
  background: var(--color-bg);
}
.thumb.is-mini { --thumb-inset: 0px; height: 100%; border-radius: 0; }
.is-mini .thumb-image { border-radius: 0; box-shadow: none; }
.thumb:not(.is-mini)::after {
  content: '';
  position: absolute;
  inset: 0;
  border: var(--p-hairline) solid var(--thumb-line, var(--color-line));
  border-radius: inherit;
  pointer-events: none;
}
.thumb-image {
  position: absolute;
  inset: var(--thumb-inset);
  display: block;
  width: calc(100% - 2 * var(--thumb-inset));
  height: calc(100% - 2 * var(--thumb-inset));
  border-radius: 3px;
  box-shadow: 0 0 0 var(--p-hairline) var(--color-line);
  /* Shows only through transparent parts, so they read as paper in both themes rather than black. */
  background: color-mix(in srgb, black 4%, white);
  object-fit: cover;
}

.thumb-loading { position: absolute; inset: var(--thumb-inset); border-radius: 3px; background: var(--color-fill-1); }
.is-mini .thumb-loading { border-radius: 0; }

.thumb-text {
  position: absolute;
  left: var(--thumb-inset);
  right: var(--thumb-inset);
  top: var(--thumb-inset);
  height: 60px;
  overflow: hidden;
  display: block;
  font-size: 9px;
  line-height: 12px;
  color: var(--color-text-muted);
  overflow-wrap: anywhere;
}
.thumb-text :is(b, span) { display: block; min-height: 12px; }
.thumb-text b { font-weight: var(--weight-section-label); color: var(--color-text); }
.thumb-text.is-code { font-family: var(--font-mono); font-size: 8.5px; font-variant-ligatures: none; }
.thumb-text.is-code span { white-space: pre; }

.thumb-link,
.thumb-plain {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: 0 10px;
  font-size: 11px;
  line-height: 15px;
  color: var(--color-text-muted);
}
.thumb-link { justify-content: flex-start; padding: var(--thumb-inset); }
.thumb-link b { max-height: 30px; overflow: hidden; font-weight: var(--weight-medium); color: var(--color-text); }
.thumb-link span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.thumb-plain { align-items: center; gap: 5px; }

.thumb-pdf { position: absolute; inset: 0; background: var(--thumb-back, var(--color-well)); }
.thumb-pdf > span {
  position: absolute;
  inset: var(--thumb-inset);
  padding: 7px 8px;
  overflow: hidden;
  border-radius: 3px;
  background: white;
  box-shadow: 0 0 0 var(--p-hairline) color-mix(in srgb, black 25%, transparent);
  color: color-mix(in srgb, black 85%, transparent);
}
.thumb-pdf b {
  display: block;
  max-height: 27px;
  margin-bottom: 5px;
  overflow: hidden;
  font-size: 7.5px;
  line-height: 9px;
  font-weight: var(--weight-section-label);
}
.thumb-pdf i { display: block; height: 2px; margin-bottom: 4px; background: color-mix(in srgb, black 16%, white); }

.thumb-folder {
  --thumb-folder: color-mix(in srgb, color-mix(in srgb, var(--color-role-blue) 35%, var(--color-role-grey)) 25%, var(--color-bg));
  position: absolute;
  inset: 0;
  background: var(--thumb-back, var(--color-well));
}
.thumb-folder::before {
  content: '';
  position: absolute;
  left: var(--thumb-inset);
  top: var(--thumb-inset);
  width: 38%;
  height: 14px;
  border-radius: 5px 5px 0 0;
  background: var(--thumb-folder);
}
.thumb-folder-in {
  position: absolute;
  inset: 17px var(--thumb-inset) var(--thumb-inset);
  display: grid;
  grid-template: 1fr 1fr / 1fr 1fr;
  gap: 4px;
  padding: 5px;
  border-radius: 0 6px 6px 6px;
  background: var(--thumb-folder);
}
.thumb-slot { position: relative; min-height: 0; overflow: hidden; border-radius: 2px; background: var(--color-bg); }

.is-mini .thumb-pdf > span { padding: 4px 3px; border-radius: 0; box-shadow: none; }
.is-mini .thumb-pdf b { display: none; }
.thumb-mini-text { --mini-paper: white; --mini-ink: black; position: absolute; inset: 0; display: flex; flex-direction: column; justify-content: center; gap: 3px; padding: 0 6px; background: var(--mini-paper); }
.thumb-mini-text i { height: 2px; background: color-mix(in srgb, var(--mini-ink) 16%, var(--mini-paper)); }
.thumb-mini-text i:first-child { width: 45%; background: color-mix(in srgb, var(--mini-ink) 45%, var(--mini-paper)); }
/* Text and code sheets take the dark surface like the text previews; pictures and PDFs keep their own paper. */
:root[data-color-scheme="dark"] .thumb-mini-text { --mini-paper: var(--color-bg); --mini-ink: white; }
@media (prefers-color-scheme: dark) {
  :root[data-color-scheme="system"] .thumb-mini-text { --mini-paper: var(--color-bg); --mini-ink: white; }
}
.thumb-mini-text i:last-child { width: 80%; }
</style>
