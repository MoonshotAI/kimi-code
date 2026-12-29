<script setup lang="ts">
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectRole, AppProjectThread, AppProjectThreadPullRequest, AppProjectWorktree } from '../../core/api';
import { useIsMobile } from '../../client/composables';
import { Icon } from '../../ui';
import { useSessionHoverCard } from '../sidebar/useSessionHoverCard';
import { pullRequestIcon } from '../worktree/sessionDirectoryDisplay';
import MatchText from './MatchText.vue';
import RoleIcon from './RoleIcon.vue';
import ThreadHoverCard from './ThreadHoverCard.vue';
import ThreadMark from './ThreadMark.vue';
import { useLimitContinues } from './limitContinues';
import { threadNote, threadRole, threadRoleName, threadStatusLabel, threadTime } from './threadPresentation';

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

const MAX_INLINE_PRS = 3;
const PR_STATE_KEY: Record<NonNullable<AppProjectThreadPullRequest['state']>, string> = {
  open: 'diff.prOpen',
  draft: 'diff.prDraft',
  merged: 'diff.prMerged',
  closed: 'diff.prClosed',
};

const { t, locale } = useI18n();
const isMobile = useIsMobile();
const limitContinues = useLimitContinues();

const role = computed(() => threadRole(props.thread, props.roles));
const roleName = computed(() => threadRoleName(props.thread, props.roles));
const note = computed(() => threadNote(t, locale.value, props.thread, props.worktree, limitContinues?.value));
const time = computed(() => threadTime(t, locale.value, props.thread.updatedAt, props.now));
const statusLabel = computed(() => threadStatusLabel(t, props.thread.status));
const browser = computed(() => props.thread.browser);
const name = computed(() =>
  [props.thread.title, threadStatusLabel(t, props.thread.status), note.value?.text, roleName.value, time.value]
    .filter((part, index, all) => part && all.indexOf(part) === index)
    .join(', '));

const progressLine = computed<{ text: string; tone: 'quiet' | 'warning' } | undefined>(() => {
  const statusNote = props.thread.statusNote?.trim();
  if (statusNote) {
    return { text: statusNote, tone: props.thread.status === 'waiting_on_you' ? 'warning' : 'quiet' };
  }
  const step = props.thread.turnProgress?.find(
    (item) => item.status === 'in_progress' && item.content.trim() !== '',
  );
  if (step !== undefined) return { text: step.content.trim(), tone: 'quiet' };
  const summary = props.thread.lastSummary?.trim();
  if (summary) return { text: summary, tone: 'quiet' };
  if (note.value !== undefined) return { text: note.value.text, tone: note.value.tone };
  return undefined;
});

const prItems = computed(() => (props.thread.pullRequests ?? []).slice(0, MAX_INLINE_PRS));
const extraPrCount = computed(() => Math.max(0, (props.thread.pullRequests?.length ?? 0) - MAX_INLINE_PRS));

function prNumberLabel(pr: AppProjectThreadPullRequest): string {
  return pr.kind === 'mr' ? `!${pr.number}` : `#${pr.number}`;
}

function prStateLabel(pr: AppProjectThreadPullRequest): string {
  return pr.state === null ? '' : t(PR_STATE_KEY[pr.state]);
}

function prLabel(pr: AppProjectThreadPullRequest): string {
  const state = prStateLabel(pr);
  return state === '' ? prNumberLabel(pr) : `${prNumberLabel(pr)} ${state}`;
}

function openPullRequest(url: string): void {
  window.open(url, '_blank', 'noopener');
}

const {
  open: hoverCardOpen,
  cardStyle: hoverCardStyle,
  setCardEl: setHoverCardEl,
  scheduleOpen: scheduleHoverCard,
  cancelClose: cancelHoverCardClose,
  scheduleClose: scheduleHoverCardClose,
  close: closeHoverCard,
} = useSessionHoverCard({ side: 'left' });

function onRowEnter(event: MouseEvent): void {
  if (props.compact || props.menuOpen) return;
  scheduleHoverCard(event.currentTarget as HTMLElement);
}

function onRowOpen(): void {
  closeHoverCard();
  emit('open');
}

function onRowContextMenu(event: MouseEvent): void {
  closeHoverCard();
  if (!props.compact) emit('menu', event);
}

watch(() => props.menuOpen, (isOpen) => {
  if (isOpen) closeHoverCard();
});
</script>

<template>
  <div
    class="thread-row"
    :class="{ 'is-active': active, 'is-compact': compact, 'is-menu-open': menuOpen, 'is-long-time': locale.startsWith('zh') }"
    :data-hint="compact ? [thread.title, progressLine?.text ?? note?.text].filter(Boolean).join('\n') : undefined"
    @contextmenu="onRowContextMenu"
    @mouseenter="onRowEnter"
    @mouseleave="scheduleHoverCardClose"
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
      @click="onRowOpen"
    />
    <template v-if="compact">
      <ThreadMark :status="thread.status" />
      <span class="thread-row-name" aria-hidden="true">
        <MatchText class="thread-row-title" :text="thread.title" :query="query" />
      </span>
      <span v-if="note" class="thread-row-role is-note" :class="{ 'is-warning': note.tone === 'warning' }" aria-hidden="true"><span>{{ note.text }}</span></span>
      <span v-else class="thread-row-role" aria-hidden="true">
        <RoleIcon v-if="role" :icon="role.icon" :color="role.color" />
        <MatchText v-if="roleName" :text="roleName" :query="query" />
      </span>
      <span class="thread-row-end">
        <span class="thread-row-time" aria-hidden="true">{{ time }}</span>
      </span>
    </template>
    <template v-else>
      <span class="thread-row-role" @click="onRowOpen">
        <RoleIcon :icon="role?.icon" :color="role?.color" :size="14" />
      </span>
      <span class="thread-row-name">
        <MatchText class="thread-row-title" :text="thread.title" :query="query" />
        <button
          v-if="browser && !isMobile"
          type="button"
          class="thread-row-side thread-row-browser"
          :aria-label="t('projects.list.openBrowser')"
          :tabindex="focusable ? 0 : -1"
          @click.stop="emit('openBrowser', browser.browserId)"
        ><Icon name="globe" size="sm" /></button>
        <span v-else-if="browser" class="thread-row-side is-still" @click.stop="onRowOpen"><Icon name="globe" size="sm" /></span>
        <span v-else-if="sharedCount > 1" class="thread-row-side is-still" @click.stop="onRowOpen"><Icon name="folder-closed" size="sm" /></span>
      </span>
      <span class="thread-row-status">
        <span class="thread-status-dot" :class="'is-' + thread.status" aria-hidden="true" />
        <span class="thread-status-label">{{ statusLabel }}</span>
      </span>
      <span class="thread-row-end">
        <span class="thread-row-time" aria-hidden="true">{{ time }}</span>
      </span>
      <span v-if="progressLine" class="thread-row-progress" :class="{ 'is-warning': progressLine.tone === 'warning' }" aria-hidden="true">{{ progressLine.text }}</span>
      <div v-if="prItems.length > 0" class="thread-row-prs">
        <button
          v-for="pr in prItems"
          :key="pr.url"
          type="button"
          class="thread-row-pr"
          :class="`is-${pr.state ?? 'unknown'}`"
          :tabindex="focusable ? 0 : -1"
          :aria-label="prLabel(pr)"
          @click.stop="openPullRequest(pr.url)"
        >
          <span class="thread-row-pr-icon"><Icon :name="pullRequestIcon(pr.state ?? '')" size="sm" /></span>
          <span class="thread-row-pr-label">{{ prLabel(pr) }}</span>
        </button>
        <span v-if="extraPrCount > 0" class="thread-row-pr-extra">+{{ extraPrCount }}</span>
      </div>
    </template>
    <Teleport to="body">
      <Transition name="ui-menu-pop">
        <ThreadHoverCard
          v-if="hoverCardOpen && !compact"
          :ref="setHoverCardEl"
          :thread="thread"
          :roles="roles"
          :now="now"
          :worktree="worktree"
          :shared-count="sharedCount"
          :style="hoverCardStyle"
          @mouseenter="cancelHoverCardClose"
          @mouseleave="scheduleHoverCardClose"
        />
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
.thread-row {
  position: relative;
  display: grid;
  --thread-time: 42px;
  grid-template-columns: 14px minmax(0, 1fr) auto var(--thread-time);
  align-items: center;
  column-gap: 10px;
  row-gap: 3px;
  padding: 4px var(--space-2);
  border-radius: var(--radius-sm);
  font-size: var(--text-sm);
  content-visibility: auto;
  contain-intrinsic-block-size: auto 60px;
}
.thread-row:not(.is-compact) + .thread-row:not(.is-compact) { margin-top: 2px; }
.thread-row.is-compact {
  grid-template-columns: 14px minmax(0, 1fr) 104px var(--thread-time);
  row-gap: 0;
  height: 30px;
  padding: 0 var(--space-2);
}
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
.thread-row > .thread-row-role {
  grid-column: 1;
  grid-row: 1;
  display: flex;
  align-items: center;
  height: 22px;
  justify-content: center;
  position: relative;
  pointer-events: auto;
  cursor: pointer;
}
.thread-row-name {
  grid-column: 2;
  grid-row: 1;
  display: flex;
  align-items: center;
  gap: var(--space-1);
  min-width: 0;
  height: 22px;
  line-height: 22px;
}
.thread-row-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 450;
}
.thread-row-status {
  grid-column: 3;
  grid-row: 1;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  flex: none;
  color: var(--color-text-muted);
  font-size: var(--text-2xs);
  line-height: 22px;
  white-space: nowrap;
}
.thread-status-dot {
  width: 5px;
  height: 5px;
  flex: none;
  border-radius: 50%;
  background: var(--color-text-muted);
}
.thread-status-dot.is-working { background: var(--color-accent); }
.thread-status-dot.is-waiting_on_you,
.thread-status-dot.is-interrupted { background: var(--color-warning); }
.thread-status-dot.is-failed { background: var(--color-danger); }
.thread-row-progress {
  grid-column: 2 / 5;
  min-width: 0;
  font-size: var(--text-xs);
  line-height: 16px;
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-row-progress.is-warning { color: var(--color-warning); }
.thread-row-prs {
  grid-column: 2 / 5;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  column-gap: 10px;
  row-gap: 4px;
  min-width: 0;
}
.thread-row-pr {
  position: relative;
  z-index: 1;
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 18px;
  padding: 1px 4px;
  border: 0;
  border-radius: 5px;
  background: none;
  color: var(--color-text-muted);
  font-size: var(--text-2xs);
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
}
button.thread-row-pr:hover { background: var(--color-fill-1); }
button.thread-row-pr:hover .thread-row-pr-label { color: var(--color-text); }
.thread-row-pr:focus-visible { outline: 1.5px solid var(--color-accent); outline-offset: 0; }
.thread-row-pr-icon { display: inline-flex; flex: none; }
.thread-row-pr-icon :deep(svg) { width: 12px; height: 12px; display: block; }
.thread-row-pr.is-open .thread-row-pr-icon { color: var(--color-pr-open); }
.thread-row-pr.is-merged .thread-row-pr-icon { color: var(--color-pr-merged); }
.thread-row-pr.is-closed .thread-row-pr-icon { color: var(--color-pr-closed); }
.thread-row-pr.is-draft .thread-row-pr-icon,
.thread-row-pr.is-unknown .thread-row-pr-icon { color: var(--color-pr-draft); }
.thread-row-pr-extra {
  font-size: var(--text-2xs);
  color: var(--color-text-muted);
  line-height: 1;
}
.thread-row-side {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: var(--radius-xs);
  background: none;
  color: var(--color-text-muted);
  cursor: pointer;
}
.thread-row-browser { height: 20px; }
.thread-row .thread-row-side:is(button, .is-still) { pointer-events: auto; }
button.thread-row-side:hover { background: var(--color-fill-3); color: var(--color-text); }
.thread-row.is-compact .thread-row-role {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--color-text-muted);
}
.thread-row-role.is-note { margin-right: -8px; }
.thread-row-role.is-warning { color: var(--color-warning); }
.thread-row.is-compact .thread-row-role > span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.thread-row-end {
  grid-column: 4;
  grid-row: 1;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  width: 100%;
  height: 22px;
}
.thread-row-time {
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  line-height: 22px;
}
</style>
