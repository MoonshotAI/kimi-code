<script lang="ts">
export type CompactPhase = 'idle' | 'queued' | 'compacting';

export function resolveCompactPhase(
  compaction: { status?: string } | null | undefined,
  pendingCompaction: { promptId?: string } | null | undefined,
): CompactPhase {
  if (compaction?.status === 'running') return 'compacting';
  if (pendingCompaction !== undefined && pendingCompaction !== null) return 'queued';
  return 'idle';
}
</script>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon, Skeleton, Spinner } from '@moonshot-ai/app-ui';
import type { SessionContextSummary } from '@moonshot-ai/app-core/api';
import ContextComposition from './ContextComposition.vue';

const SKELETON_ROWS = [
  { label: '48%', value: '44px' },
  { label: '36%', value: '40px' },
  { label: '42%', value: '46px' },
  { label: '32%', value: '38px' },
] as const;

const props = withDefaults(defineProps<{
  snapshot: SessionContextSummary | null;
  ctxUsed?: number;
  ctxMax?: number;
  loopControl?: unknown;
  loading?: boolean;
  error?: string;
  canCompact?: boolean;
  compactPhase?: CompactPhase;
  canOpenDetail?: boolean;
  showDivider?: boolean;
}>(), {
  loading: false,
  error: '',
  canCompact: false,
  compactPhase: 'idle',
  canOpenDetail: false,
  showDivider: false,
});

const emit = defineEmits<{
  compact: [];
  cancelCompact: [];
  openDetail: [];
}>();

const { t } = useI18n();

const hasContent = computed(() => (props.snapshot?.groups ?? []).some((group) => group.tokens > 0));
const compactLabel = computed(() => {
  if (props.compactPhase === 'compacting') return t('inspector.compactingContext');
  if (props.compactPhase === 'queued') return t('inspector.compactQueued');
  return t('inspector.compactContext');
});
</script>

<template>
  <div class="ctx-summary">
    <div class="ctx-summary-body">
      <ContextComposition
        :snapshot="snapshot"
        :ctx-used="ctxUsed"
        :ctx-max="ctxMax"
        :loop-control="loopControl"
      />
      <div v-if="loading && !snapshot" class="ctx-summary-loading" role="status">
        <Skeleton height="6px" />
        <div class="ctx-summary-skeleton-list">
          <div v-for="(row, idx) in SKELETON_ROWS" :key="idx" class="ctx-summary-skeleton-row">
            <Skeleton width="8px" height="8px" class="ctx-summary-skeleton-dot" />
            <Skeleton :width="row.label" height="6px" />
            <span class="ctx-summary-skeleton-spacer" />
            <Skeleton :width="row.value" height="6px" />
          </div>
        </div>
      </div>
      <div v-else-if="error && !snapshot" class="ctx-summary-error" role="alert">
        {{ error }}
      </div>
      <span v-else-if="!hasContent" class="ctx-empty-text">{{ t('inspector.noContext') }}</span>
    </div>

    <div v-if="showDivider" class="ctx-summary-divider" />

    <div class="ctx-summary-actions">
      <Button
        variant="secondary"
        size="xs"
        class="ctx-summary-btn"
        :class="{
          'is-compacting': compactPhase === 'compacting',
          'is-queued': compactPhase === 'queued',
        }"
        :icon="compactPhase === 'queued' ? 'clock' : ''"
        :title="compactPhase === 'queued' ? t('inspector.cancelQueuedCompact') : undefined"
        :disabled="compactPhase === 'compacting' || (compactPhase === 'idle' && (!canCompact || (loading && !snapshot)))"
        :aria-busy="compactPhase === 'compacting' || undefined"
        @click="compactPhase === 'queued' ? emit('cancelCompact') : emit('compact')"
      >
        <Spinner v-if="compactPhase === 'compacting'" size="xs" />
        <span>{{ compactLabel }}</span>
        <Icon v-if="compactPhase === 'queued'" name="close" size="sm" />
      </Button>
      <Button
        v-if="canOpenDetail"
        variant="secondary"
        size="xs"
        class="ctx-summary-btn"
        @click="emit('openDetail')"
      >
        {{ t('inspector.viewDetails') }}
      </Button>
    </div>
  </div>
</template>

<style scoped>
.ctx-summary {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  font-family: var(--font-ui);
}
.ctx-summary-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.ctx-summary-loading {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-05) 0;
}
.ctx-summary-loading :deep(.ui-skeleton) {
  background: var(--color-fill-2);
}
.ctx-summary-skeleton-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-1-5);
}
.ctx-summary-skeleton-row {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  min-height: 16px;
}
.ctx-summary-skeleton-dot {
  flex: none;
  border-radius: var(--radius-context-segment);
}
.ctx-summary-skeleton-spacer {
  flex: 1;
}
.ctx-summary-error {
  font-size: var(--text-xs);
  color: var(--color-danger);
  overflow-wrap: anywhere;
}
.ctx-empty-text {
  font-size: var(--text-xs);
  color: var(--color-text-faint);
}
.ctx-summary-divider {
  height: var(--p-hairline);
  background: var(--color-line);
}
.ctx-summary-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.ctx-summary-btn {
  flex: 1;
}
.ctx-summary-btn.is-compacting:disabled {
  cursor: progress;
}
.ctx-summary-btn.is-compacting :deep(.ui-button__content) {
  gap: var(--space-1);
}
.ctx-summary-btn.is-queued :deep(.ui-button__content) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
}
</style>
