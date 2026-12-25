<script setup lang="ts">
import { computed, nextTick, ref, useId } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectSummary } from '../../core/api';
import { Icon, IconButton, isImeKeyEvent, StatusDot } from '../../ui';
import MatchText from './MatchText.vue';
import { roleColorVar } from './roleIcons';
import ProjectIcon from './settings/ProjectIcon.vue';
import { dateText } from './settings/format';
import { useProjectRename, useProjectRowMeta } from './useProjectRow';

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

const { archivedAt, folder, folderName, working, news, time } = useProjectRowMeta(
  () => props.project,
  () => props.waiting,
  () => props.finished,
  () => props.now,
);
const { input, renameValue, finishRename } = useProjectRename(
  () => props.renaming,
  () => props.project.name,
  (name) => emit('endRename', name),
);
const tile = computed(() => ({
  '--tile': props.project.icon ? roleColorVar(props.project.color) : 'var(--color-text-muted)',
}));

function refocusOpen(): void {
  void nextTick(() => root.value?.querySelector<HTMLElement>('.open')?.focus());
}

function onEnter(event: KeyboardEvent): void {
  if (isImeKeyEvent(event)) return;
  finishRename(true);
  refocusOpen();
}

function onEscape(): void {
  if (!props.renaming) return;
  finishRename(false);
  refocusOpen();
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
          class="rename project-rename-input"
          :aria-label="t('projects.sidebar.rename')"
          @click.stop
          @keydown.enter.stop.prevent="onEnter"
          @keydown.esc.stop.prevent="onEscape"
          @blur="finishRename(true)"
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
        <span v-else :id="`${id}-folder`" class="place" :title="folder"><MatchText :text="folderName" :query="query" /></span>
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

<style scoped src="./project-row.css"></style>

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
  width: calc(100% + 6px);
  height: 22px;
  margin: -2px 0 -1px -6px;
  padding: 0 5px;
  font-size: var(--text-base);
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
