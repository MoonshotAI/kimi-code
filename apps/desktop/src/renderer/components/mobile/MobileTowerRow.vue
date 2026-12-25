<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectSummary } from '../../core/api';
import { basename, nativePath } from '../../core/lib';
import { Icon, isImeKeyEvent, StatusDot } from '../../ui';
import MatchText from '../../features/projects/MatchText.vue';
import ProjectIcon from '../../features/projects/settings/ProjectIcon.vue';
import { dateText } from '../../features/projects/settings/format';
import { threadTime } from '../../features/projects/threadPresentation';

const props = defineProps<{
  project: AppProjectSummary;
  query: string;
  now: number;
  waiting: number;
  finished: number;
  active?: boolean;
  renaming: boolean;
  menuOpen: boolean;
}>();

const emit = defineEmits<{
  open: [];
  menu: [];
  endRename: [name: string | null];
  restore: [];
}>();

const { t, locale } = useI18n();
const input = ref<HTMLInputElement | null>(null);
const renameValue = ref('');

const archivedAt = computed(() => props.project.archivedAt);
const folder = computed(() => nativePath(props.project.workspacePath ?? ''));
const folderName = computed(() => basename(folder.value));
const working = computed(() => (props.project.threadCounts?.working ?? 0) + (props.project.threadCounts?.queued ?? 0));
const news = computed(() => {
  if (props.waiting > 0) return t('projects.page.waiting', { n: props.waiting }, props.waiting);
  return props.finished > 0 ? t('projects.page.finished', { n: props.finished }, props.finished) : '';
});
const workingText = computed(() => (working.value > 0 ? t('projects.page.working', { n: working.value }, working.value) : ''));
const time = computed(() => threadTime(t, locale.value, props.project.lastActivityAt, props.now));

watch(() => props.renaming, async (renaming) => {
  if (!renaming) return;
  renameValue.value = props.project.name;
  await nextTick();
  input.value?.focus();
  input.value?.select();
}, { immediate: true });

function finishRename(save: boolean): void {
  if (!props.renaming) return;
  const name = renameValue.value.trim();
  emit('endRename', save && name !== '' && name !== props.project.name ? name : null);
}

function onEnter(event: KeyboardEvent): void {
  if (!isImeKeyEvent(event)) finishRename(true);
}

function onClick(): void {
  if (archivedAt.value === undefined && !props.renaming) emit('open');
}
</script>

<template>
  <div
    class="mtr"
    :class="{ 'is-active': active, 'is-away': archivedAt !== undefined, 'is-menu-open': menuOpen }"
    :data-project-card="project.id"
    @click="onClick"
    @contextmenu.prevent.stop="emit('menu')"
  >
    <span class="mtr-icon" aria-hidden="true"><ProjectIcon :icon="project.icon" :color="project.color" :size="18" /></span>
    <div class="mtr-body">
      <div class="mtr-top">
        <input
          v-if="renaming"
          ref="input"
          v-model="renameValue"
          class="mtr-rename"
          :aria-label="t('projects.sidebar.rename')"
          @click.stop
          @keydown.enter.stop.prevent="onEnter"
          @keydown.esc.stop.prevent="finishRename(false)"
          @blur="finishRename(true)"
        />
        <span v-else class="mtr-name m-ellipsis" :title="project.name"><MatchText :text="project.name" :query="query" /></span>
        <span v-if="archivedAt === undefined && !renaming" class="mtr-time">{{ time }}</span>
      </div>
      <div v-if="archivedAt !== undefined" class="mtr-sub">
        <span class="mtr-place m-ellipsis">{{ t('projects.page.archivedAt', { date: dateText(archivedAt, locale) }) }}</span>
        <button type="button" class="mtr-restore" @click.stop="emit('restore')">{{ t('projects.page.restore') }}</button>
      </div>
      <div v-else class="mtr-sub">
        <span v-if="project.folderMissing" class="mtr-place is-gone m-ellipsis" :title="folder">{{ t('projects.page.folderNotFound') }}</span>
        <span v-else class="mtr-place m-ellipsis" :title="folder"><MatchText :text="folderName" :query="query" /></span>
        <span v-if="!project.folderMissing && project.description.trim()" class="mtr-dot" aria-hidden="true">·</span>
        <span v-if="project.description.trim()" class="mtr-desc m-ellipsis"><MatchText :text="project.description.trim()" :query="query" /></span>
      </div>
      <div v-if="archivedAt === undefined && (news || workingText)" class="mtr-meta">
        <span v-if="news" class="mtr-news"><StatusDot status="unread" /><span class="m-ellipsis">{{ news }}</span></span>
        <span v-if="workingText" class="mtr-working m-ellipsis">{{ workingText }}</span>
      </div>
    </div>
    <button
      type="button"
      class="mtr-more"
      :class="{ 'is-open': menuOpen }"
      :aria-label="t('projects.sidebar.more')"
      aria-haspopup="dialog"
      :aria-expanded="menuOpen"
      @click.stop="emit('menu')"
    >
      <Icon name="dots-horizontal" size="lg" />
    </button>
  </div>
</template>

<style scoped src="./mobile-shared.css"></style>

<style scoped>
.mtr {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: var(--space-3);
  min-height: 56px;
  padding: 12px 0;
  box-sizing: border-box;
  font-family: var(--font-ui);
  cursor: pointer;
  user-select: none;
}
.mtr::after {
  content: "";
  position: absolute;
  left: 32px;
  right: 0;
  bottom: 0;
  height: var(--p-hairline);
  background: var(--color-line);
}
.mtr:last-child::after,
.mtr.is-active::after,
.mtr:has(+ .mtr.is-active)::after {
  display: none;
}
.mtr:not(.is-active):active {
  background: var(--color-hover);
}
.mtr.is-away {
  cursor: default;
}
.mtr.is-away .mtr-icon,
.mtr.is-away .mtr-name,
.mtr.is-away .mtr-place {
  opacity: 0.6;
}
.mtr.is-active {
  background: var(--color-accent-soft);
  border-radius: var(--radius-lg);
  margin: 2px -8px;
  padding: 12px 6px 12px 8px;
}
.mtr-icon {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 22px;
  color: var(--color-text-muted);
}
.mtr.is-active .mtr-icon {
  color: var(--color-accent-hover);
}
.mtr-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.mtr-top {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  min-height: 22px;
  padding-right: 36px;
}
.mtr-name {
  flex: 1;
  min-width: 0;
  font-size: 15px;
  font-weight: var(--weight-medium);
  line-height: 22px;
  color: var(--color-text);
}
.mtr.is-active .mtr-name {
  color: var(--color-accent-hover);
}
.mtr-time {
  flex: none;
  font-size: var(--text-xs);
  line-height: 18px;
  color: var(--color-text-faint);
  font-variant-numeric: tabular-nums;
}
.mtr-sub {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--color-text-muted);
}
.mtr-place {
  flex: none;
  max-width: 42%;
  color: var(--color-text-faint);
}
.mtr-place.is-gone {
  color: var(--color-warning);
  max-width: 100%;
}
.mtr-dot {
  flex: none;
  color: var(--color-text-faint);
}
.mtr-desc {
  flex: 1;
  min-width: 0;
}
.mtr-meta {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-width: 0;
  margin-top: 1px;
  font-size: 12px;
  line-height: 18px;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}
.mtr-news {
  flex: 0 1 auto;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--color-text);
}
.mtr-working {
  flex: 0 1 auto;
  min-width: 0;
}
.mtr-restore {
  flex: none;
  min-height: 28px;
  margin: -4px 0;
  padding: 0 var(--space-2);
  border: none;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-accent);
  font: inherit;
  font-weight: var(--weight-medium);
  cursor: pointer;
}
.mtr-restore:active {
  background: var(--color-hover);
}
.mtr-more {
  position: absolute;
  top: 5px;
  right: 0;
  width: 36px;
  height: 36px;
  margin: 0;
  padding: 0;
  border: none;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.mtr-more:active,
.mtr-more.is-open {
  background: var(--color-hover);
  color: var(--color-text);
}
.mtr-rename {
  flex: 1;
  min-width: 0;
  box-sizing: border-box;
  height: 26px;
  margin: -2px 0;
  padding: 0 6px;
  border: var(--p-hairline) solid var(--color-accent);
  border-radius: var(--radius-xs);
  outline: none;
  background: var(--color-bg);
  box-shadow: 0 0 0 3px var(--color-accent-soft);
  color: var(--color-text);
  font-family: inherit;
  font-size: 15px;
  font-weight: var(--weight-medium);
  user-select: text;
}
</style>
