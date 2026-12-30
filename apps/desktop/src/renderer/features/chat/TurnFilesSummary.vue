<script setup lang="ts">
import { useHistoryState } from './historyState';
import { computed, inject } from 'vue';
import { useI18n } from 'vue-i18n';
import { Card, Icon, Skeleton, Tooltip } from '../../ui';
import { panelApiKey } from '../../client/panel';
import type { TurnFileChange } from '../../core/client/types';
import { basename, fileTypeIcon } from '../../core/lib';
import { pathRelativeTo } from '../../core/lib';

const props = withDefaults(
  defineProps<{
    changes: TurnFileChange[];
    turnId: string;
    daemonTurnId?: number;
    sessionId?: string;
    cwd?: string;
    interactive?: boolean;
    expected?: number;
  }>(),
  { interactive: true },
);

const panelApi = inject(panelApiKey, undefined);

const { t } = useI18n();
const interactive = computed(() => props.interactive !== false);

const PREVIEW_COUNT = 3;
const SKELETON_WIDTHS = ['9rem', '12rem', '7rem'];
const STATUS_BADGES: Record<string, string | undefined> = { added: 'A', deleted: 'D' };

const loading = computed(() => props.expected !== undefined && props.changes.length === 0);
const fileCount = computed(() => (loading.value ? props.expected! : props.changes.length));

const title = computed(() => {
  const n = props.changes.length;
  const key = n === 1 ? 'conversation.turnFiles.titleOne' : 'conversation.turnFiles.titleOther';
  return t(key, { number: n });
});

const anyUncountable = computed(() => props.changes.some((c) => c.binary === true || c.oversize === true));
const totals = computed(() => {
  let added = 0;
  let removed = 0;
  for (const c of props.changes) {
    added += c.added;
    removed += c.removed;
  }
  return { added, removed };
});
const hasTotals = computed(
  () => !anyUncountable.value && (totals.value.added > 0 || totals.value.removed > 0),
);
const reviewTurnNumber = computed(
  () => props.daemonTurnId ?? props.changes.find((c) => c.daemonTurnId !== undefined)?.daemonTurnId,
);
const canReviewInPanel = computed(
  () => interactive.value && !loading.value && props.changes.length > 0 && panelApi !== undefined,
);

function reviewChanges(): void {
  const ids = new Set<number>();
  for (const change of props.changes) {
    if (change.daemonTurnId !== undefined) ids.add(change.daemonTurnId);
  }
  if (reviewTurnNumber.value !== undefined) ids.add(reviewTurnNumber.value);
  const turnNumbers = [...ids].toSorted((a, b) => a - b);
  panelApi?.openDiff({ scope: 'turn', turnNumber: reviewTurnNumber.value ?? null, turnNumbers });
}

const expanded = useHistoryState('files:expanded', false);
const visibleRows = computed(() => {
  const changes = expanded.value ? props.changes : props.changes.slice(0, PREVIEW_COUNT);
  return changes.map((change) => ({
    change,
    stats: rowStats(change),
    fullPath: hasDir(change.path) ? displayPath(change.path) : null,
    badge: STATUS_BADGES[change.status ?? ''],
    base: baseOf(change.path),
  }));
});
const skeletonRows = computed(() => (loading.value ? (expanded.value ? fileCount.value : Math.min(fileCount.value, PREVIEW_COUNT)) : 0));
const showMoreRow = computed(() => fileCount.value > PREVIEW_COUNT);
const moreLabel = computed(() => t(expanded.value ? 'conversation.turnFiles.showLess' : 'conversation.turnFiles.more'));

function displayPath(path: string): string {
  const relative = props.cwd ? pathRelativeTo(path, props.cwd) : null;
  if (relative !== null) return relative || basename(path);
  return path.replace(/\\/g, '/');
}

function hasDir(path: string): boolean {
  const disp = displayPath(path);
  return Math.max(disp.lastIndexOf('/'), disp.lastIndexOf('\\')) > 0;
}

function baseOf(path: string): string {
  const disp = displayPath(path);
  const idx = Math.max(disp.lastIndexOf('/'), disp.lastIndexOf('\\'));
  return idx >= 0 ? disp.slice(idx + 1) : disp;
}

function rowStats(change: TurnFileChange): { added: number; removed: number } | null {
  if (change.added === 0 && change.removed === 0) return null;
  return { added: change.added, removed: change.removed };
}

function openChange(change: TurnFileChange): void {
  panelApi?.openTurnDiff({
    turnId: props.turnId,
    daemonTurnId: change.daemonTurnId ?? props.daemonTurnId,
    sessionId: props.sessionId,
    cwd: props.cwd,
    change,
  });
}
</script>

<template>
  <div class="turn-files" :aria-busy="loading || undefined">
    <Card>
      <template #head>
        <span v-if="loading" class="tf-title tf-skel-line"><Skeleton width="8rem" height="0.75em" /></span>
        <span v-else class="tf-title">{{ title }}</span>
        <span v-if="!loading && hasTotals" class="tf-stats tf-total">
          <span v-if="totals.added > 0" class="tf-add">+{{ totals.added }}</span>
          <span v-if="totals.removed > 0" class="tf-del">−{{ totals.removed }}</span>
          <span class="diffbar" aria-hidden="true">
            <span class="seg-add" :style="{ flexGrow: totals.added }" />
            <span class="seg-del" :style="{ flexGrow: totals.removed }" />
          </span>
        </span>
        <button
          v-if="canReviewInPanel"
          type="button"
          class="tf-review"
          @click.stop="reviewChanges"
        >{{ t('diff.reviewChanges') }}</button>
      </template>

      <ul class="tf-list">
        <li v-for="n in skeletonRows" :key="`skeleton-${n}`" class="tf-row" aria-hidden="true">
          <component :is="interactive ? 'button' : 'span'" class="tf-file" :type="interactive ? 'button' : undefined" tabindex="-1" :disabled="interactive || undefined">
            <span class="tf-base tf-skel-line"><Skeleton :width="SKELETON_WIDTHS[(n - 1) % SKELETON_WIDTHS.length]" height="0.75em" /></span>
          </component>
        </li>
        <li v-for="row in loading ? [] : visibleRows" :key="row.change.path" class="tf-row" :class="{ 'is-interactive': interactive }">
          <Icon class="tf-row-ic" :name="fileTypeIcon(row.base)" size="sm" aria-hidden="true" />
          <component
            :is="interactive ? 'button' : 'span'"
            class="tf-file"
            :type="interactive ? 'button' : undefined"
            :aria-label="interactive ? displayPath(row.change.path) : undefined"
            :data-file-path="row.change.path"
            :data-file-deleted="row.change.status === 'deleted' ? '' : undefined"
            @click="interactive && openChange(row.change)"
          ><Tooltip :text="row.fullPath"><span class="tf-label"><span class="tf-base">{{ row.base }}</span><span v-if="row.badge" class="tf-badge" :class="`is-${row.change.status}`">{{ row.badge }}</span></span></Tooltip></component>
          <span v-if="row.stats" class="tf-stats">
            <span v-if="row.stats.added > 0" class="tf-add">+{{ row.stats.added }}</span>
            <span v-if="row.stats.removed > 0" class="tf-del">−{{ row.stats.removed }}</span>
          </span>
        </li>
      </ul>
      <button v-if="showMoreRow && loading" type="button" class="tf-more" aria-hidden="true" tabindex="-1" disabled>
        <Skeleton width="6rem" height="0.75em" />
      </button>
      <button v-else-if="showMoreRow" type="button" class="tf-more" :aria-expanded="expanded" @click="expanded = !expanded">{{ moreLabel }}</button>
    </Card>
  </div>
</template>

<style scoped>
.turn-files {
  margin-top: var(--chat-block-gap);
}

.turn-files :deep(.ui-card) {
  background: transparent;
}
.turn-files :deep(.ui-card__head) {
  background: transparent;
  font-family: var(--font-ui);
  font-weight: var(--weight-regular);
  padding: var(--space-2) var(--space-3);
}
.turn-files :deep(.ui-card__body) {
  padding: var(--space-1);
}

.tf-title {
  flex: 0 1 auto;
  font-size: var(--text-sm);
  color: var(--color-text);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tf-stats {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1-5);
  flex: none;
}
.tf-add,
.tf-del {
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
  flex: none;
}
.tf-add {
  color: var(--color-diff-add-fg);
}
.tf-del {
  color: var(--color-diff-del-fg);
}
.tf-review {
  flex: none;
  margin-left: auto;
  padding: 0;
  border: none;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--color-text-muted);
  font: inherit;
  font-size: var(--text-sm);
  cursor: pointer;
  transition: color var(--duration-fast) var(--ease-out);
}
.tf-review:hover {
  color: var(--color-text);
}
.tf-review:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}

.tf-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}

.tf-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  min-height: 28px;
  padding: 0 var(--space-2);
  border-radius: var(--radius-sm);
  font-size: var(--text-sm);
  line-height: var(--leading-tight);
}
.tf-row.is-interactive:hover {
  background: var(--color-fill-2);
}
.tf-row:has(.tf-file:focus-visible) {
  box-shadow: var(--p-focus-ring);
}
.tf-row-ic {
  flex: none;
  color: var(--color-text-muted);
}

.tf-file {
  display: flex;
  align-items: baseline;
  border: none;
  background: transparent;
  padding: 0;
  font-family: inherit;
  font-size: inherit;
  color: var(--color-text);
  flex: 1;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-align: left;
}
button.tf-file {
  cursor: pointer;
}
.tf-file:focus-visible {
  outline: none;
}
.tf-label {
  display: inline-flex;
  align-items: baseline;
  gap: var(--space-2);
  min-width: 0;
  max-width: 100%;
}
button.tf-file .tf-label::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: var(--radius-sm);
}
.tf-base {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--color-text);
}
.tf-badge {
  flex: none;
}
.tf-badge.is-added {
  color: var(--color-diff-add-fg);
}
.tf-badge.is-deleted {
  color: var(--color-diff-del-fg);
}

.tf-skel-line {
  display: flex;
  align-items: center;
  height: 1lh;
}

.tf-more {
  display: flex;
  align-items: center;
  width: 100%;
  min-height: 28px;
  padding: 0 var(--space-2) 0 calc(var(--space-2) * 2 + var(--p-ic-sm));
  border: none;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  line-height: var(--leading-tight);
  text-align: left;
  cursor: pointer;
}
.tf-more:hover:not(:disabled) {
  background: var(--color-fill-2);
  color: var(--color-text);
}
.tf-more:disabled { cursor: default; }
.tf-more:focus-visible { outline: none; box-shadow: var(--p-focus-ring); }

.diffbar {
  display: inline-flex;
  width: 36px;
  height: 3px;
  border-radius: var(--radius-full);
  overflow: hidden;
  flex: none;
}
.seg-add {
  background: var(--color-diff-add-fg);
}
.seg-del {
  background: var(--color-diff-del-fg);
}
</style>
