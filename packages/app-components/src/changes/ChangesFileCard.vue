<script setup lang="ts">
import { computed, ref, toRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, IconButton, Skeleton, Spinner, Tooltip } from '@moonshot-ai/app-ui';
import type { ChangeFileSummary } from '@moonshot-ai/app-client/composables';
import type { ChangesFileDiffState } from '@moonshot-ai/app-client/stores';
import { buildHunks, fileStatsFromDiff, type ChangeHunk, type DiffLayout } from './diffModel';
import ChangesDiffLines, { type DiffCommentTarget } from './ChangesDiffLines.vue';
import { useDiffHighlighter } from './useDiffHighlighter';

const props = withDefaults(
  defineProps<{
    file: ChangeFileSummary;
    expanded: boolean;
    diff?: ChangesFileDiffState;
    layout: DiffLayout;
    wrap: boolean;
    wordHighlight: boolean;
    hideWhitespace: boolean;
    showStagedBadges?: boolean;
    current?: boolean;
    commentTarget?: DiffCommentTarget | null;
    commentDraft?: string;
  }>(),
  { diff: undefined, showStagedBadges: false, current: false, commentTarget: null, commentDraft: '' },
);

const emit = defineEmits<{
  toggle: [];
  loadDiff: [];
  openTab: [];
  more: [event: MouseEvent];
  expandContext: [contextLines: number];
  startComment: [target: DiffCommentTarget];
  updateCommentDraft: [value: string];
  submitComment: [];
  cancelComment: [];
}>();

const { t } = useI18n();

const STATUS_GLYPH: Record<ChangeFileSummary['status'], string> = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  conflicted: 'C',
  untracked: 'A',
};

const dirName = computed(() => {
  const idx = props.file.path.lastIndexOf('/');
  return idx >= 0 ? props.file.path.slice(0, idx + 1) : '';
});
const baseName = computed(() => {
  const idx = props.file.path.lastIndexOf('/');
  return idx >= 0 ? props.file.path.slice(idx + 1) : props.file.path;
});
const renamedFromBase = computed(() => {
  const from = props.file.originalPath;
  if (!from) return '';
  const idx = from.lastIndexOf('/');
  return idx >= 0 ? from.slice(idx + 1) : from;
});

const revealGenerated = ref(false);
watch(
  () => [props.expanded, props.file.path] as const,
  ([expanded]) => {
    if (!expanded) return;
    if (props.file.generated && !props.file.binary && !revealGenerated.value) return;
    if (props.diff === undefined) emit('loadDiff');
  },
  { immediate: true },
);

function onToggle(): void {
  emit('toggle');
  if (!props.expanded && (!props.file.generated || props.file.binary || revealGenerated.value) && props.diff === undefined) {
    emit('loadDiff');
  }
}

const rawLines = computed(() => props.diff?.lines ?? []);
const { tokensFor } = useDiffHighlighter(toRef(props.file, 'path'), rawLines);

const expandedGaps = ref<Record<string, true>>({});
const hunks = computed<ChangeHunk[]>(() => {
  const built = buildHunks(rawLines.value, props.diff?.stagedLines);
  return built.map((hunk) =>
    hunk.gapBefore && expandedGaps.value[hunk.id]
      ? { ...hunk, gapBefore: { ...hunk.gapBefore, expanded: true } }
      : hunk,
  );
});

const stats = computed(() => {
  if (props.file.additions !== null && props.file.deletions !== null) {
    return { additions: props.file.additions, deletions: props.file.deletions };
  }
  if (rawLines.value.length > 0) return fileStatsFromDiff(rawLines.value);
  return null;
});

const isNewFile = computed(() => props.file.status === 'added' && hunks.value[0]?.oldStart === 0);
const fullContextLoaded = computed(() => props.diff?.contextLines === 2000);

function omittedBefore(index: number): number {
  const hunk = hunks.value[index];
  if (!hunk) return 0;
  if (hunk.gapBefore) return hunk.gapBefore.expanded ? 0 : hunk.gapBefore.count;
  if (fullContextLoaded.value || hunk.oldStart <= 0) return 0;
  if (index === 0) return Math.max(0, hunk.oldStart - 1);
  const prev = hunks.value[index - 1]!;
  let prevEnd = prev.oldStart;
  for (const line of prev.lines) {
    if (line.oldNo !== undefined && line.oldNo > prevEnd) prevEnd = line.oldNo;
  }
  return Math.max(0, hunk.oldStart - prevEnd - 1);
}

function expandGap(hunk: ChangeHunk): void {
  if (hunk.gapBefore) {
    expandedGaps.value = { ...expandedGaps.value, [hunk.id]: true };
    return;
  }
  emit('expandContext', 2000);
}

function gapLabel(count: number): string {
  return t(count === 1 ? 'diff.showUnchangedLinesOne' : 'diff.showUnchangedLinesOther', { number: count });
}
</script>

<template>
  <section class="cfc" :class="{ 'is-open': expanded, 'is-current': current }" :data-path="file.path" :data-file-path="file.sourcePath ?? file.path">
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
      <span class="cfc-stg" :class="`is-${file.status}`" :title="t(`diff.${file.status}`)">{{ STATUS_GLYPH[file.status] }}</span>
      <button type="button" class="cfc-path" :title="file.path" :data-file-path="file.sourcePath ?? file.path" :data-file-deleted="file.status === 'deleted' ? '' : undefined" @click="onToggle">
        <span v-if="dirName" class="cfc-dir"><bdi>{{ dirName }}</bdi></span>
        <span class="cfc-name">{{ baseName }}</span>
      </button>
      <span v-if="renamedFromBase" class="cfc-from" :title="t('diff.renamedFrom', { path: file.originalPath })">← {{ renamedFromBase }}</span>
      <span v-if="stats" class="cfc-cnt">
        <span v-if="stats.additions > 0" class="cfc-add">+{{ stats.additions }}</span>
        <span v-if="stats.deletions > 0" class="cfc-del">−{{ stats.deletions }}</span>
      </span>
      <span v-else-if="expanded && diff?.loading" class="cfc-wait">{{ t('diff.counting') }}</span>
      <span v-if="showStagedBadges && file.stagedState === 'part'" class="cfc-pill is-part">{{ t('diff.partlyStaged') }}</span>
      <span v-else-if="showStagedBadges && file.stagedState === 'all'" class="cfc-pill is-staged">{{ t('diff.staged') }}</span>
      <span v-if="file.generated && !file.binary" class="cfc-pill is-gen">{{ t('diff.generated') }}</span>
      <span class="cfc-sp" />
      <span class="cfc-actions">
        <Tooltip :text="t('diff.openInTab')">
          <IconButton size="sm" :label="t('diff.openInTab')" @click.stop="emit('openTab')">
            <Icon name="arrow-up-right" size="sm" />
          </IconButton>
        </Tooltip>
        <Tooltip :text="t('diff.moreActions')">
          <IconButton size="sm" :label="t('diff.moreActions')" @click.stop="emit('more', $event)">
            <Icon name="dots-horizontal" size="sm" />
          </IconButton>
        </Tooltip>
      </span>
    </div>

    <div v-if="expanded" class="cfc-body">
      <div v-if="file.generated && !revealGenerated && !file.binary" class="cfc-placeholder">
        <span>{{ t('diff.generatedHidden') }}</span>
        <button type="button" class="cfc-link" @click="revealGenerated = true; emit('loadDiff')">{{ t('diff.showDiff') }}</button>
      </div>
      <div v-else-if="!diff || (diff.loading && rawLines.length === 0 && !diff.unavailable)" class="cfc-loading">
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
        <div v-for="(hunk, hi) in hunks" :key="hunk.id" class="cfc-hunk">
          <div class="cfc-hh" :class="{ 'is-staged': showStagedBadges && hunk.staged }">
            <button
              v-if="omittedBefore(hi) > 0"
              type="button"
              class="cfc-exp"
              @click="expandGap(hunk)"
            >
              <Icon name="expand" size="sm" />
              <span>{{ gapLabel(omittedBefore(hi)) }}</span>
            </button>
            <span v-else class="cfc-range">{{ isNewFile && hi === 0 ? t('diff.newFile') : `@@ ${hunk.oldStart}` }}</span>
            <span class="cfc-ctx">{{ hunk.header }}</span>
            <span v-if="showStagedBadges && hunk.staged" class="cfc-hstaged">
              <Icon name="check" size="sm" />
              {{ t('diff.staged') }}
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
            :comment-target="commentTarget"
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
  </section>
</template>

<style scoped>
.cfc {
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-lg);
  margin: 0 12px 10px;
  overflow: clip;
  background: var(--color-bg);
}
.cfc.is-current {
  border-color: var(--color-accent-bd, var(--color-accent));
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
}
.cfc-dir bdi {
  direction: ltr;
}
.cfc-name {
  flex: none;
  font-weight: var(--weight-medium);
  white-space: nowrap;
}
.cfc-from {
  font-size: var(--text-xs);
  color: var(--color-text-faint);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 0 2 auto;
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
  color: var(--color-text-faint);
  font-size: var(--text-xs);
}
.cfc-pill {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: var(--radius-sm);
  white-space: nowrap;
  flex: none;
}
.cfc-pill.is-part { color: var(--color-warning); background: var(--color-warning-soft); }
.cfc-pill.is-staged { color: var(--color-success); background: var(--color-success-soft); }
.cfc-pill.is-gen { color: var(--color-text-muted); background: var(--color-surface); }
.cfc-sp { flex: 1; }
.cfc-actions {
  display: inline-flex;
  gap: 2px;
  flex: none;
}
.cfc-body {
  min-width: 0;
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
  border-top: var(--p-hairline) solid var(--color-line);
}
.cfc-hh {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 28px;
  padding-right: 8px;
  background: color-mix(in srgb, var(--color-surface) 70%, var(--color-bg));
  border-bottom: var(--p-hairline) solid var(--color-line);
  font-size: var(--text-xs);
  color: var(--color-text-faint);
}
.cfc-hh.is-staged {
  background: color-mix(in srgb, var(--color-success-soft) 60%, var(--color-bg));
}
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
.cfc-exp:hover {
  background: var(--color-hover);
}
.cfc-range {
  padding: 0 10px;
  flex: none;
  font-variant-numeric: tabular-nums;
}
.cfc-ctx {
  font-family: var(--font-mono);
  font-size: 11.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  flex: 1;
}
.cfc-hstaged {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: var(--color-success);
  font-weight: var(--weight-medium);
  flex: none;
}
</style>
