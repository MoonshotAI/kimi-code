<script setup lang="ts">
import { computed, inject } from 'vue';
import { useI18n } from 'vue-i18n';
import { panelApiKey } from '../../client/panel';
import type { ChatTurn } from '../../core/client/types';
import { formatDuration, formatMessageTime, formatTokens } from '../../core/lib';
import { Markdown } from '../../markdown';
import { Icon, IconButton } from '../../ui';
import { cleanCompactionSummary, compactionFailureDetail } from './compactionSummary';
import { useHistoryState } from './historyState';
import ToolDisclosure from './tool-calls/ToolDisclosure.vue';
import ToolPanel from './tool-calls/ToolPanel.vue';

const props = withDefaults(
  defineProps<{
    turn: ChatTurn;
    resolveFilePath?: (path: string) => { path: string; assumed: boolean } | null;
    resolveImage?: (src: string) => Promise<string>;
  }>(),
  { resolveFilePath: undefined, resolveImage: undefined },
);

const { t, locale } = useI18n();
const panelApi = inject(panelApiKey, undefined);

const isAuto = computed(() => props.turn.compaction?.trigger === 'auto');
const error = computed(() => props.turn.compaction?.error);
const failed = computed(() => error.value !== undefined);

const summaryText = computed(() => cleanCompactionSummary(props.turn.text));
const canExpand = computed(() => failed.value || summaryText.value.length > 0);
const open = useHistoryState(`compaction:${props.turn.id}:open`, false);
const canOpenPanel = computed(() => props.turn.text.trim().length > 0 && panelApi?.openCompaction !== undefined);
const panelOpen = computed(() => canOpenPanel.value && panelApi?.isCompactionOpen?.(props.turn.id) === true);

const baseLabel = computed(() => {
  if (failed.value) {
    return t(isAuto.value ? 'conversation.compactionFailedAuto' : 'conversation.compactionFailed');
  }
  return t(isAuto.value ? 'conversation.compactedAuto' : 'conversation.compactedPlain');
});

const tokenDelta = computed(() => {
  const c = props.turn.compaction;
  if (typeof c?.tokensBefore !== 'number' || typeof c?.tokensAfter !== 'number') return '';
  return t('conversation.compactedTokens', {
    before: formatTokens(c.tokensBefore),
    after: formatTokens(c.tokensAfter),
  });
});

const savedTokens = computed(() => {
  const c = props.turn.compaction;
  if (typeof c?.tokensBefore !== 'number' || typeof c?.tokensAfter !== 'number') return 0;
  return Math.max(0, c.tokensBefore - c.tokensAfter);
});

const savedLabel = computed(() => (savedTokens.value > 0 ? `-${formatTokens(savedTokens.value)}` : ''));

const durationLabel = computed(() => {
  const ms = props.turn.durationMs;
  if (ms === undefined) return '';
  return formatDuration(ms, locale.value);
});

const timeLabel = computed(() => {
  const startMs = props.turn.createdAt === undefined ? NaN : Date.parse(props.turn.createdAt);
  const stamp =
    props.turn.endedAt ??
    (Number.isFinite(startMs) && props.turn.durationMs !== undefined
      ? new Date(startMs + props.turn.durationMs).toISOString()
      : props.turn.createdAt);
  return stamp === undefined ? '' : formatMessageTime(stamp, t('conversation.yesterday'));
});

const summaryMeta = computed(() => {
  const parts = [t(isAuto.value ? 'conversation.compaction.triggerAuto' : 'conversation.compaction.triggerManual')];
  if (savedTokens.value > 0) {
    parts.push(t('conversation.compaction.savedMeta', { saved: formatTokens(savedTokens.value) }));
  }
  if (durationLabel.value !== '') {
    parts.push(t('conversation.compaction.durationMeta', { duration: durationLabel.value }));
  }
  if (timeLabel.value !== '') parts.push(timeLabel.value);
  return parts.join(' · ');
});

const failureDetail = computed(() => (error.value === undefined ? '' : compactionFailureDetail(error.value)));

function openSummaryPanel(): void {
  if (!canOpenPanel.value) return;
  panelApi?.openCompaction?.({ turnId: props.turn.id });
}
</script>

<template>
  <div class="compaction-notice turn-anchor" :data-turn-id="turn.id">
    <ToolDisclosure
      :status="failed ? 'error' : 'ok'"
      :open="open"
      :expandable="canExpand"
      @toggle="open = !open"
    >
      <template #leading><Icon name="collapse" size="sm" /></template>
      <span class="tl-name" :class="{ 'cn-error-name': failed }">{{ baseLabel }}</span>
      <span v-if="error" class="tl-faint" :title="failureDetail">{{ error.message }}</span>
      <template v-else>
        <span v-if="tokenDelta" class="tl-faint cn-num">{{ tokenDelta }}</span>
        <span v-if="savedLabel" class="tl-faint cn-num">{{ savedLabel }}</span>
      </template>
      <template v-if="!failed && durationLabel" #trailing>
        <span class="tl-chip cn-num">{{ durationLabel }}</span>
      </template>
      <template #body>
        <ToolPanel
          v-if="failed"
          :title="t('conversation.compaction.errorTitle')"
          :meta="timeLabel"
          :copy-text="failureDetail"
        >
          <pre class="cn-error-detail">{{ failureDetail }}</pre>
        </ToolPanel>
        <ToolPanel
          v-else
          :title="t('panel.tabs.compaction')"
          :meta="summaryMeta"
          :copy-text="summaryText"
          scroll
        >
          <template v-if="canOpenPanel" #actions>
            <IconButton
              size="sm"
              :label="t('conversation.compaction.openPanel')"
              :tooltip="t('conversation.compaction.openPanel')"
              :pressed="panelOpen"
              @click.stop="openSummaryPanel"
            >
              <Icon name="panel-expand-right" size="md" />
            </IconButton>
          </template>
          <div class="cn-summary">
            <Markdown
              :text="summaryText"
              :state-key="`compaction:${turn.id}`"
              :open-file="panelApi?.openFile"
              :resolve-file-path="props.resolveFilePath"
              :resolve-image="props.resolveImage"
            />
          </div>
        </ToolPanel>
      </template>
    </ToolDisclosure>
  </div>
</template>

<style scoped>
.compaction-notice {
  width: 100%;
  min-width: 0;
}

.cn-num {
  font-variant-numeric: tabular-nums;
}

.compaction-notice .cn-error-name {
  color: var(--color-danger);
}

.cn-error-detail {
  margin: 0;
  font-family: var(--font-mono);
  font-size: var(--text-sm);
  line-height: var(--leading-normal);
  color: var(--color-danger);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.cn-summary {
  --markdown-body-font-size: var(--text-base);
  --markdown-body-line-height: var(--leading-normal);
  --markdown-h1-font-size: var(--text-lg);
  --markdown-h2-font-size: var(--text-base);
  --markdown-h3-font-size: var(--text-base);
  --markdown-h1-line-height: var(--leading-normal);
  --markdown-h2-line-height: var(--leading-normal);
  --markdown-h3-line-height: var(--leading-normal);
  --markdown-quote-font-size: var(--text-base);
  --markdown-quote-line-height: var(--leading-normal);
  --markdown-table-font-size: var(--text-base);
  --markdown-table-line-height: var(--leading-normal);
  --markdown-code-font-size: var(--code-font-size);
  --markdown-code-header-font-size: var(--code-font-size);
  --markdown-block-space-before: var(--space-2);
  --markdown-heading-space-before: var(--space-3);
  --markdown-paragraph-gap: var(--space-2);
  --markdown-list-indent: 1.25rem;
  --markdown-list-item-gap: var(--space-1);
  --markdown-list-group-gap: var(--space-2);
  --markdown-task-item-gap: var(--space-1);
  font-family: var(--font-transcript);
  color: var(--color-text);
}
</style>
