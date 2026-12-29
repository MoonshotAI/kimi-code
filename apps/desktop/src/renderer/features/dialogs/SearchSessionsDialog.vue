<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { Session, WorkspaceView } from '../../core/client/types';
import { escapeHtml, escapeRegExp, highlightHtml, pathSearchKey, snippet } from '../../core/lib';
import type { SidebarProject } from '../../client/stores';
import { projectIconName, roleColorVar } from '../projects/roleIcons';
import { Dialog, Icon, IconButton, Input, isImeKeyEvent, Kbd } from '../../ui';

const { t } = useI18n();

const props = defineProps<{
  sessions: Session[];
  workspaces: WorkspaceView[];
  activeId: string;
  projects?: readonly SidebarProject[];
}>();

const emit = defineEmits<{
  select: [id: string];
  selectWorkspace: [id: string];
  close: [];
}>();

const open = ref(true);

const query = ref('');
const inputRef = ref<InstanceType<typeof Input> | null>(null);
const listRef = ref<HTMLElement | null>(null);

interface Hit {
  session: Session;
  title: string;
  place: string;
  project?: SidebarProject;
  inTitle: boolean;
  inWorkspace: boolean;
  /** Only the conversation text matched, so the title yields width to the snippet. */
  contentOnly: boolean;
  snippetText: string;
}

interface WorkspaceHit {
  workspace: WorkspaceView;
  inName: boolean;
  inPath: boolean;
}

interface SectionHead {
  label: string;
  count?: number;
}

type Item =
  | { kind: 'workspace'; key: string; section?: SectionHead; hit: WorkspaceHit }
  | { kind: 'session'; key: string; section?: SectionHead; hit: Hit };

const RESULT_CAP = 200;
const EMPTY_QUERY_WORKSPACE_CAP = 4;
const WORKSPACE_RESULT_CAP = 50;
const SNIPPET_RADIUS = 40;
const CONTENT_ONLY_SNIPPET_LEAD = 6;

type Filter = 'all' | 'workspace' | 'session';
const FILTERS: Filter[] = ['all', 'workspace', 'session'];
const filter = ref<Filter>('all');
const filterLabels = computed<Record<Filter, string>>(() => ({
  all: t('sidebar.searchFilterAll'),
  workspace: t('sidebar.searchFilterWorkspaces'),
  session: t('sidebar.searchFilterSessions'),
}));

const projectById = computed(() => new Map(props.projects?.map((project) => [project.id, project])));

type StatusDot = 'pending' | 'running' | 'failed' | 'unread';

/** The dot on a session icon; `status` already carries the sidebar's priority. */
function statusDot(session: Session): { kind: StatusDot; label?: string } | null {
  switch (session.status) {
    case 'awaiting-approval':
      return { kind: 'pending', label: t('workspace.awaitingPermission') };
    case 'awaiting-question':
      return { kind: 'pending', label: t('workspace.awaitingAnswer') };
    case 'running':
      return { kind: 'running' };
    case 'aborted':
      return { kind: 'failed', label: t('workspace.aborted') };
    case 'unread':
      return { kind: 'unread' };
    default:
      return null;
  }
}

function cycleFilter(delta: number): void {
  const i = FILTERS.indexOf(filter.value);
  filter.value = FILTERS[(i + delta + FILTERS.length) % FILTERS.length]!;
}

const items = computed<Item[]>(() => {
  const q = query.value.trim().toLowerCase();
  const kind = filter.value;
  const workspaces: Item[] = [];
  const source = kind === 'session' ? [] : props.workspaces;
  if (q.length === 0) {
    // The "all" view shows a few recent projects; the project filter lists every one.
    const cap = kind === 'workspace' ? WORKSPACE_RESULT_CAP : EMPTY_QUERY_WORKSPACE_CAP;
    for (const w of source.slice(0, cap)) {
      workspaces.push({ kind: 'workspace', key: `ws:${w.id}`, hit: { workspace: w, inName: false, inPath: false } });
    }
  } else {
    for (const w of source) {
      const inName = w.name.toLowerCase().includes(q);
      const inPath = pathSearchKey(w.shortPath).includes(pathSearchKey(q));
      if (!inName && !inPath) continue;
      workspaces.push({ kind: 'workspace', key: `ws:${w.id}`, hit: { workspace: w, inName, inPath } });
      if (workspaces.length >= WORKSPACE_RESULT_CAP) break;
    }
  }
  const sessions: Item[] = [];
  for (const s of kind === 'workspace' ? [] : props.sessions) {
    const project = s.projectId === undefined ? undefined : projectById.value.get(s.projectId);
    const isMainChat = project?.coordinatorSessionId === s.id;
    const title = (isMainChat ? project?.name : s.title) ?? '';
    const last = s.lastPrompt ?? '';
    const ws = (isMainChat ? s.workspaceName : project?.name ?? s.workspaceName) ?? '';
    const inTitle = q.length > 0 && title.toLowerCase().includes(q);
    const inLast = q.length > 0 && last.toLowerCase().includes(q);
    const inWorkspace = q.length > 0 && ws.toLowerCase().includes(q);
    if (q.length > 0 && !inTitle && !inLast && !inWorkspace) continue;
    const contentOnly = inLast && !inTitle;
    sessions.push({
      kind: 'session',
      key: `s:${s.id}`,
      hit: {
        session: s,
        title,
        place: ws || (s.workspaceId ?? ''),
        project,
        inTitle,
        inWorkspace,
        contentOnly,
        // Before a query is typed the row only names its project.
        snippetText: q.length > 0 && last ? snippet(last, query.value, SNIPPET_RADIUS, contentOnly ? CONTENT_ONLY_SNIPPET_LEAD : SNIPPET_RADIUS) : '',
      },
    });
    if (sessions.length >= RESULT_CAP) break;
  }
  // Group labels only when both kinds are listed. The default view lists just a
  // few recent projects, so it shows no counts.
  if (workspaces.length > 0 && sessions.length > 0) {
    workspaces[0]!.section = q.length > 0
      ? { label: filterLabels.value.workspace, count: workspaces.length }
      : { label: t('sidebar.searchRecentWorkspaces') };
    sessions[0]!.section = q.length > 0
      ? { label: filterLabels.value.session, count: sessions.length }
      : { label: t('sidebar.searchRecentSessions') };
  }
  return [...workspaces, ...sessions];
});

const selectedIndex = ref(0);

watch([query, filter], () => {
  selectedIndex.value = 0;
  if (listRef.value) listRef.value.scrollTop = 0;
});

function clampIndex(i: number): number {
  const len = items.value.length;
  if (len === 0) return 0;
  return Math.max(0, Math.min(len - 1, i));
}

async function scrollSelectedIntoView(): Promise<void> {
  await nextTick();
  const el = listRef.value?.querySelector<HTMLElement>('[aria-selected="true"]');
  el?.scrollIntoView({ block: 'nearest' });
  // The first row sits under a group label, so bring that back into view too.
  if (selectedIndex.value === 0 && listRef.value) listRef.value.scrollTop = 0;
}

function move(delta: number): void {
  selectedIndex.value = clampIndex(selectedIndex.value + delta);
  void scrollSelectedIntoView();
}

function openHit(id: string): void {
  emit('select', id);
  emit('close');
}

function openWorkspaceHit(id: string): void {
  emit('selectWorkspace', id);
  emit('close');
}

function clearQuery(): void {
  query.value = '';
  inputRef.value?.focus();
}

/** Close takes the place of clear, so the second click of a double-click on clear must not close the dialog. */
function onCloseClick(event: MouseEvent): void {
  if (event.detail > 1) return;
  closeDialog();
}

function closeDialog(): void {
  open.value = false;
  emit('close');
}

function openSelected(): void {
  const item = items.value[selectedIndex.value];
  if (!item) return;
  if (item.kind === 'workspace') openWorkspaceHit(item.hit.workspace.id);
  else openHit(item.hit.session.id);
}

function focusInput(): HTMLElement | null {
  return inputRef.value?.el ?? null;
}

function onKeydown(e: KeyboardEvent): void {
  if (isImeKeyEvent(e)) {
    if (e.key === 'Escape') e.stopPropagation();
    return;
  }
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    move(1);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    move(-1);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    openSelected();
  } else if (e.key === 'Tab' && query.value.length > 0) {
    // With text Tab switches the type, so stop it before the dialog's focus
    // trap; with an empty box it moves focus as usual.
    e.preventDefault();
    e.stopPropagation();
    cycleFilter(e.shiftKey ? -1 : 1);
  } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && query.value.length === 0) {
    // With an empty box ← / → switch the type; with text they move the caret.
    e.preventDefault();
    cycleFilter(e.key === 'ArrowLeft' ? -1 : 1);
  }
}

/**
 * Split a path into a shrinkable head and a fixed tail (last segment) so a
 * long path ellipsizes in the middle and keeps the project folder visible.
 * Highlight ranges are computed on the whole path, so a match that spans the
 * split is still marked on both sides.
 */
function pathParts(path: string, q: string): { head: string; tail: string } {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  const split = cut > 0 ? cut : 0;
  const ranges: Array<[number, number]> = [];
  const needle = q.trim();
  if (needle.length > 0) {
    const source = escapeRegExp(needle).replaceAll('\\\\', '/').replaceAll('/', '[\\\\/]');
    for (const m of path.matchAll(new RegExp(source, 'gi'))) {
      if (m[0].length > 0) ranges.push([m.index, m.index + m[0].length]);
    }
  }
  const slice = (from: number, to: number): string => {
    let out = '';
    let pos = from;
    for (const [s, e] of ranges) {
      const a = Math.max(s, from);
      const b = Math.min(e, to);
      if (a >= b) continue;
      out += escapeHtml(path.slice(pos, a)) + `<mark>${escapeHtml(path.slice(a, b))}</mark>`;
      pos = b;
    }
    return out + escapeHtml(path.slice(pos, to));
  };
  return { head: slice(0, split), tail: slice(split, path.length) };
}

const trimmedQuery = computed(() => query.value.trim());

onMounted(() => {
  inputRef.value?.focus();
});
</script>

<template>
  <Dialog
    v-model:open="open"
    :aria-label="t('sidebar.searchPlaceholder')"
    size="lg"
    hide-close
    :padded="false"
    panel-class="sd-dialog"
    :initial-focus="focusInput"
    @close="emit('close')"
  >
    <div class="sd-body">
      <div class="sd-search">
        <Icon class="sd-search-icon" name="search" />
        <Input
          ref="inputRef"
          v-model="query"
          variant="borderless"
          :placeholder="t('sidebar.searchInputPlaceholder')"
          autocomplete="off"
          spellcheck="false"
          @keydown="onKeydown"
        />
        <div class="sd-search-actions">
          <IconButton
            v-if="query.length > 0"
            class="sd-clear"
            size="sm"
            tabindex="-1"
            :label="t('sidebar.searchClear')"
            :tooltip="t('sidebar.searchClear')"
            @click="clearQuery"
          >
            <Icon name="close-filled" />
          </IconButton>
          <IconButton
            v-else
            class="sd-close"
            size="sm"
            :label="t('common.close')"
            :tooltip="t('common.close')"
            @click="onCloseClick"
          >
            <Icon name="close" />
          </IconButton>
        </div>
      </div>

      <div class="sd-filter">
        <div class="sd-tabs" role="tablist">
          <button
            v-for="f in FILTERS"
            :key="f"
            type="button"
            class="sd-tab"
            :class="{ on: filter === f }"
            role="tab"
            tabindex="-1"
            :aria-selected="filter === f"
            @mousedown.prevent
            @click="filter = f"
          >
            {{ filterLabels[f] }}
          </button>
        </div>
        <span v-if="trimmedQuery" class="sd-count">{{ t('sidebar.searchResultCount', { count: items.length }) }}</span>
      </div>

      <div ref="listRef" class="sd-list" role="listbox">
        <template v-if="items.length > 0">
          <template v-for="(item, i) in items" :key="item.key">
            <div v-if="item.section" class="sd-section" aria-hidden="true">
              <span class="sd-section-label">{{ item.section.label }}</span>
              <span v-if="item.section.count !== undefined" class="sd-section-count">{{ item.section.count }}</span>
            </div>
            <button
              v-if="item.kind === 'workspace'"
              class="sd-row sd-row-ws"
              :class="{ on: i === selectedIndex }"
              role="option"
              :aria-selected="i === selectedIndex"
              @click="openWorkspaceHit(item.hit.workspace.id)"
              @mousemove="selectedIndex = i"
            >
              <Icon class="sd-icon" name="folder-closed" />
              <!-- eslint-disable vue/no-v-html -- highlightHtml / pathParts escape the source before injecting <mark>. -->
              <span class="sd-title sd-ws-name" v-html="highlightHtml(item.hit.workspace.name, item.hit.inName ? query : '')"></span>
              <span class="sd-sub sd-ws-path">
                <span class="sd-path-head" v-html="pathParts(item.hit.workspace.shortPath, item.hit.inPath ? query : '').head"></span>
                <span class="sd-path-tail" v-html="pathParts(item.hit.workspace.shortPath, item.hit.inPath ? query : '').tail"></span>
              </span>
              <!-- eslint-enable vue/no-v-html -->
            </button>
            <button
              v-else
              class="sd-row"
              :class="{ on: i === selectedIndex }"
              role="option"
              :aria-selected="i === selectedIndex"
              @click="openHit(item.hit.session.id)"
              @mousemove="selectedIndex = i"
            >
              <span class="sd-icon sd-session-icon">
                <Icon
                  :name="item.hit.project ? projectIconName(item.hit.project.icon) : 'message'"
                  :style="item.hit.project?.color ? { color: roleColorVar(item.hit.project.color) } : undefined"
                />
                <span
                  v-if="statusDot(item.hit.session)"
                  class="sd-dot"
                  :class="`sd-dot--${statusDot(item.hit.session)!.kind}`"
                  :role="statusDot(item.hit.session)!.label ? 'img' : undefined"
                  :aria-label="statusDot(item.hit.session)!.label"
                ></span>
              </span>
              <!-- eslint-disable vue/no-v-html -- highlightHtml escapes the source before injecting <mark>. -->
              <span
                class="sd-title"
                :class="{ 'sd-title--narrow': item.hit.contentOnly }"
                v-html="highlightHtml(item.hit.title, item.hit.inTitle ? query : '')"
              ></span>
              <span class="sd-sub">
                <span
                  class="sd-meta-ws"
                  :class="{ 'sd-meta-ws--capped': item.hit.snippetText }"
                  v-html="highlightHtml(item.hit.place, item.hit.inWorkspace ? query : '')"
                ></span>
                <template v-if="item.hit.snippetText">
                  <span class="sd-meta-sep" aria-hidden="true">｜</span>
                  <span class="sd-meta-snippet" v-html="highlightHtml(item.hit.snippetText, query)"></span>
                </template>
              </span>
              <!-- eslint-enable vue/no-v-html -->
              <span class="sd-tail">
                <template v-if="item.hit.session.pullRequest">
                  <span class="sd-pr">PR #{{ item.hit.session.pullRequest.number }}</span>
                  <span aria-hidden="true">｜</span>
                </template>
                <span class="sd-time">{{ item.hit.session.time }}</span>
              </span>
            </button>
          </template>
        </template>
        <div v-else class="sd-empty">
          <span class="sd-empty-well"><Icon name="search" /></span>
          <span class="sd-empty-title">
            {{ trimmedQuery ? t('sidebar.searchNoResultsFor', { query: trimmedQuery }) : t('sidebar.searchEmpty') }}
          </span>
        </div>
      </div>

      <div class="sd-foot" aria-hidden="true">
        <span class="sd-hint">
          {{ t('sidebar.searchHintSelect') }}
          <span class="sd-keys"><Kbd :keys="['arrowup']" /><Kbd :keys="['arrowdown']" /></span>
        </span>
        <span class="sd-hint">
          {{ t('sidebar.searchHintSwitchType') }}
          <span class="sd-keys">
            <Kbd v-if="query.length > 0" :keys="['tab']" />
            <template v-else><Kbd :keys="['arrowleft']" /><Kbd :keys="['arrowright']" /></template>
          </span>
        </span>
        <span class="sd-hint">{{ t('sidebar.searchHintOpen') }}<Kbd :keys="['enter']" /></span>
        <span class="sd-hint">{{ t('sidebar.searchHintClose') }}<Kbd :keys="['escape']" /></span>
      </div>
    </div>
  </Dialog>
</template>

<style scoped>
/*
 * Global search (Figma 10 · 搜索 2.0).
 * Alignment lines: icons / group labels / keycaps at x16, text at x40.
 */
.sd-body {
  --sd-lh-b2: calc(20px + var(--ui-shift));
  --sd-lh-c1: calc(18px + var(--ui-shift));
  --sd-ic: calc(18px + var(--ui-shift));
  display: flex;
  flex-direction: column;
  min-height: 0;
  /* Dialog grows with its content up to 520 (about 12 rows), then only the list scrolls. */
  max-height: calc(min(520px, 100vh - var(--space-8) * 2) - 1px);
  font-family: var(--font-ui);
}

/* ── Search row: 48 = IconButton 26 + 11 above/below ── */
.sd-search {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  height: 48px;
  padding: 0 11px 0 var(--space-4);
}

/* ── Type filter: 36 = 0 + tab 26 + 10, tucked under the search row; tab fill starts at x16 ── */
.sd-filter {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--space-1);
  padding: 0 var(--space-4) calc(var(--space-2) + var(--space-05));
  border-bottom: var(--p-hairline) solid var(--color-line);
}
.sd-tabs {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: var(--space-1);
}
.sd-tab {
  flex: none;
  padding: var(--space-1) calc(var(--space-2) + var(--space-05));
  border: none;
  border-radius: var(--radius-full);
  background: none;
  cursor: pointer;
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: var(--sd-lh-c1);
  color: var(--color-text-muted);
  white-space: nowrap;
}
.sd-tab:hover { background: var(--color-hover); }
.sd-tab.on {
  background: var(--color-fill-1);
  color: var(--color-text);
  font-weight: var(--weight-medium);
}
.sd-count {
  flex: none;
  font-size: var(--text-xs);
  line-height: var(--sd-lh-c1);
  color: var(--color-text-faint);
  white-space: nowrap;
}
.sd-search-icon {
  flex: none;
  width: var(--sd-ic);
  height: var(--sd-ic);
  color: var(--color-text-faint);
}
.sd-search :deep(.ui-input) {
  flex: 1;
  min-width: 0;
  height: auto;
  font-size: var(--text-base);
  line-height: var(--sd-lh-b2);
  color: var(--color-text);
}
.sd-search :deep(.ui-input__control)::placeholder { color: var(--color-text-faint); }
.sd-search-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 2px;
}
.sd-search-actions :deep(svg) { width: 18px; height: 18px; }
.sd-clear { color: var(--color-text-faint); }
.sd-clear:hover { background: var(--color-hover); color: var(--color-text-muted); }
.sd-close { color: var(--color-text); }
.sd-close:hover { background: var(--color-hover); color: var(--color-text); }

/* ── Results ── */
.sd-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  padding: var(--space-2);
}
.sd-section {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 5px var(--space-2);
  font-size: var(--text-xs);
  line-height: var(--sd-lh-c1);
  color: var(--color-text-faint);
  user-select: none;
}
.sd-section-label { flex: 1; min-width: 0; }
.sd-section-count { flex: none; }
/* Groups sit 8 apart; rows 1 apart, with no gap under a group label. */
.sd-section:not(:first-child) { margin-top: var(--space-2); }
.sd-row + .sd-row { margin-top: 1px; }

.sd-row {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  width: 100%;
  padding: var(--space-1-5) var(--space-2);
  border: none;
  border-radius: var(--radius-md);
  background: none;
  cursor: pointer;
  text-align: left;
  font-family: var(--font-ui);
  color: var(--color-text);
}
/* Hover moves the selection, so both states share one fill (F1). */
.sd-row.on,
.sd-row:focus-visible {
  outline: none;
  background: var(--color-hover);
}
.sd-icon {
  flex: none;
  width: var(--sd-ic);
  height: var(--sd-ic);
  color: var(--color-text);
}
.sd-session-icon { position: relative; }
.sd-session-icon :deep(svg) {
  display: block;
  width: 100%;
  height: 100%;
}
/*
 * Status dot: 6 at the icon's top-right corner inside a 1.5 ring. The ring
 * repaints the row's own fill, so it blends in on hover and selection too.
 */
.sd-dot {
  position: absolute;
  top: -1.5px;
  right: -1.5px;
  width: 9px;
  height: 9px;
  border-radius: var(--radius-full);
  background: var(--color-surface-raised);
}
.sd-row.on .sd-dot,
.sd-row:focus-visible .sd-dot {
  background: linear-gradient(var(--color-hover), var(--color-hover)), var(--color-surface-raised);
}
.sd-dot::after {
  content: '';
  position: absolute;
  inset: 1.5px;
  border-radius: var(--radius-full);
  background: var(--color-text-faint);
}
.sd-dot--pending::after { background: var(--color-warning); }
.sd-dot--failed::after { background: var(--color-danger); }
.sd-dot--unread::after { background: var(--color-accent); }
.sd-dot--running::after { animation: sd-dot-blink 1.2s ease-in-out infinite; }
@keyframes sd-dot-blink {
  0%, 100% { opacity: 0.3; }
  50% { opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .sd-dot--running::after { animation: none; }
}
/*
 * One line: title, then path or "project｜snippet" 8 after it, "PR｜time" at the
 * right edge. When space runs out the snippet gives way first, then the project
 * name, then the title; the PR number and time are always shown in full.
 */
.sd-title {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 360px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-base);
  line-height: var(--sd-lh-b2);
  color: var(--color-text);
}
.sd-title--narrow { max-width: 200px; }
.sd-sub {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  align-items: center;
  margin-left: var(--space-05);
  white-space: nowrap;
  font-size: var(--text-xs);
  line-height: var(--sd-lh-c1);
  color: var(--color-text-faint);
}
.sd-tail {
  flex: none;
  display: flex;
  /* With the row's 6 gap: 16 clear of a truncated project name. */
  margin-left: 10px;
  white-space: nowrap;
  font-size: var(--text-xs);
  line-height: var(--sd-lh-c1);
  color: var(--color-text-faint);
}
.sd-meta-ws {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* Leave room for the snippet that follows. */
.sd-meta-ws--capped {
  flex: none;
  max-width: 40%;
}
.sd-meta-sep { flex: none; }
.sd-meta-snippet {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* Path: middle ellipsis — head shrinks, last folder stays. */
.sd-path-head {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sd-path-tail {
  flex: none;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Match highlight: accent text, no background. */
.sd-row :deep(mark) {
  background: none;
  color: var(--color-accent);
}

/* ── Empty ── */
.sd-empty {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-8) var(--space-4);
}
.sd-empty-well {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: var(--radius-md);
  background: var(--color-fill-1);
  color: var(--color-text-muted);
}
.sd-empty-well :deep(svg) { width: 16px; height: 16px; }
.sd-empty-title {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-base);
  line-height: var(--sd-lh-b2);
  font-weight: var(--weight-medium);
  color: var(--color-text);
}

/* ── Footer: 40 = 11 + keycap 18 + 11 ── */
.sd-foot {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--space-5);
  padding: 11px var(--space-4);
  border-top: var(--p-hairline) solid var(--color-line);
  font-size: var(--text-xs);
  line-height: var(--sd-lh-c1);
  color: var(--color-text-faint);
}
/* 3 inside a key pair, 8 to its label, 20 between hints, so each hint reads as one unit. */
.sd-hint,
.sd-keys {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
}
.sd-keys { gap: 3px; }
/* Keycap symbols are Secondary; the hint labels stay Tertiary. */
.sd-foot :deep(.ui-kbd) {
  color: var(--color-text-muted);
}
</style>

<style>
/*
 * The panel is teleported, so this block is unscoped. Pin the top edge where a
 * full-height (520) dialog would sit, so results changing the height only
 * move the bottom edge instead of re-centering the whole dialog.
 */
@media (min-width: 641px) {
  .ui-dialog.sd-dialog {
    align-self: flex-start;
    margin-top: calc((100vh - min(520px, 100vh - var(--space-8) * 2)) / 2 - var(--space-6));
  }
}
</style>
