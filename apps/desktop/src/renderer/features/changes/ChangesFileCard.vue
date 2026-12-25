<script setup lang="ts">
import { computed, ref, toRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Badge, Icon, IconButton, Skeleton, Spinner, Tooltip } from '../../ui';
import type { DiffLineRange } from '../../core/client';
import type { ChangeFileSummary } from '../../client/composables';
import type { ChangesFileDiffState } from '../../client/stores';
import { buildHunks, CONTEXT_RADIUS, fileStatsFromDiff, type ChangeHunk, type DiffLayout, type HiddenContextGap, type HunkStaging } from './diffModel';
import ChangesDiffLines from './ChangesDiffLines.vue';
import { oldLinesOf, pickableRuns, type CommentPick, type DiffCommentTarget } from './commentRange';
import { useCommentRange } from './useCommentRange';
import { useDiffHighlighter } from './useDiffHighlighter';
import { baseOfPath } from './changesNavigation';
import { isOnScreen, useSlide } from './changesMotion';

const props = withDefaults(
  defineProps<{
    file: ChangeFileSummary;
    expanded: boolean;
    diff?: ChangesFileDiffState;
    showsPreviousBase?: boolean;
    layout: DiffLayout;
    wrap: boolean;
    wordHighlight: boolean;
    hideWhitespace: boolean;
    stagingScope?: 'uncommitted' | 'staged' | 'unstaged' | null;
    /** The server ignores requests for more context lines. */
    fixedContext?: boolean;
    current?: boolean;
    revealed?: readonly DiffLineRange[];
    commentTarget?: DiffCommentTarget | null;
    commentPick?: CommentPick | null;
    commentDraft?: string;
  }>(),
  { diff: undefined, showsPreviousBase: false, stagingScope: null, fixedContext: false, current: false, revealed: () => [], commentTarget: null, commentPick: null, commentDraft: '' },
);

const emit = defineEmits<{
  toggle: [];
  loadDiff: [];
  openTab: [];
  more: [event: MouseEvent];
  revealLines: [range: DiffLineRange, contextLines?: number];
  startComment: [target: DiffCommentTarget];
  startRangeComment: [pick: CommentPick];
  previewRange: [pick: CommentPick | null, byKeyboard: boolean];
  updateCommentDraft: [value: string];
  submitComment: [];
  cancelComment: [];
}>();

const { t } = useI18n();

const MAX_CONTEXT_LINES = 2000;

const STATUS_GLYPH: Record<ChangeFileSummary['status'], string> = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  conflicted: 'C',
  untracked: 'A',
};

const baseName = computed(() => baseOfPath(props.file.path));
const dirName = computed(() => props.file.path.slice(0, props.file.path.length - baseName.value.length));
const renamedFromBase = computed(() => {
  const from = props.file.originalPath;
  if (!from) return '';
  const idx = from.lastIndexOf('/');
  return idx >= 0 ? from.slice(idx + 1) : from;
});

watch(
  () => [props.expanded, props.file.path] as const,
  ([expanded]) => {
    if (expanded && props.diff === undefined) emit('loadDiff');
  },
  { immediate: true },
);

function onToggle(): void {
  emit('toggle');
  if (!props.expanded && props.diff === undefined) emit('loadDiff');
}

const rawLines = computed(() => props.diff?.lines ?? []);
const { tokensFor } = useDiffHighlighter(toRef(props.file, 'path'), rawLines);

const commentedLines = computed(() => oldLinesOf(props.commentPick?.covered ?? []));
const hunks = computed<ChangeHunk[]>(() =>
  buildHunks(rawLines.value, props.diff?.stagingPatches, [...props.revealed, ...commentedLines.value]),
);

const cardEl = ref<HTMLElement>();
const { onPointerdown, onMousedown, onClickCapture, onKeydown, onFocusout } = useCommentRange(cardEl, {
  runs: (mode) => pickableRuns(hunks.value, mode, props.hideWhitespace),
  onPreview: (pick, byKeyboard) => emit('previewRange', pick, byKeyboard),
  onPick: (pick) => emit('startRangeComment', pick),
});

const stagingBadge = computed(() => {
  if (props.stagingScope === null || props.file.status === 'conflicted') return null;
  if (props.file.stagedState === 'part') {
    const tooltip = props.stagingScope === 'staged'
      ? t('diff.partlyStagedInStaged')
      : props.stagingScope === 'unstaged' ? t('diff.partlyStagedInUnstaged') : undefined;
    return { variant: 'warning' as const, label: t('diff.partlyStaged'), tooltip };
  }
  if (props.file.stagedState === 'all' && props.stagingScope === 'uncommitted') {
    return { variant: 'success' as const, label: t('diff.staged'), tooltip: undefined };
  }
  return null;
});

const HUNK_STAGING_LABEL: Record<HunkStaging, string> = {
  staged: 'diff.hunkStaged',
  part: 'diff.hunkPartlyStaged',
  unstaged: 'diff.hunkUnstaged',
};

function hunkStaging(hunk: ChangeHunk): HunkStaging | null {
  return props.stagingScope === 'uncommitted' ? hunk.staging ?? null : null;
}

const stats = computed(() => {
  if (props.file.additions !== null && props.file.deletions !== null) {
    return { additions: props.file.additions, deletions: props.file.deletions };
  }
  if (rawLines.value.length > 0) return fileStatsFromDiff(rawLines.value);
  return null;
});

const lineDigits = computed(() => {
  let last = 0;
  for (const line of rawLines.value) last = Math.max(last, line.oldNo ?? 0, line.newNo ?? 0);
  return Math.max(2, String(last).length);
});

const bodySlide = useSlide({ kind: 'height', skip: (el) => !isOnScreen(el) });

const contextRadius = computed(() => props.diff?.contextLines ?? CONTEXT_RADIUS);

function canReveal(gap: HiddenContextGap): boolean {
  if (props.fixedContext) return gap.missing === 0;
  return gap.missing < gap.count || contextRadius.value < MAX_CONTEXT_LINES;
}

function expandGap(gap: HiddenContextGap): void {
  const extra = gap.range[0] === 1 ? gap.missing : Math.ceil(gap.missing / 2);
  if (extra === 0) emit('revealLines', gap.range);
  else emit('revealLines', gap.range, Math.min(MAX_CONTEXT_LINES, contextRadius.value + extra));
}

function gapLabel(count: number): string {
  return t(count === 1 ? 'diff.showUnchangedLinesOne' : 'diff.showUnchangedLinesOther', { number: count });
}
</script>

<template>
  <section ref="cardEl" class="cfc" :class="{ 'is-open': expanded, 'is-current': current }" :data-path="file.path" :data-file-path="file.sourcePath ?? file.path">
    <div class="cfc-head">
      <button
        type="button"
        class="cfc-tw"
        :aria-expanded="expanded"
        :aria-label="`${expanded ? t('diff.collapseFile') : t('diff.expandFile')} ${baseName}`"
        @click="onToggle"
      >
        <Icon name="chevron-down" size="sm" />
      </button>
      <span class="cfc-stg" :class="`is-${file.status}`" role="img" :aria-label="t(`diff.${file.status}`)" :data-tip="t(`diff.${file.status}`)">{{ STATUS_GLYPH[file.status] }}</span>
      <button type="button" class="cfc-path" :data-tip="file.path" data-tip-when="cut" :data-file-path="file.sourcePath ?? file.path" :data-file-deleted="file.status === 'deleted' ? '' : undefined" @click="onToggle">
        <span v-if="dirName" class="cfc-dir" data-tip-part><bdi>{{ dirName }}</bdi></span>
        <span class="cfc-name">{{ baseName }}</span>
      </button>
      <span v-if="renamedFromBase" class="cfc-from" :data-tip="t('diff.renamedFrom', { path: file.originalPath })"><Icon class="cfc-from-icon" name="arrow-left" size="sm" /><span class="cfc-from-name">{{ renamedFromBase }}</span></span>
      <span class="cfc-sp" />
      <span v-if="stats" class="cfc-cnt">
        <span v-if="stats.additions > 0" class="cfc-add">+{{ stats.additions }}</span>
        <span v-if="stats.deletions > 0" class="cfc-del">−{{ stats.deletions }}</span>
      </span>
      <span v-else-if="expanded && diff?.loading" class="cfc-wait">{{ t('diff.counting') }}</span>
      <Tooltip v-if="stagingBadge" :text="stagingBadge.tooltip">
        <Badge size="sm" :variant="stagingBadge.variant" class="cfc-pill cfc-staging">{{ stagingBadge.label }}</Badge>
      </Tooltip>
      <Badge v-if="file.generated && !file.binary" size="sm" variant="neutral" class="cfc-pill">{{ t('diff.generated') }}</Badge>
      <span class="cfc-actions">
        <Spinner v-if="diff?.refreshing" size="sm" class="cfc-refresh-spinner" />
        <IconButton size="sm" :label="t('diff.openInTab')" :tooltip="t('diff.openInTab')" @click.stop="emit('openTab')">
          <Icon name="arrow-up-right" size="sm" />
        </IconButton>
        <IconButton size="sm" :label="t('diff.moreActions')" :tooltip="t('diff.moreActions')" @click.stop="emit('more', $event)">
          <Icon name="dots-horizontal" size="sm" />
        </IconButton>
      </span>
    </div>

    <div v-if="expanded && showsPreviousBase" class="cfc-pending" role="status"><span><Spinner size="sm" />{{ t('diff.loading') }}</span></div>

    <Transition v-bind="bodySlide">
      <div
        v-if="expanded"
        class="cfc-body"
        :inert="showsPreviousBase || undefined"
        :aria-busy="showsPreviousBase || undefined"
        @pointerdown="onPointerdown"
        @mousedown="onMousedown"
        @click.capture="onClickCapture"
        @keydown="onKeydown"
        @focusout="onFocusout"
      >
        <div v-if="!diff || (diff.loading && rawLines.length === 0 && !diff.unavailable)" class="cfc-loading">
          <Spinner v-if="diff?.loading" size="sm" />
          <Skeleton width="62%" height="12px" />
          <Skeleton width="78%" height="12px" />
          <Skeleton width="45%" height="12px" />
        </div>
        <div v-else-if="diff.unavailable === 'binary' || diff.binary" class="cfc-placeholder">
          <Icon name="image" size="md" />
          <span>{{ t('diff.binaryFile') }}</span>
        </div>
        <div v-else-if="diff.unavailable === 'oversize'" class="cfc-placeholder">{{ t('diff.diffOversize') }}</div>
        <div v-else-if="diff.unavailable === 'missing' || diff.unavailable === 'timeout'" class="cfc-placeholder">{{ t('diff.diffUnavailable') }}</div>
        <div v-else-if="diff.error && rawLines.length === 0" class="cfc-placeholder">
          <span>{{ t('diff.loadFailed') }}</span>
          <button type="button" class="cfc-link" @click="emit('loadDiff')">{{ t('diff.retry') }}</button>
        </div>
        <div v-else-if="hunks.length === 0" class="cfc-placeholder">
          {{ diff.emptyFile ? t('diff.emptyFile') : t('diff.noDiff') }}
        </div>
        <template v-else>
          <div v-if="diff.error" class="cfc-stale" role="status">
            <Icon name="alert-triangle" size="sm" />
            <span>{{ t('diff.fileUpdateFailed') }}</span>
            <button type="button" class="cfc-link" @click="emit('loadDiff')">{{ t('diff.retry') }}</button>
          </div>
          <div v-for="hunk in hunks" :key="hunk.id" class="cfc-hunk">
            <div v-if="hunk.gapBefore || hunkStaging(hunk)" class="cfc-hh" :class="hunkStaging(hunk) ? `is-${hunkStaging(hunk)}` : undefined">
              <Tooltip v-if="hunk.gapBefore" :text="hunk.header">
                <span v-if="fixedContext && !canReveal(hunk.gapBefore)" class="cfc-gap">{{ gapLabel(hunk.gapBefore.count) }}</span>
                <button
                  v-else
                  type="button"
                  class="cfc-exp"
                  :disabled="!canReveal(hunk.gapBefore)"
                  @click="expandGap(hunk.gapBefore)"
                >
                  <Icon name="expand" size="sm" />
                  <span>{{ gapLabel(hunk.gapBefore.count) }}</span>
                </button>
              </Tooltip>
              <span v-if="hunkStaging(hunk)" class="cfc-hstaging">
                <Icon v-if="hunkStaging(hunk) === 'staged'" name="check" size="sm" />
                {{ t(HUNK_STAGING_LABEL[hunkStaging(hunk)!]) }}
              </span>
            </div>
            <ChangesDiffLines
              :hunk="hunk"
              :file-name="baseName"
              :layout="layout"
              :wrap="wrap"
              :word-highlight="wordHighlight"
              :hide-whitespace="hideWhitespace"
              :tokens-for="tokensFor"
              :line-digits="lineDigits"
              :comment-target="commentTarget"
              :comment-pick="commentPick"
              :comment-draft="commentDraft"
              @start-comment="emit('startComment', $event)"
              @update-comment-draft="emit('updateCommentDraft', $event)"
              @submit-comment="emit('submitComment')"
              @cancel-comment="emit('cancelComment')"
            />
          </div>
          <div v-if="diff.truncated" class="cfc-placeholder">{{ t('diff.diffTruncated') }}</div>
        </template>
      </div>
    </Transition>
  </section>
</template>

<style scoped>
.cfc {
  container-type: inline-size;
  border: 1px solid var(--color-line);
  border-radius: var(--radius-lg);
  margin: 0 var(--space-3) var(--space-3);
  overflow: clip;
  background: var(--color-bg);
}
.cfc.is-current {
  border-color: color-mix(in srgb, var(--color-accent) 60%, var(--color-line));
}
.cfc-head {
  position: sticky;
  top: 0;
  z-index: 4;
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 38px;
  padding: 5px 6px;
  background: var(--color-bg);
}
.cfc.is-open .cfc-head {
  box-shadow: 0 1px 0 var(--color-line);
}
.cfc-tw {
  width: 22px;
  height: 22px;
  border: none;
  border-radius: var(--radius-sm);
  display: grid;
  place-items: center;
  background: transparent;
  color: var(--color-text-faint);
  cursor: pointer;
  flex: none;
  padding: 0;
}
.cfc-tw:hover {
  background: var(--color-hover);
  color: var(--color-text);
}
.cfc-tw :deep(svg) {
  transition: transform var(--duration-fast) var(--ease-out);
}
.cfc:not(.is-open) .cfc-tw :deep(svg) {
  transform: rotate(-90deg);
}
.cfc-stg {
  flex: none;
  padding: 0 4px;
  border-radius: var(--radius-xs);
  font-family: var(--font-ui);
  font-size: 10px;
  font-weight: 700;
  line-height: 15px;
  text-align: center;
}
.cfc-stg.is-modified { color: var(--color-warning); background: var(--color-warning-soft); }
.cfc-stg.is-added { color: var(--color-success); background: var(--color-success-soft); }
.cfc-stg.is-deleted,
.cfc-stg.is-conflicted { color: var(--color-danger); background: var(--color-danger-soft); }
.cfc-stg.is-renamed { color: var(--color-accent); background: var(--color-accent-soft); }
.cfc-path {
  display: flex;
  align-items: baseline;
  min-width: 0;
  flex: 0 1 auto;
  border: none;
  background: transparent;
  padding: 0;
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-sm);
  text-align: left;
  cursor: pointer;
}
.cfc-dir {
  color: var(--color-text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  direction: rtl;
  min-width: 0;
  flex: 0 1000 auto;
}
.cfc-dir bdi {
  direction: ltr;
}
.cfc-name {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: var(--weight-medium);
  white-space: nowrap;
}
.cfc-from {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--text-xs);
  color: var(--color-text-faint);
  min-width: 0;
  flex: 0 1000 auto;
}
.cfc-from-icon {
  flex: none;
}
.cfc-from-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cfc-cnt {
  display: inline-flex;
  gap: 5px;
  flex: none;
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.cfc-add { color: var(--color-diff-add-fg); }
.cfc-del { color: var(--color-diff-del-fg); }
.cfc-wait {
  flex: none;
  white-space: nowrap;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
}
.cfc-pill {
  flex: none;
}
.cfc-sp { flex: 1 0 0; }
@container (max-width: 380px) {
  .cfc-dir,
  .cfc-from { display: none; }
}
.cfc-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: none;
}
.cfc-refresh-spinner {
  margin: 0 6px 0 -22px;
  background: var(--color-bg);
  color: var(--color-text-faint);
  animation: cfc-refresh-in 0s 600ms backwards;
}
@keyframes cfc-refresh-in {
  from {
    visibility: hidden;
  }
}
.cfc-body {
  min-width: 0;
}
.cfc-pending {
  position: sticky;
  top: 46px;
  z-index: 3;
  display: flex;
  justify-content: center;
  height: 0;
  animation: cfc-refresh-in 0s 600ms backwards;
}
.cfc-pending > span {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: max-content;
  margin-top: var(--space-2);
  padding: var(--space-1) var(--space-3);
  border: 1px solid var(--color-line);
  border-radius: var(--radius-lg);
  background: var(--color-bg);
  color: var(--color-text-muted);
  font-size: var(--text-xs);
}
.cfc-placeholder {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
  padding: 14px 16px;
  color: var(--color-text-muted);
  font-size: var(--text-sm);
}
.cfc-stale {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-1) var(--space-3);
  border-bottom: 1px solid var(--color-line);
  background: var(--color-warning-soft);
  color: var(--color-warning);
  font-size: var(--text-xs);
}
.cfc-link {
  border: none;
  background: transparent;
  padding: 0;
  color: var(--color-link);
  font: inherit;
  font-weight: var(--weight-medium);
  cursor: pointer;
}
.cfc-link:hover {
  text-decoration: underline;
}
.cfc-loading {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: 14px 16px;
}
.cfc-hunk + .cfc-hunk .cfc-hh {
  border-top: 1px solid var(--color-line);
}
.cfc-hh {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 28px;
  padding-right: 8px;
  background: color-mix(in srgb, var(--color-surface) 70%, var(--color-bg));
  border-bottom: 1px solid var(--color-line);
  font-size: var(--text-xs);
  color: var(--color-text-faint);
}
.cfc-hh.is-staged {
  background: color-mix(in srgb, var(--color-success-soft) 60%, var(--color-bg));
}
.cfc-hh.is-part {
  background: color-mix(in srgb, var(--color-warning-soft) 60%, var(--color-bg));
}
.is-staged .cfc-hstaging { color: var(--color-success); }
.is-part .cfc-hstaging { color: var(--color-warning); }
.cfc-exp {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border: none;
  background: transparent;
  color: var(--color-link);
  font: inherit;
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  cursor: pointer;
  flex: none;
}
.cfc-exp:disabled {
  color: var(--color-text-faint);
  cursor: default;
}
.cfc-exp:hover:not(:disabled) {
  background: var(--color-hover);
}
.cfc-gap {
  padding: 0 10px;
}
.cfc-hstaging {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  margin-left: auto;
  font-weight: var(--weight-medium);
  flex: none;
}
</style>
