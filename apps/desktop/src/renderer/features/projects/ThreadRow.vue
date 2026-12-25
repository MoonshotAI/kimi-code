<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectRole, AppProjectThread, AppProjectWorktree } from '../../core/api';
import { useIsMobile } from '../../client/composables';
import { projectNewsStore } from '../../client/stores';
import { Icon, StatusDot } from '../../ui';
import MatchText from './MatchText.vue';
import RoleIcon from './RoleIcon.vue';
import ThreadMark from './ThreadMark.vue';
import { useLimitContinues } from './limitContinues';
import { threadMark, threadNote, threadRole, threadRoleName, threadStatusLabel, threadTime } from './threadPresentation';

const props = withDefaults(defineProps<{
  thread: AppProjectThread;
  roles: readonly AppProjectRole[];
  now: number;
  query?: string;
  active?: boolean;
  compact?: boolean;
  option?: boolean;
  optionId?: string;
  menuOpen?: boolean;
  sharedCount?: number;
  worktree?: AppProjectWorktree;
  focusable?: boolean;
}>(), { query: '', sharedCount: 0, optionId: undefined, worktree: undefined });

const emit = defineEmits<{
  open: [];
  openBrowser: [browserId: string];
  menu: [event: MouseEvent];
}>();

const { t, locale } = useI18n();
const isMobile = useIsMobile();
const limitContinues = useLimitContinues();

const news = computed(() => projectNewsStore().threadHasNews(props.thread));
const mark = computed(() => threadMark(props.thread, news.value));
const role = computed(() => threadRole(props.thread, props.roles));
const roleName = computed(() => threadRoleName(props.thread, props.roles));
const note = computed(() => threadNote(t, locale.value, props.thread, props.worktree, limitContinues?.value));
const time = computed(() => threadTime(t, locale.value, props.thread.updatedAt, props.now));
const browser = computed(() => props.thread.browser);
const browserLabel = computed(() => {
  if (!browser.value) return '';
  const text = t(browser.value.control === 'user' ? 'projects.list.youControlBrowser' : 'projects.list.usingBrowser');
  let host = '';
  try {
    host = browser.value.url ? new URL(browser.value.url).host : '';
  } catch {
    host = '';
  }
  return host ? `${text} · ${host}` : text;
});
const sharedLabel = computed(() => t('projects.place.sharedWith', { n: props.sharedCount }));
const name = computed(() =>
  [props.thread.title, threadStatusLabel(t, props.thread.status), news.value ? t(mark.value === 'news' ? 'projects.status.news' : 'projects.status.notOpened') : '', note.value?.text, roleName.value, time.value]
    .filter((part, index, all) => part && all.indexOf(part) === index)
    .join(', '));
</script>

<template>
  <div
    class="thread-row"
    :class="{ 'is-active': active, 'is-compact': compact, 'is-menu-open': menuOpen, 'is-long-time': locale.startsWith('zh') }"
    :data-hint="[thread.title, note?.text].filter(Boolean).join('\n')"
    @contextmenu="!compact && emit('menu', $event)"
  >
    <component
      :is="option ? 'div' : 'button'"
      :id="optionId"
      class="thread-row-main"
      :type="option ? undefined : 'button'"
      :role="option ? 'option' : undefined"
      :aria-selected="option ? active === true : undefined"
      :aria-current="!option && active ? 'true' : undefined"
      :aria-label="name"
      :tabindex="option ? undefined : focusable ? 0 : -1"
      :data-thread-row="option ? undefined : thread.id"
      @click="emit('open')"
    />
    <ThreadMark :status="mark" />
    <span class="thread-row-name" aria-hidden="true">
      <MatchText class="thread-row-title" :text="thread.title" :query="query" />
      <StatusDot v-if="news && mark !== 'news'" class="thread-row-new" status="unread" size="sm" />
    </span>
    <template v-if="!compact">
      <button
        v-if="browser && !isMobile"
        type="button"
        class="thread-row-side"
        :aria-label="t('projects.list.openBrowser')"
        :data-hint="browserLabel"
        :tabindex="focusable ? 0 : -1"
        @click="emit('openBrowser', browser.browserId)"
      ><Icon name="globe" size="sm" /></button>
      <span v-else-if="browser" class="thread-row-side is-still" :data-hint="browserLabel" @click="emit('open')"><Icon name="globe" size="sm" /></span>
      <span v-else-if="sharedCount > 1" class="thread-row-side is-still" :data-hint="sharedLabel" @click="emit('open')"><Icon name="folder-closed" size="sm" /></span>
      <span v-else />
    </template>
    <span v-if="note" class="thread-row-role is-note" :class="{ 'is-warning': note.tone === 'warning' }" aria-hidden="true"><span>{{ note.text }}</span></span>
    <span v-else class="thread-row-role" aria-hidden="true">
      <RoleIcon v-if="role" :icon="role.icon" :color="role.color" />
      <MatchText v-if="roleName" :text="roleName" :query="query" />
    </span>
    <span class="thread-row-end">
      <span class="thread-row-time" aria-hidden="true">{{ time }}</span>
      <button
        v-if="!compact"
        type="button"
        class="thread-row-side thread-row-more"
        :aria-label="t('projects.thread.more')"
        :data-hint="t('projects.thread.more')"
        :aria-expanded="menuOpen === true"
        aria-haspopup="menu"
        :tabindex="focusable ? 0 : -1"
        @click="emit('menu', $event)"
      ><Icon name="dots-horizontal" size="sm" /></button>
    </span>
  </div>
</template>

<style scoped>
.thread-row {
  position: relative;
  display: grid;
  --thread-time: 42px;
  grid-template-columns: 14px minmax(0, 1fr) 22px 104px var(--thread-time);
  align-items: center;
  column-gap: 10px;
  height: 30px;
  padding: 0 var(--space-2);
  border-radius: var(--radius-sm);
  font-size: var(--text-sm);
  content-visibility: auto;
  contain-intrinsic-block-size: 30px;
}
.thread-row.is-compact { grid-template-columns: 14px minmax(0, 1fr) 104px var(--thread-time); }
.thread-row.is-long-time { --thread-time: 54px; }
.thread-row:hover, .thread-row.is-menu-open { background: var(--color-hover); }
.thread-row.is-active { background: var(--color-selected); }
.thread-row > * { pointer-events: none; }
.thread-row-main {
  position: absolute;
  inset: 0;
  padding: 0;
  border: 0;
  border-radius: inherit;
  background: none;
  cursor: pointer;
}
.thread-row > .thread-row-main { pointer-events: auto; }
.thread-row-main:focus-visible { outline: 2px solid var(--color-accent); outline-offset: -2px; }
.thread-row-name { display: flex; align-items: center; gap: var(--space-2); min-width: 0; }
.thread-row-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 450;
}
.thread-row-side {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: var(--radius-xs);
  background: none;
  color: var(--color-text-muted);
  cursor: pointer;
}
.thread-row .thread-row-side:is(button, .is-still) { pointer-events: auto; }
button.thread-row-side:hover, .is-menu-open .thread-row-more { background: var(--color-fill-3); color: var(--color-text); }
.thread-row-role {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--color-text-muted);
}
.thread-row-role.is-note { margin-right: -8px; }
.thread-row-role.is-warning { color: var(--color-warning); }
.thread-row-role > span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.thread-row-end { display: flex; align-items: center; justify-content: flex-end; }
.thread-row-time {
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.thread-row-more { display: none; margin-right: -4px; }
.thread-row:not(.is-compact):is(:hover, :focus-within, .is-menu-open) .thread-row-more { display: flex; }
.thread-row:not(.is-compact):is(:hover, :focus-within, .is-menu-open) .thread-row-time { display: none; }
@media (hover: none) {
  .thread-row:not(.is-compact) { grid-template-columns: 14px minmax(0, 1fr) 22px 104px calc(var(--thread-time) + 18px); }
  .thread-row.is-compact { height: 44px; }
  .thread-row-end { gap: var(--space-1); }
  .thread-row:not(.is-compact) .thread-row-more { display: flex; }
  .thread-row:not(.is-compact):is(:hover, :focus-within, .is-menu-open) .thread-row-time { display: inline; }
}
</style>
