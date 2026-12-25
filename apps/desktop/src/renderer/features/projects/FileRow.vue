<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon } from '../../ui';
import { aboutResult, fileIconName, formatDay, metaOf, type FileItem } from './fileItems';
import MiddleName from './MiddleName.vue';
import MoreMenu, { type MoreMenuItem } from './MoreMenu.vue';

const props = defineProps<{ item: FileItem; menu: readonly MoreMenuItem[]; full?: boolean; query?: string }>();
const emit = defineEmits<{ open: []; locate: []; menu: [id: string] }>();

const { t, locale } = useI18n();
const menuOpen = ref(false);

const meta = computed(() => metaOf(props.item, (key, named, plural) => t(key, named, plural)));
const day = computed(() => formatDay(props.item.at, locale.value, t('projectDetails.files.today')));
const where = computed(() => props.item.parents?.join(' / ') ?? '');
const maker = computed(() => props.item.maker?.title ?? '');
const about = computed(() => aboutResult(props.item, (key, named, plural) => t(key, named, plural)));
const label = computed(() =>
  [props.item.name, props.item.note ?? '', where.value, meta.value, maker.value && t('projectDetails.files.madeBy', { thread: maker.value })]
    .filter((part) => part !== '')
    .join(', '));

const pieces = computed(() => {
  const query = props.query?.trim().toLowerCase() ?? '';
  const { name } = props.item;
  const at = query === '' ? -1 : name.toLowerCase().indexOf(query);
  return at === -1 ? undefined : [name.slice(0, at), name.slice(at, at + query.length), name.slice(at + query.length)];
});
</script>

<template>
  <div class="dt-row file-row" :class="{ 'is-full': full, 'is-active': menuOpen, 'has-note': item.note }" :data-hint="about ?? [item.name, item.note, maker].filter(Boolean).join('\n')" :data-hint-whole="about && ''">
    <Icon :name="fileIconName(item)" size="sm" />
    <button type="button" class="dt-main" :aria-label="label" @click="emit('open')">
      <span v-if="pieces" class="dt-name">{{ pieces[0] }}<mark>{{ pieces[1] }}</mark>{{ pieces[2] }}<small v-if="where">{{ where }}</small></span>
      <MiddleName v-else :name="item.name" />
      <span v-if="item.note" class="file-note">{{ item.note }}</span>
    </button>
    <span v-if="maker" class="dt-meta file-maker is-kept">{{ maker }}</span>
    <button v-if="item.missing && item.top && !item.made" type="button" class="dt-more" @click="emit('locate')">
      {{ t('projectDetails.files.locate') }}
    </button>
    <span class="dt-meta file-size" :class="{ 'is-kept': full }">{{ meta }}</span>
    <span v-if="full" class="dt-meta file-day">{{ day }}</span>
    <span v-if="menu.length > 0" class="dt-acts">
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
.file-row small { margin-left: 8px; font-size: var(--text-xs); color: var(--color-text-muted); }
.file-row mark { background: none; color: inherit; font-weight: var(--weight-section-label); }
.file-row.has-note { height: auto; min-height: 28px; padding-top: 4px; padding-bottom: 4px; }
.file-note { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--text-xs); line-height: 16px; color: var(--color-text-muted); }
.file-maker { flex: 0 1 auto; max-width: 32%; overflow: hidden; text-overflow: ellipsis; }
.file-size { min-width: 56px; text-align: right; }
.is-full:is(:hover, :focus-within, .is-active) .dt-acts { position: relative; right: auto; }
.is-full .file-day { min-width: 48px; text-align: right; }
.is-full:is(:hover, :focus-within, .is-active) .file-day { display: none; }
.is-full .dt-acts { width: 53px; justify-content: flex-end; }
@container (width < 360px) {
  .is-full .file-day { display: none; }
}
@media (hover: none) {
  .is-full:is(:hover, :focus-within, .is-active) .file-day { display: block; }
  .is-full .dt-acts { width: auto; }
}
</style>
