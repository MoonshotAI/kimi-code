<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectRole, AppProjectThread, AppProjectThreadPullRequest, AppProjectWorktree } from '../../core/api';
import { Icon, Menu } from '../../ui';
import { pullRequestIcon } from '../worktree/sessionDirectoryDisplay';
import RoleIcon from './RoleIcon.vue';
import { threadPlace, threadRole, threadRoleName, threadStatusLabel, threadTime } from './threadPresentation';

const props = withDefaults(
  defineProps<{
    thread: AppProjectThread;
    roles?: readonly AppProjectRole[];
    now?: number;
    worktree?: AppProjectWorktree;
    sharedCount?: number;
  }>(),
  { roles: () => [], now: () => Date.now(), worktree: undefined, sharedCount: 0 },
);

const { t, locale } = useI18n();

const PR_STATE_KEY: Record<NonNullable<AppProjectThreadPullRequest['state']>, string> = {
  open: 'diff.prOpen',
  draft: 'diff.prDraft',
  merged: 'diff.prMerged',
  closed: 'diff.prClosed',
};

type Mark = 'done' | 'now' | 'todo';

const role = computed(() => threadRole(props.thread, props.roles));
const roleName = computed(() => threadRoleName(props.thread, props.roles));
const statusLabel = computed(() => threadStatusLabel(t, props.thread.status));
const time = computed(() => threadTime(t, locale.value, props.thread.updatedAt, props.now));
const place = computed(() => threadPlace(t, locale.value, props.thread, { worktree: props.worktree }));
const workspacePath = computed(() => props.thread.workspace?.path ?? '');
const displayPath = computed(() => workspacePath.value.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~'));
const placeLabel = computed(() =>
  props.sharedCount > 1 && props.thread.workspace?.kind !== 'worktree'
    ? t('projects.place.sharedWith', { n: props.sharedCount })
    : place.value.text);
const description = computed(() => {
  const thread = props.thread;
  const text = thread.status === 'working'
    ? thread.brief || thread.turnIntro || ''
    : thread.lastSummary || thread.statusNote || thread.brief;
  return text.trim();
});
const steps = computed(() => (props.thread.status === 'working' ? (props.thread.turnProgress ?? []) : []));
const turnIntro = computed(() => props.thread.turnIntro?.trim() ?? '');

function mark(step: NonNullable<AppProjectThread['turnProgress']>[number]): Mark {
  if (step.status === 'completed') return 'done';
  return step.status === 'in_progress' ? 'now' : 'todo';
}

function prNumberLabel(pr: AppProjectThreadPullRequest): string {
  return pr.kind === 'mr' ? `!${pr.number}` : `#${pr.number}`;
}

function prStateLabel(pr: AppProjectThreadPullRequest): string {
  return pr.state === null ? '' : t(PR_STATE_KEY[pr.state]);
}

function openPullRequest(url: string): void {
  window.open(url, '_blank', 'noopener');
}
</script>

<template>
  <Menu
    class="thread-hover-card ui-menu-floating"
    data-thread-hover-card
    role="dialog"
    :register="false"
    :aria-label="thread.title"
  >
    <div class="thc-section thc-header">
      <div class="thc-title">{{ thread.title }}</div>
      <div class="thc-meta">
        <span class="thc-dot" :class="'is-' + thread.status" aria-hidden="true" />
        <span class="thc-status">{{ statusLabel }}</span>
        <template v-if="roleName">
          <span class="thc-sep" aria-hidden="true">·</span>
          <RoleIcon :icon="role?.icon" :color="role?.color" :size="13" />
          <span class="thc-role-name">{{ roleName }}</span>
        </template>
        <template v-if="time">
          <span class="thc-sep" aria-hidden="true">·</span>
          <span class="thc-time">{{ time }}</span>
        </template>
      </div>
      <p v-if="description" class="thc-desc">{{ description }}</p>
    </div>
    <div v-if="placeLabel || workspacePath" class="thc-section thc-place" :class="{ 'is-warning': place.tone === 'warning' }">
      <div class="thc-place-head">
        <Icon :name="place.icon" size="sm" />
        <span class="thc-place-label">{{ placeLabel }}</span>
      </div>
      <div v-if="workspacePath" class="thc-path">{{ displayPath }}</div>
    </div>
    <section v-if="steps.length > 0" class="thc-section thc-progress" :aria-label="t('projects.steps.label')">
      <p v-if="turnIntro !== '' && turnIntro !== description" class="thc-intro">{{ turnIntro }}</p>
      <ol class="thc-steps">
        <li
          v-for="(step, index) in steps"
          :key="index"
          :class="`is-${mark(step)}`"
          :data-step-mark="mark(step)"
          :aria-current="mark(step) === 'now' ? 'step' : undefined"
        >
          <svg class="thc-mark" viewBox="0 0 14 14" aria-hidden="true">
            <template v-if="mark(step) === 'done'">
              <circle cx="7" cy="7" r="6.25" fill="none" stroke="currentColor" stroke-width="1.25" />
              <path d="M4.4 7.2 6.2 9 9.6 5.3" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" />
            </template>
            <template v-else-if="mark(step) === 'now'">
              <circle cx="7" cy="7" r="6.25" fill="none" stroke="currentColor" stroke-width="1.25" />
              <g class="thc-dots" fill="currentColor">
                <circle cx="4.4" cy="7" r=".95" />
                <circle cx="7" cy="7" r=".95" />
                <circle cx="9.6" cy="7" r=".95" />
              </g>
            </template>
            <circle v-else cx="7" cy="7" r="6.25" fill="none" stroke="currentColor" stroke-width="1.25" stroke-dasharray="2.2 1.9" />
          </svg>
          <span class="thc-step-text">{{ step.content }}</span>
        </li>
      </ol>
    </section>
    <div v-if="thread.pullRequests?.length" class="thc-section thc-prs">
      <button
        v-for="pr in thread.pullRequests"
        :key="pr.url"
        type="button"
        class="thc-pr"
        :class="`is-${pr.state ?? 'unknown'}`"
        @click.stop="openPullRequest(pr.url)"
      >
        <span class="thc-pr-icon"><Icon :name="pullRequestIcon(pr.state ?? '')" size="sm" /></span>
        <span class="thc-pr-label">
          <span class="thc-pr-num">{{ prNumberLabel(pr) }}</span>
          <span v-if="prStateLabel(pr)" class="thc-pr-state">{{ prStateLabel(pr) }}</span>
        </span>
        <span v-if="pr.title" class="thc-pr-title">{{ pr.title }}</span>
      </button>
    </div>
  </Menu>
</template>

<style scoped src="../lib/hover-card.css"></style>
<style scoped>
.thread-hover-card.ui-menu {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: 360px;
  min-width: 260px;
  max-width: 100%;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 14px var(--space-4);
  color: var(--color-text);
  font-family: var(--font-ui);
  user-select: none;
}
.thc-section { min-width: 0; }
.thc-section + .thc-section {
  margin-top: 10px;
  padding-top: 10px;
  border-top: var(--p-hairline) solid var(--color-line);
}
.thc-title {
  min-width: 0;
  color: var(--color-text-strong);
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.thc-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: var(--space-1);
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
}
.thc-dot {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 50%;
  background: var(--color-text-muted);
}
.thc-dot.is-working { background: var(--color-accent); }
.thc-dot.is-waiting_on_you,
.thc-dot.is-interrupted { background: var(--color-warning); }
.thc-dot.is-failed { background: var(--color-danger); }
.thc-sep { color: var(--color-text-faint); }
.thc-meta :deep(.role-icon) { margin-left: 2px; }
.thc-desc {
  margin: var(--space-2) 0 0;
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 1.5;
  overflow-wrap: anywhere;
  user-select: text;
}
.thc-place {
  display: grid;
  gap: 4px;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
}
.thc-place-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}
.thc-place-head > .kw-icon { flex: none; color: var(--color-text-faint); }
.thc-place-label { min-width: 0; overflow-wrap: anywhere; }
.thc-place.is-warning,
.thc-place.is-warning .thc-place-head > .kw-icon { color: var(--color-warning); }
.thc-path {
  min-width: 0;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: 18px;
  white-space: normal;
  overflow-wrap: anywhere;
  word-break: normal;
}
.thc-intro {
  display: -webkit-box;
  margin: 0 0 var(--space-2);
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.thc-steps {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.thc-steps li {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  line-height: 19px;
}
.thc-steps li.is-now { color: var(--color-text); }
.thc-steps li.is-now .thc-mark { color: var(--color-accent); }
.thc-mark { flex: none; width: 14px; height: 14px; margin-top: 2px; }
.thc-steps li.is-todo .thc-mark { color: var(--color-text-faint); }
.thc-step-text {
  min-width: 0;
  overflow-wrap: anywhere;
  white-space: normal;
  user-select: text;
}
.thc-steps li.is-now .thc-step-text { font-weight: var(--weight-medium); }
.thc-dots { animation: thc-pulse 1.6s ease-in-out infinite; }
@keyframes thc-pulse { 50% { opacity: 0.35; } }
.thc-prs {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.thc-pr {
  display: grid;
  grid-template-columns: 14px minmax(0, 1fr);
  align-items: center;
  column-gap: 6px;
  row-gap: 2px;
  width: calc(100% + 12px);
  margin: 0 -6px;
  padding: 3px 6px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: 18px;
  text-align: left;
  cursor: pointer;
}
.thc-pr:hover { background: var(--color-fill-1); color: var(--color-text); }
.thc-pr:focus-visible { outline: 1.5px solid var(--color-accent); outline-offset: 0; }
.thc-pr-icon { display: inline-flex; grid-column: 1; grid-row: 1; align-items: center; }
.thc-pr-icon :deep(svg) { display: block; width: 13px; height: 13px; }
.thc-pr.is-open .thc-pr-icon { color: var(--color-pr-open); }
.thc-pr.is-merged .thc-pr-icon { color: var(--color-pr-merged); }
.thc-pr.is-closed .thc-pr-icon { color: var(--color-pr-closed); }
.thc-pr.is-draft .thc-pr-icon,
.thc-pr.is-unknown .thc-pr-icon { color: var(--color-pr-draft); }
.thc-pr-label {
  display: flex;
  align-items: baseline;
  grid-column: 2;
  grid-row: 1;
  gap: 5px;
  min-width: 0;
}
.thc-pr-num { font-weight: var(--weight-medium); }
.thc-pr-title {
  grid-column: 2;
  grid-row: 2;
  min-width: 0;
  color: var(--color-text-muted);
  line-height: 1.45;
  overflow-wrap: anywhere;
  white-space: normal;
  user-select: text;
}
@media (prefers-reduced-motion: reduce) {
  .thc-dots { animation: none; }
}
</style>
