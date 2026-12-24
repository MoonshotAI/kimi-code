<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectSummary } from '@moonshot-ai/app-core/api';
import { basename, nativePath } from '@moonshot-ai/app-core/lib';
import { Icon, IconButton, isImeKeyEvent, StatusDot } from '@moonshot-ai/app-ui';
import MatchText from './MatchText.vue';
import { roleColorVar } from './roleIcons';
import ProjectIcon from './settings/ProjectIcon.vue';
import { dateText } from './settings/format';
import { threadTime } from './threadPresentation';

const props = defineProps<{
  project: AppProjectSummary;
  query: string;
  now: number;
  waiting: number;
  finished: number;
  renaming: boolean;
  menuOpen: boolean;
}>();
const emit = defineEmits<{
  open: [];
  menu: [event: MouseEvent];
  contextMenu: [event: MouseEvent];
  startRename: [];
  endRename: [name: string | null];
  restore: [];
}>();

const { t, locale } = useI18n();
const id = useId();
const root = ref<HTMLElement | null>(null);
const input = ref<HTMLInputElement | null>(null);
const renameValue = ref('');

const archivedAt = computed(() => props.project.archivedAt);
const folder = computed(() => nativePath(props.project.workspacePath ?? ''));
const tile = computed(() => ({
  '--tile': props.project.icon ? roleColorVar(props.project.color) : 'var(--color-text-muted)',
}));
const working = computed(() => (props.project.threadCounts?.working ?? 0) + (props.project.threadCounts?.queued ?? 0));
const news = computed(() => {
  if (props.waiting > 0) return t('projects.page.waiting', { n: props.waiting }, props.waiting);
  return props.finished > 0 ? t('projects.page.finished', { n: props.finished }, props.finished) : '';
});
const time = computed(() => threadTime(t, locale.value, props.project.lastActivityAt ?? props.project.updatedAt, props.now));

watch(() => props.renaming, async (renaming) => {
  if (!renaming) return;
  renameValue.value = props.project.name;
  await nextTick();
  input.value?.focus();
  input.value?.select();
}, { immediate: true });

function finishRename(save: boolean, refocus: boolean): void {
  if (!props.renaming) return;
  const name = renameValue.value.trim();
  emit('endRename', save && name !== '' && name !== props.project.name ? name : null);
  if (refocus) void nextTick(() => root.value?.querySelector<HTMLElement>('.open')?.focus());
}

function onEnter(event: KeyboardEvent): void {
  if (!isImeKeyEvent(event)) finishRename(true, true);
}

function onClick(): void {
  if (archivedAt.value === undefined && !props.renaming) emit('open');
}
</script>

<template>
  <li
    ref="root"
    class="card"
    :class="{ away: archivedAt !== undefined, 'menu-open': menuOpen }"
    :data-project-card="project.id"
    @click="onClick"
    @contextmenu.prevent.stop="emit('contextMenu', $event)"
  >
    <div class="top">
      <span class="tile" :style="tile"><ProjectIcon :icon="project.icon" :color="project.color" :size="18" /></span>
      <div class="id">
        <input
          v-if="renaming"
          ref="input"
          v-model="renameValue"
          class="rename"
          :aria-label="t('projects.sidebar.rename')"
          @click.stop
          @keydown.enter.stop.prevent="onEnter"
          @keydown.esc.stop.prevent="finishRename(false, true)"
          @blur="finishRename(true, false)"
        >
        <span v-else-if="archivedAt !== undefined" class="name" :title="project.name"><MatchText :text="project.name" :query="query" /></span>
        <button
          v-else
          type="button"
          class="name open"
          :title="project.name"
          :aria-describedby="`${id}-folder ${id}-goal ${id}-state`"
          @keydown.f2.prevent="emit('startRename')"
        ><MatchText :text="project.name" :query="query" /></button>
        <span v-if="project.folderMissing" :id="`${id}-folder`" class="place gone" :title="folder">{{ t('projects.page.folderNotFound') }}</span>
        <span v-else :id="`${id}-folder`" class="place" :title="folder"><MatchText :text="basename(folder)" :query="query" /></span>
      </div>
    </div>
    <span class="acts" @click.stop>
      <IconButton
        size="sm"
        :class="{ 'is-open': menuOpen }"
        :label="t('projects.sidebar.more')"
        :tooltip="t('projects.sidebar.more')"
        aria-haspopup="menu"
        :aria-expanded="menuOpen"
        @click="emit('menu', $event)"
      >
        <Icon name="dots-horizontal" size="sm" />
      </IconButton>
    </span>
    <p :id="`${id}-goal`" class="goal"><MatchText :text="project.description" :query="query" /></p>
    <div :id="`${id}-state`" class="foot">
      <template v-if="archivedAt !== undefined">
        <span>{{ t('projects.page.archivedAt', { date: dateText(archivedAt, locale) }) }}</span>
        <button type="button" class="restore" @click.stop="emit('restore')">{{ t('projects.page.restore') }}</button>
      </template>
      <template v-else>
        <span v-if="news" class="news"><StatusDot status="unread" />{{ news }}</span>
        <span v-if="working > 0" class="working">{{ t('projects.page.working', { n: working }, working) }}</span>
        <span class="time">{{ time }}</span>
      </template>
    </div>
  </li>
</template>

<style scoped>
.card {
  position: relative;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: 146px;
  padding: 16px 16px 13px;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-lg);
  font-size: var(--text-sm);
  line-height: 20px;
  cursor: pointer;
  user-select: none;
  content-visibility: auto;
  contain-intrinsic-size: auto 146px;
  transition: background-color var(--duration-fast) var(--ease-out);
}
.card:is(:hover, :focus-within, .menu-open):not(.away) { background: var(--color-hover); }
.card:has(.open:focus-visible) { outline: 2px solid var(--color-accent-bd); outline-offset: -2px; }
.top { display: flex; align-items: center; gap: 11px; }
.tile {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 9px;
  background: color-mix(in srgb, var(--tile) 10%, transparent);
}
.id { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.name, .place { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.name {
  padding: 0;
  border: none;
  background: none;
  color: var(--color-text);
  font-family: inherit;
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 19px;
  text-align: left;
  cursor: inherit;
}
.open:focus-visible { outline: none; }
.place { min-height: 16px; font-size: var(--text-xs); line-height: 16px; color: var(--color-text-muted); }
.place.gone { color: var(--color-warning); }
.acts { position: absolute; top: 12px; right: 10px; display: flex; opacity: 0; }
.card:is(:hover, :focus-within, .menu-open) .acts { opacity: 1; }
.card:is(:hover, :focus-within, .menu-open) .id { padding-right: 20px; }
.acts .is-open { background: var(--color-well); color: var(--color-text); }
@media (hover: none) {
  .acts { opacity: 1; }
  .id { padding-right: 20px; }
}
.rename {
  box-sizing: border-box;
  width: calc(100% + 6px);
  height: 22px;
  margin: -2px 0 -1px -6px;
  padding: 0 5px;
  border: var(--p-hairline) solid var(--color-accent);
  border-radius: var(--radius-xs);
  outline: none;
  background: var(--color-bg);
  box-shadow: 0 0 0 3px var(--color-accent-soft);
  color: var(--color-text);
  font-family: inherit;
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  user-select: text;
}
.goal {
  display: -webkit-box;
  margin: 11px 0 0;
  overflow: hidden;
  color: var(--color-text-muted);
  line-height: 19px;
  text-wrap: pretty;
  overflow-wrap: anywhere;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}
.foot {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: auto;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
  line-height: 18px;
  white-space: nowrap;
}
.news { flex: none; display: flex; align-items: center; gap: 7px; color: var(--color-text); }
.working { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.time { margin-left: auto; }
.away { cursor: default; }
.away :is(.top, .goal) { opacity: .7; }
.restore {
  margin-left: auto;
  padding: 0;
  border: none;
  border-radius: var(--radius-xs);
  background: none;
  color: var(--color-text);
  font: inherit;
  font-weight: var(--weight-medium);
  cursor: pointer;
}
.restore:hover { text-decoration: underline; text-decoration-color: var(--color-line-strong); text-underline-offset: 3px; }
.restore:focus-visible { outline: 2px solid var(--color-accent-bd); outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) { .card { transition: none; } }
</style>
