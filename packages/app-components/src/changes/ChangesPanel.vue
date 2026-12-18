<script setup lang="ts">
import { computed, inject, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, IconButton, Menu, MenuItem, Spinner } from '@moonshot-ai/app-ui';
import { copyTextToClipboard, isWindowsPath, normalizeRelativePath, pathRelativeTo, resolveLocalPath } from '@moonshot-ai/app-core/lib';
import { OpenInServiceKey, type OpenInAppEntry } from '@moonshot-ai/app-client/contracts';
import { useChanges, type ChangeFileSummary } from '@moonshot-ai/app-client/composables';
import {
  changesScopeToken,
  changesStore,
  changesViewKey,
  type ChangesDisplayPrefs,
  type ChangesPanelScope,
} from '@moonshot-ai/app-client/stores';
import ChangesHeader from './ChangesHeader.vue';
import ChangesScopeMenu from './ChangesScopeMenu.vue';
import ChangesToolbar from './ChangesToolbar.vue';
import ChangesFileTree from './ChangesFileTree.vue';
import ChangesFileCard from './ChangesFileCard.vue';
import ChangesCommitMeta from './ChangesCommitMeta.vue';
import type { DiffCommentTarget } from './ChangesDiffLines.vue';
import { baseOfPath, groupChangeFiles, orderChangeFiles } from './changesNavigation';
import { openFileContextMenu } from '../chat/fileContextMenu';

const props = withDefaults(
  defineProps<{
    sessionId?: string | null;
    cwd?: string;
    root?: string;
    roots?: readonly string[];
    turnNumber?: number | null;
  }>(),
  { sessionId: null, roots: () => [], turnNumber: null },
);

const emit = defineEmits<{
  selectRoot: [root: string];
  openFile: [path: string];
  openFileTab: [path: string];
  attachComment: [payload: { path: string; line: number; side: 'old' | 'new'; code: string; comment: string }];
}>();

const { t } = useI18n();
const store = changesStore();
const {
  effectiveBaseRef,
  changeFilesOf,
  loadChanges,
  loadChangeDiff,
  refreshChanges,
  probeChanges,
  probeFileChanges,
} = useChanges();
const openInService = inject(OpenInServiceKey, undefined);

const panelEl = ref<HTMLElement>();
const listEl = ref<HTMLElement>();
const toolbarRef = ref<InstanceType<typeof ChangesToolbar>>();
const currentPath = ref<string | null>(null);
const panelWidth = ref(760);
const pointerInside = ref(false);

const viewKey = computed(() => changesViewKey(props.sessionId ?? '', props.root));
const view = computed(() => (props.sessionId ? store.viewOf(viewKey.value) : null));
const scope = computed<ChangesPanelScope>(() => view.value?.scope ?? 'uncommitted');
const prefs = computed(() => store.prefs);
const gitStatus = computed(() => view.value?.status ?? null);
const isNarrow = computed(() => panelWidth.value < 660);
const isCompact = computed(() => panelWidth.value < 520);
const boundaryRect = computed(() => {
  const el = panelEl.value;
  if (!el) return { left: 0, top: 0, width: panelWidth.value, height: 600 };
  const rect = el.getBoundingClientRect();
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
});

function absPathOf(path: string): string {
  const base = props.root ?? props.cwd;
  if (!base) return path;
  const windows = isWindowsPath(path) || isWindowsPath(base);
  if (windows) {
    const unifiedBase = normalizeRelativePath(base);
    const rel = pathRelativeTo(normalizeRelativePath(path), unifiedBase);
    if (rel !== null) return resolveLocalPath(base, path);
  }
  return resolveLocalPath(base, path);
}

const files = computed(() =>
  props.sessionId ? orderChangeFiles(changeFilesOf(viewKey.value, props.cwd), prefs.value) : [],
);
const sections = computed(() => groupChangeFiles(files.value, prefs.value.groupByFolder, t('diff.rootFolder')));
const largeDiff = computed(() => files.value.length > 60);
const anyExpanded = computed(() => files.value.some((f) => !store.isFileCollapsed(viewKey.value, f.path)));

const scopeCounts = computed(() => {
  const raw = files.value;
  const gitFiles = gitStatus.value?.files ?? [];
  const countFor = (s: ChangesPanelScope): number => {
    if (s === 'turn') return Array.isArray(view.value?.turnChanges) ? view.value.turnChanges.length : 0;
    if (s === 'branch') return scope.value === 'branch' ? raw.length : 0;
    if (s === 'staged') return gitFiles.filter((f) => f.indexStatus !== 'unchanged' && f.indexStatus !== 'untracked').length;
    if (s === 'unstaged') return gitFiles.filter((f) => f.worktreeStatus !== 'unchanged').length;
    return gitFiles.length || (scope.value === 'uncommitted' ? raw.length : 0);
  };
  return {
    turn: countFor('turn'),
    uncommitted: countFor('uncommitted'),
    staged: countFor('staged'),
    unstaged: countFor('unstaged'),
    branch: countFor('branch'),
  };
});

const bannerMessage = computed(() => {
  if (bannerDismissed.value) return null;
  if (largeDiff.value) return t('diff.largeDiffHint');
  if (scope.value === 'commit' && files.value.length > 60) return t('diff.commitLazyHint');
  return null;
});
const bannerDismissed = ref(false);
watch(scope, () => {
  bannerDismissed.value = false;
});

watch(
  () => props.turnNumber,
  (turnNumber) => {
    if (!props.sessionId || turnNumber === null || turnNumber === undefined) return;
    const current = view.value;
    if (current && current.turnNumber === null) {
      store.setScope(viewKey.value, current.scope, { turnNumber });
    }
  },
  { immediate: true },
);

watch(
  () => [
    props.sessionId,
    props.root,
    view.value?.scope,
    view.value?.commitSha,
    view.value?.baseRef,
    view.value?.turnNumber,
    view.value?.turnNumbers.join(','),
  ] as const,
  ([sessionId, root]) => {
    if (!sessionId) return;
    void loadChanges(sessionId, { root });
  },
  { immediate: true },
);

watch(
  () => view.value?.statusVersion,
  (version, prev) => {
    if (!props.sessionId || version === undefined || version === prev) return;
    for (const file of files.value) {
      if (!store.isFileCollapsed(viewKey.value, file.path)) requestFileDiff(file);
    }
  },
);

function scopeToken(): string {
  return view.value ? changesScopeToken(view.value) : 'uncommitted';
}

function diffFor(path: string) {
  return store.displayDiffOf(store.diffCacheKey(viewKey.value, scopeToken(), path));
}

const PROBE_INTERVAL_MS = 1500;
const PROBE_MAX_FILES = 8;
let probeTimer: ReturnType<typeof setTimeout> | null = null;
let probeActive = false;

function panelShown(): boolean {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return false;
  const el = panelEl.value;
  return el !== undefined && el.isConnected && el.getClientRects().length > 0;
}

function stopProbing(): void {
  probeActive = false;
  if (probeTimer) clearTimeout(probeTimer);
  probeTimer = null;
}

function scheduleProbe(delay = PROBE_INTERVAL_MS): void {
  if (probeTimer) clearTimeout(probeTimer);
  probeTimer = probeActive ? setTimeout(() => void runProbe(), delay) : null;
}

function onScreenWorktreeFiles(): ChangeFileSummary[] {
  const list = listEl.value;
  if (!list || (scope.value !== 'uncommitted' && scope.value !== 'unstaged')) return [];
  const top = list.scrollTop;
  const bottom = top + list.clientHeight;
  const byPath = new Map(files.value.map((file) => [file.path, file]));
  const shown: ChangeFileSummary[] = [];
  for (const card of list.querySelectorAll<HTMLElement>('.cfc[data-path]')) {
    if (card.offsetTop >= bottom) break;
    if (card.offsetTop + card.offsetHeight <= top) continue;
    const file = byPath.get(card.dataset.path ?? '');
    if (!file || file.status === 'deleted' || store.isFileCollapsed(viewKey.value, file.path)) continue;
    shown.push(file);
    if (shown.length >= PROBE_MAX_FILES) break;
  }
  return shown;
}

async function runProbe(): Promise<void> {
  probeTimer = null;
  const sessionId = props.sessionId;
  if (sessionId && panelShown()) {
    try {
      const reloaded = await probeChanges(sessionId, { root: props.root });
      const onScreen = reloaded ? [] : onScreenWorktreeFiles();
      if (onScreen.length > 0) {
        const changed = new Set(await probeFileChanges(sessionId, onScreen.map((file) => file.path), { root: props.root }));
        for (const file of onScreen) {
          if (changed.has(file.path)) requestFileDiff(file, false, undefined, true);
        }
      }
    } catch {
    }
  }
  if (probeActive && !probeTimer) scheduleProbe();
}

function startProbing(): void {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  probeActive = true;
  scheduleProbe();
}

function probeNow(): void {
  if (!probeActive) return;
  scheduleProbe(0);
}

function onVisibilityChange(): void {
  if (document.visibilityState === 'hidden') {
    stopProbing();
    return;
  }
  startProbing();
  probeNow();
}

function requestFileDiff(file: ChangeFileSummary, force = false, contextLines?: number, revalidate = false): void {
  if (!props.sessionId) return;
  const expandedCtx = view.value?.expandedContextByPath[file.path];
  void loadChangeDiff(props.sessionId, file.path, {
    root: props.root,
    cwd: props.cwd,
    sourcePath: file.sourcePath,
    originalPath: file.originalPath,
    turnNumber: file.turnNumber,
    binary: file.binary,
    oversize: file.oversize,
    partlyStaged: scope.value === 'uncommitted' && file.stagedState === 'part',
    contextLines: contextLines ?? expandedCtx,
    force,
    revalidate,
  });
}

function toggleFile(file: ChangeFileSummary): void {
  const key = viewKey.value;
  const collapse = !store.isFileCollapsed(key, file.path);
  store.setFileCollapsed(key, file.path, collapse);
  if (!collapse) requestFileDiff(file);
}

function toggleCollapseAll(): void {
  const collapse = anyExpanded.value;
  store.setAllCollapsed(viewKey.value, files.value.map((f) => f.path), collapse);
  if (!collapse) {
    for (const file of files.value) requestFileDiff(file);
  }
}

function expandContext(file: ChangeFileSummary, contextLines: number): void {
  store.setExpandedContext(viewKey.value, file.path, contextLines);
  requestFileDiff(file, true, contextLines);
}

function scrollToFile(path: string): void {
  const list = listEl.value;
  if (!list) return;
  const target = [...list.querySelectorAll<HTMLElement>('.cfc[data-path]')].find((el) => el.dataset.path === path);
  if (!target) return;
  currentPath.value = path;
  list.scrollTop = target.offsetTop - 6;
  if (store.isFileCollapsed(viewKey.value, path)) {
    const file = files.value.find((f) => f.path === path);
    if (file) toggleFile(file);
  }
}

let scrollRaf = 0;
function onListScroll(): void {
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0;
    const list = listEl.value;
    if (!list) return;
    const cards = list.querySelectorAll<HTMLElement>('.cfc[data-path]');
    let active: string | null = null;
    for (const card of cards) {
      if (card.offsetTop <= list.scrollTop + 12) active = card.dataset.path ?? null;
      else break;
    }
    if (active) currentPath.value = active;
  });
}

function moveFile(delta: number): void {
  const list = files.value;
  if (list.length === 0) return;
  const idx = list.findIndex((f) => f.path === currentPath.value);
  const next = idx < 0 ? (delta > 0 ? 0 : list.length - 1) : Math.max(0, Math.min(list.length - 1, idx + delta));
  const file = list[next];
  if (file) scrollToFile(file.path);
}

const menuState = ref<{
  kind: 'scope' | 'base';
  anchorRect: { left: number; top: number; bottom: number; right: number };
} | null>(null);

function openScopeMenu(anchor: HTMLElement): void {
  const r = anchor.getBoundingClientRect();
  menuState.value = menuState.value?.kind === 'scope' ? null : { kind: 'scope', anchorRect: { left: r.left, top: r.top, bottom: r.bottom, right: r.right } };
}

function openBaseMenu(anchor: HTMLElement): void {
  const r = anchor.getBoundingClientRect();
  menuState.value = menuState.value?.kind === 'base' ? null : { kind: 'base', anchorRect: { left: r.left, top: r.top, bottom: r.bottom, right: r.right } };
}

function onSelectScope(next: ChangesPanelScope): void {
  menuState.value = null;
  currentPath.value = null;
  if (!props.sessionId) return;
  const key = viewKey.value;
  if (next === 'commit') {
    const first = view.value?.commitSha ?? gitStatus.value?.commits?.[0]?.sha ?? null;
    store.setScope(key, 'commit', { commitSha: first });
    return;
  }
  if (next === 'turn') {
    store.setScope(key, 'turn', { turnNumber: props.turnNumber ?? null, turnNumbers: [] });
    return;
  }
  store.setScope(key, next);
}

function onSelectCommit(sha: string): void {
  menuState.value = null;
  currentPath.value = null;
  if (!props.sessionId) return;
  store.setScope(viewKey.value, 'commit', { commitSha: sha });
}

function onSelectBase(ref: string): void {
  menuState.value = null;
  if (!props.sessionId) return;
  store.setScope(viewKey.value, 'branch', { baseRef: ref });
}

const fileMenu = ref<{ file: ChangeFileSummary; left: number; top: number } | null>(null);
const editorCatalog = ref<OpenInAppEntry[]>([]);

async function openFileMenu(file: ChangeFileSummary, event: MouseEvent): Promise<void> {
  const anchor = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const bounds = boundaryRect.value;
  fileMenu.value = {
    file,
    left: Math.max(8, Math.min(anchor.right - bounds.left - 200, bounds.width - 216)),
    top: Math.min(anchor.bottom - bounds.top + 4, Math.max(8, bounds.height - 220)),
  };
  editorCatalog.value = openInService ? await openInService.catalog('file', absPathOf(file.sourcePath ?? file.path)) : [];
}

async function copyFilePath(file: ChangeFileSummary): Promise<void> {
  fileMenu.value = null;
  await copyTextToClipboard(file.path);
  notify(t('diff.copiedPath'));
}

function openInApp(file: ChangeFileSummary, appId: string): void {
  fileMenu.value = null;
  void openInService?.open(appId, { path: absPathOf(file.sourcePath ?? file.path) });
}

const commentTarget = ref<(DiffCommentTarget & { path: string; code: string }) | null>(null);
const commentDraft = ref('');

function commentTargetFor(filePath: string): DiffCommentTarget | null {
  const target = commentTarget.value;
  return target && target.path === filePath ? target : null;
}

function openExternalUrl(url: string): void {
  window.open(url, '_blank', 'noopener');
}

function onStartComment(file: ChangeFileSummary, target: DiffCommentTarget): void {
  const diff = diffFor(file.path);
  const line = diff?.lines.find((l) => (target.side === 'old' ? l.oldNo : l.newNo) === target.line);
  commentTarget.value = { ...target, path: file.path, code: line?.text ?? '' };
  commentDraft.value = '';
}

function submitComment(): void {
  const target = commentTarget.value;
  if (!target) return;
  emit('attachComment', {
    path: target.path,
    line: target.line,
    side: target.side,
    code: target.code,
    comment: commentDraft.value.trim(),
  });
  commentTarget.value = null;
  commentDraft.value = '';
  notify(t('diff.commentAdded'));
}

const toastText = ref('');
let toastTimer: ReturnType<typeof setTimeout> | null = null;
function notify(text: string): void {
  toastText.value = text;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastText.value = '';
  }, 3200);
}

function onRefresh(): void {
  menuState.value = null;
  if (!props.sessionId) return;
  void refreshChanges(props.sessionId, { root: props.root }).then(() => notify(t('diff.upToDateToast')));
}

function updatePrefs(patch: Partial<ChangesDisplayPrefs>): void {
  store.updatePrefs(patch);
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    if (menuState.value || fileMenu.value || commentTarget.value) {
      menuState.value = null;
      fileMenu.value = null;
      commentTarget.value = null;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (toolbarRef.value?.isOverlayOpen()) {
      toolbarRef.value.closeOverlays();
      event.preventDefault();
      event.stopPropagation();
    }
    return;
  }
  const target = event.target as HTMLElement | null;
  const typing = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
    event.preventDefault();
    event.stopPropagation();
    void toolbarRef.value?.openJump(true);
    return;
  }
  if (typing || event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.key === 'j') {
    event.preventDefault();
    moveFile(1);
  } else if (event.key === 'k') {
    event.preventDefault();
    moveFile(-1);
  }
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (!pointerInside.value) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
    const target = event.target as HTMLElement | null;
    if (target && panelEl.value?.contains(target)) return;
    event.preventDefault();
    event.stopPropagation();
    void toolbarRef.value?.openJump(true);
  }
}

function onDocPointerdown(event: MouseEvent): void {
  const target = event.target as Node;
  if (menuState.value && !(target as Element).closest?.('.csm') && !(target as Element).closest?.('.chdr-scope') && !(target as Element).closest?.('.chdr-base')) {
    menuState.value = null;
  }
  if (fileMenu.value && !(target as Element).closest?.('.cp-file-menu')) {
    fileMenu.value = null;
  }
}

const emptyCopy = computed(() => {
  const base = effectiveBaseRef(viewKey.value) ?? 'main';
  switch (scope.value) {
    case 'turn':
      return [t('diff.emptyTurnTitle'), t('diff.emptyTurnDesc')];
    case 'staged':
      return [t('diff.emptyStagedTitle'), t('diff.emptyStagedDesc')];
    case 'unstaged':
      return [t('diff.emptyUnstagedTitle'), t('diff.emptyUnstagedDesc')];
    case 'commit':
      return [t('diff.emptyCommitTitle'), t('diff.emptyCommitDesc')];
    case 'branch':
      return [t('diff.emptyBranchTitle'), t('diff.emptyBranchDesc', { base })];
    default:
      return [t('diff.emptyUncommittedTitle'), t('diff.emptyUncommittedDesc')];
  }
});

const stagedFilesCount = computed(() =>
  (gitStatus.value?.files ?? []).filter((f) => f.indexStatus !== 'unchanged' && f.indexStatus !== 'untracked').length,
);
const localCommitsCount = computed(() => (gitStatus.value?.commits ?? []).filter((c) => c.local).length);
const selectedCommit = computed(() => {
  const sha = view.value?.commitSha;
  if (!sha) return undefined;
  return view.value?.revision?.commit ?? gitStatus.value?.commits?.find((c) => c.sha === sha);
});
const repoWebUrl = computed(() => {
  const url = gitStatus.value?.pullRequest?.url;
  if (!url) return undefined;
  return url.replace(/\/pull\/\d+.*$/, '');
});

let resizeObserver: ResizeObserver | null = null;
onMounted(() => {
  if (panelEl.value && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width) panelWidth.value = width;
    });
    resizeObserver.observe(panelEl.value);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', onWindowKeydown, true);
    window.addEventListener('focus', probeNow);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('mousedown', onDocPointerdown);
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  startProbing();
});
onActivated(() => {
  startProbing();
  probeNow();
});
onDeactivated(stopProbing);
onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', onWindowKeydown, true);
    window.removeEventListener('focus', probeNow);
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('mousedown', onDocPointerdown);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  }
  stopProbing();
  if (toastTimer) clearTimeout(toastTimer);
  if (scrollRaf) cancelAnimationFrame(scrollRaf);
});
</script>

<template>
  <div
    ref="panelEl"
    class="cp"
    :class="{ 'is-narrow': isNarrow, 'is-compact': isCompact }"
    tabindex="-1"
    @keydown="onKeydown"
    @mouseenter="pointerInside = true"
    @mouseleave="pointerInside = false"
    @focusin="pointerInside = true"
    @focusout="pointerInside = false"
    @contextmenu="openFileContextMenu($event, root ?? cwd)"
  >
    <ChangesHeader
      :scope="scope"
      :commit-sha="view?.commitSha ?? null"
      :base-ref="view?.baseRef ?? null"
      :files="files"
      :git-status="gitStatus"
      :roots="roots"
      :cwd="cwd"
      :root="root"
      @open-scope-menu="openScopeMenu"
      @open-base-menu="openBaseMenu"
      @select-root="emit('selectRoot', $event)"
      @open-pull-request="openExternalUrl"
    />
    <ChangesToolbar
      ref="toolbarRef"
      :files="files"
      :prefs="prefs"
      :refreshing="view?.refreshing === true"
      :any-expanded="anyExpanded"
      :large-diff="largeDiff"
      :narrow="isNarrow"
      :boundary-rect="boundaryRect"
      @jump-to="scrollToFile"
      @refresh="onRefresh"
      @update-prefs="updatePrefs"
      @toggle-collapse-all="toggleCollapseAll"
    />

    <div v-if="view?.error && gitStatus" class="cp-banner is-error" role="alert">
      <Icon name="alert-triangle" size="sm" />
      <span class="cp-banner-text">{{ view.error }}</span>
      <button type="button" class="cp-banner-retry" @click="onRefresh">{{ t('diff.retry') }}</button>
    </div>
    <div v-else-if="bannerMessage" class="cp-banner">
      <Icon name="info" size="sm" />
      <span class="cp-banner-text">{{ bannerMessage }}</span>
      <IconButton size="sm" :label="t('diff.dismiss')" @click="bannerDismissed = true">
        <Icon name="close" size="sm" />
      </IconButton>
    </div>

    <div class="cp-body" data-panel-content>
      <div v-if="view?.error && !gitStatus" class="cp-empty">
        <b>{{ gitStatus ? t('diff.loadFailed') : t('diff.notGitRepo') }}</b>
        <span>{{ view.error }}</span>
      </div>
      <div v-else-if="view?.loading && !gitStatus" class="cp-empty">
        <Spinner size="md" />
        <span>{{ t('diff.loading') }}</span>
      </div>
      <template v-else>
        <div ref="listEl" class="cp-list" :class="{ 'cp-dim': view?.refreshing }" @scroll.passive="onListScroll">
          <ChangesCommitMeta
            v-if="scope === 'commit' && selectedCommit"
            :commit="selectedCommit"
            :repo-url="repoWebUrl"
            @select-commit="onSelectCommit"
            @notify="notify"
          />
          <div v-if="files.length === 0" class="cp-empty">
            <b>{{ emptyCopy[0] }}</b>
            <span>{{ emptyCopy[1] }}</span>
          </div>
          <template v-else>
            <template v-for="section in sections" :key="section.key">
              <div v-if="section.label" class="cp-group">{{ section.label }}</div>
              <ChangesFileCard
                v-for="file in section.files"
                :key="file.path"
                :file="file"
                :expanded="!store.isFileCollapsed(viewKey, file.path)"
                :diff="diffFor(file.path)"
                :layout="prefs.layout"
                :wrap="prefs.wrap"
                :word-highlight="prefs.wordHighlight"
                :hide-whitespace="prefs.hideWhitespace"
                :show-staged-badges="scope === 'uncommitted'"
                :current="currentPath === file.path"
                :comment-target="commentTargetFor(file.path)"
                :comment-draft="commentDraft"
                @toggle="toggleFile(file)"
                @load-diff="requestFileDiff(file)"
                @open-tab="emit('openFileTab', absPathOf(file.sourcePath ?? file.path))"
                @more="openFileMenu(file, $event)"
                @expand-context="(lines) => expandContext(file, lines)"
                @start-comment="onStartComment(file, $event)"
                @update-comment-draft="commentDraft = $event"
                @submit-comment="submitComment"
                @cancel-comment="commentTarget = null"
              />
            </template>
          </template>
        </div>
        <ChangesFileTree
          v-if="prefs.showTree && !isNarrow && files.length > 0"
          :files="files"
          :current-path="currentPath"
          @select="scrollToFile"
        />
      </template>
    </div>

    <div v-if="files.length > 0" class="cp-dock">
      <template v-if="scope === 'uncommitted' || scope === 'unstaged'">
        <b>{{ t(files.length === 1 ? 'diff.fileCountOne' : 'diff.fileCountOther', { number: files.length }) }}</b>
        <span v-if="stagedFilesCount > 0"> · {{ t('diff.stagedCountSuffix', { number: stagedFilesCount }) }}</span>
      </template>
      <template v-else-if="scope === 'turn'">
        <b>{{ view?.turnNumber ? t('diff.turnLabel', { number: view.turnNumber }) : t('diff.scopeTurn') }}</b>
        <span> · {{ t('diff.turnSource') }}</span>
      </template>
      <template v-else-if="scope === 'branch'">
        <span>{{ t('diff.branchFooter', { commits: t(localCommitsCount === 1 ? 'diff.commitsCountOne' : 'diff.commitsCountOther', { number: localCommitsCount }), base: effectiveBaseRef(viewKey) ?? 'main' }) }}</span>
      </template>
    </div>

    <ChangesScopeMenu
      v-if="menuState"
      :mode="menuState.kind"
      :scope="scope"
      :commit-sha="view?.commitSha ?? null"
      :base-ref="effectiveBaseRef(viewKey) ?? null"
      :branch-name="gitStatus?.branch ?? ''"
      :default-branch="gitStatus?.defaultBranch"
      :counts="scopeCounts"
      :commits="gitStatus?.commits ?? []"
      :refs="gitStatus?.refs ?? []"
      :anchor-rect="menuState.anchorRect"
      :boundary-rect="boundaryRect"
      @select-scope="onSelectScope"
      @select-commit="onSelectCommit"
      @select-base="onSelectBase"
      @close="menuState = null"
    />

    <Menu
      v-if="fileMenu"
      class="cp-file-menu"
      :style="{ left: `${fileMenu.left}px`, top: `${fileMenu.top}px`, minWidth: '200px' }"
      @click.stop
    >
      <MenuItem @click="copyFilePath(fileMenu.file)">
        <Icon name="copy" size="sm" />
        {{ t('diff.copyPath') }}
      </MenuItem>
      <template v-if="editorCatalog.length > 0">
        <MenuItem separator />
        <div class="cp-mh">{{ t('diff.openIn') }}</div>
        <MenuItem v-for="app in editorCatalog" :key="app.id" @click="openInApp(fileMenu.file, app.id)">
          {{ app.label }}
        </MenuItem>
      </template>
    </Menu>

    <div v-if="toastText" class="cp-toast" role="status">
      <span>{{ toastText }}</span>
      <button type="button" :aria-label="t('diff.dismiss')" @click="toastText = ''">
        <Icon name="close" size="sm" />
      </button>
    </div>
  </div>
</template>

<style src="./changesMenu.css"></style>

<style scoped>
.cp {
  container-type: inline-size;
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--color-bg);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  outline: none;
  overflow: hidden;
}
.cp-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 8px 5px 12px;
  border-bottom: var(--p-hairline) solid var(--color-line);
  background: var(--color-surface);
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  flex: none;
}
.cp-banner.is-error {
  background: var(--color-danger-soft);
  border-bottom-color: var(--color-danger-bd);
  color: var(--color-danger);
}
.cp-banner-retry {
  flex: none;
  border: none;
  background: transparent;
  color: var(--color-link);
  font: inherit;
  font-weight: var(--weight-medium);
  cursor: pointer;
  padding: 0 6px;
}
.cp-banner-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cp-body {
  flex: 1;
  min-height: 0;
  display: flex;
}
.cp-list {
  position: relative;
  flex: 1;
  min-width: 0;
  overflow: auto;
  padding-top: 2px;
  padding-bottom: max(12px, var(--pfc-host-h, 0px));
}
.cp-dim {
  opacity: 0.75;
}
.cp-group {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 9px 12px 5px;
  border-bottom: var(--p-hairline) solid var(--color-line);
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
}
.cp-empty {
  flex: 1;
  min-height: 200px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 40px 24px;
  text-align: center;
  color: var(--color-text-muted);
}
.cp-empty b {
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
}
.cp-dock {
  border-top: var(--p-hairline) solid var(--color-line);
  background: var(--color-surface);
  padding: 8px 12px;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  flex: none;
}
.cp-dock b {
  color: var(--color-text);
  font-weight: var(--weight-medium);
}
.cp-file-menu {
  position: absolute;
  z-index: 40;
}
.cp-toast {
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  bottom: 48px;
  z-index: 45;
  display: flex;
  align-items: center;
  gap: 10px;
  background: var(--color-surface-raised);
  color: var(--color-text);
  border: var(--p-hairline) solid var(--color-line-strong);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-menu);
  padding: 7px 8px 7px 14px;
  font-size: var(--text-xs);
  max-width: calc(100% - 24px);
}
.cp-toast button {
  display: grid;
  place-items: center;
  border: none;
  background: transparent;
  color: var(--color-text-muted);
  cursor: pointer;
  padding: 2px;
}
.cp.is-compact :deep(.cfc) {
  margin-inline: 6px;
}
.cp.is-compact :deep(.cfc-from),
.cp.is-compact :deep(.cfc-pill) {
  display: none;
}
</style>
