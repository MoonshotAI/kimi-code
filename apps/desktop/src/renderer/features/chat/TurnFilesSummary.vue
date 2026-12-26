<script setup lang="ts">
import { useHistoryState } from './historyState';
import { computed, inject } from 'vue';
import { useI18n } from 'vue-i18n';
import { Card, Icon, Skeleton } from '../../ui';
import { panelApiKey } from '../../client/panel';
import type { TurnFileChange } from '../../core/client/types';
import { basename } from '../../core/lib';
import { pathRelativeTo } from '../../core/lib';
import ActivityLine from './ActivityLine.vue';
import { ProjectChatContextKey } from './projectChatContext';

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
const projectChat = inject(ProjectChatContextKey, undefined);
const asLine = computed(() => projectChat?.scope.value !== undefined && projectChat.side.value === 'chat');
const interactive = computed(() => props.interactive !== false);

const PREVIEW_COUNT = 3;
const SKELETON_WIDTHS = ['9rem', '12rem', '7rem'];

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
    dir: dirOf(change.path),
    base: baseOf(change.path),
  }));
});
const skeletonRows = computed(() => (loading.value ? (expanded.value ? fileCount.value : Math.min(fileCount.value, PREVIEW_COUNT)) : 0));
const hiddenCount = computed(() => Math.max(0, props.changes.length - PREVIEW_COUNT));
const showMoreRow = computed(() => fileCount.value > PREVIEW_COUNT);
const moreLabel = computed(() =>
  expanded.value
    ? t('conversation.turnFiles.showLess')
    : hiddenCount.value === 1
      ? t('conversation.turnFiles.moreOne')
      : t('conversation.turnFiles.more', { number: hiddenCount.value }),
);

function displayPath(path: string): string {
  const relative = props.cwd ? pathRelativeTo(path, props.cwd) : null;
  if (relative !== null) return relative || basename(path);
  return path.replace(/\\/g, '/');
}

function dirOf(path: string): string {
  const disp = displayPath(path);
  const idx = Math.max(disp.lastIndexOf('/'), disp.lastIndexOf('\\'));
  return idx > 0 ? disp.slice(0, idx) : '';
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

const lineName = computed(() => {
  const n = props.changes.length;
  return n === 1 ? baseOf(props.changes[0]!.path) : t('projects.activity.files', { n }, n);
});
const lineItems = computed(() =>
  props.changes.length > 1 ? props.changes.map(({ path }) => ({ id: path, title: baseOf(path) })) : undefined);

function openPath(path: string): void {
  const change = props.changes.find((item) => item.path === path);
  if (change !== undefined) openChange(change);
}
</script>

<template>
  <ActivityLine
    v-if="asLine && !loading"
    class="files-line"
    kind="file"
    icon="file-edit"
    title="projects.activity.changed"
    :name="lineName"
    :target="lineItems === undefined && interactive ? changes[0]?.path : undefined"
    :items="lineItems"
    :open="expanded"
    @toggle="expanded = !expanded"
    @open="openPath"
  />
  <div v-else-if="!asLine" class="turn-files" :aria-busy="loading || undefined">
    <Card>
      <template #head>
        <span class="tf-ic" aria-hidden="true"><Icon name="pencil" size="sm" /></span>
        <span v-if="loading" class="tf-title tf-skel-line"><Skeleton width="8rem" height="0.75em" /></span>
        <span v-else class="tf-title">{{ title }}</span>
        <template v-if="!loading && hasTotals">
          <span class="tf-stats">
            <span v-if="totals.added > 0" class="tf-add">+{{ totals.added }}</span>
            <span v-if="totals.removed > 0" class="tf-del">−{{ totals.removed }}</span>
            <span class="diffbar" aria-hidden="true">
              <span class="seg-add" :style="{ flexGrow: totals.added }" />
              <span class="seg-del" :style="{ flexGrow: totals.removed }" />
            </span>
          </span>
        </template>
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
        <li v-for="row in loading ? [] : visibleRows" :key="row.change.path" class="tf-row">
          <component
            :is="interactive ? 'button' : 'span'"
            class="tf-file"
            :type="interactive ? 'button' : undefined"
            :aria-label="interactive ? displayPath(row.change.path) : undefined"
            :data-file-path="row.change.path"
            :data-file-deleted="row.change.status === 'deleted' ? '' : undefined"
            @click="interactive && openChange(row.change)"
          ><span class="tf-base">{{ row.base }}</span><span v-if="row.dir" class="tf-dir">{{ row.dir }}</span></component>
          <span v-if="row.stats" class="tf-stats">
            <span v-if="row.stats.added > 0" class="tf-add">+{{ row.stats.added }}</span>
            <span v-if="row.stats.removed > 0" class="tf-del">−{{ row.stats.removed }}</span>
          </span>
        </li>
      </ul>

      <template v-if="showMoreRow" #foot>
        <button v-if="loading" type="button" class="tf-more" aria-hidden="true" tabindex="-1" disabled>
          <Skeleton width="6rem" height="0.75em" />
        </button>
        <button v-else type="button" class="tf-more" :aria-expanded="expanded" @click="expanded = !expanded">
          {{ moreLabel }}
          <Icon class="tf-more-car" :class="{ open: expanded }" name="chevron-down" size="sm" aria-hidden="true" />
        </button>
      </template>
    </Card>
  </div>
</template>

<style scoped>
.files-line { margin-top: var(--chat-block-gap); }
.turn-files {
  margin-top: var(--chat-block-gap);
}

.turn-files :deep(.ui-card__head) {
  font-family: var(--font-ui);
  font-weight: var(--weight-regular);
  padding: var(--space-2) var(--space-3);
}
.turn-files :deep(.ui-card__body) {
  padding: var(--space-1) var(--space-3);
}
.turn-files :deep(.ui-card__foot) {
  padding: 0;
  justify-content: stretch;
}

.tf-ic {
  display: inline-flex;
  align-items: center;
  color: var(--color-text-faint);
  flex: none;
}
.tf-title {
  font-size: var(--text-sm);
  color: var(--color-text);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tf-stats {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  flex: none;
}
.tf-add,
.tf-del {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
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
  margin-left: var(--space-2);
  height: 24px;
  padding: 0 8px;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-muted);
  font: inherit;
  font-size: var(--text-xs);
  cursor: pointer;
}
.tf-review:hover {
  background: var(--color-hover);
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
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-width: 0;
  padding: var(--space-1) 0;
  font-size: var(--text-sm);
  line-height: var(--leading-tight);
}

.tf-file {
  display: flex;
  align-items: baseline;
  gap: var(--space-3);
  border: none;
  border-radius: var(--radius-xs);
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
button.tf-file:hover .tf-base,
button.tf-file:hover .tf-dir {
  text-decoration: underline;
  text-decoration-color: var(--color-text-faint);
  text-underline-offset: 3px;
}
.tf-file:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.tf-dir {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  direction: rtl;
  text-align: left;
  color: var(--color-text-faint);
}
.tf-dir::before,
.tf-dir::after {
  content: '\200E';
}
.tf-base {
  flex: none;
  font-weight: var(--weight-medium);
  color: var(--color-text);
}

.tf-skel-line {
  display: flex;
  align-items: center;
  height: 1lh;
}

.tf-more {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  width: 100%;
  height: 30px;
  padding: 0 var(--space-3);
  border: none;
  background: none;
  color: inherit;
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  text-align: left;
  cursor: pointer;
  justify-content: flex-start;
}
.tf-more:hover:not(:disabled) { background: var(--color-hover); }
.tf-more:disabled { cursor: default; }
.tf-more:focus-visible { outline: none; box-shadow: var(--p-focus-ring); }
.tf-more-car {
  color: var(--color-text-faint);
  transition: transform var(--duration-base) var(--ease-out);
}
.tf-more-car.open {
  transform: rotate(180deg);
}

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
