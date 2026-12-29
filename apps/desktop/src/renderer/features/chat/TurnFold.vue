<script setup lang="ts">
import { computed, inject, nextTick, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, Tooltip } from '../../ui';
import { HistoryStateKey, PinScrollKey } from '../../core/contracts';
import BlockList from './BlockList.vue';
import { Markdown } from '../../markdown';
import ThinkingBlock from './ThinkingBlock.vue';
import RequestDebugRow from './RequestDebugRow.vue';
import ActivityRun from './ActivityRun.vue';
import { provideToolRowHoverIntentGroup } from './tool-calls/useToolRowHoverIntent';
import ToolCall from './ToolCall.vue';
import ContextCueRow from './ContextCueRow.vue';
import NotificationCard from './NotificationCard.vue';
import { useAnimatedFoldBody } from './useAnimatedFoldBody';
import { useTextTruncation } from './useTextTruncation';
import './foldChevron.css';
import { useDebugContextOverlay } from '../../client/composables';
import { formatDuration } from '../../core/lib';
import { renderBlockKey, toolNoteCue, turnWorkMs, type AssistantRenderBlock } from '../chatTurnRendering';
import { panelApiKey } from '../../client/panel';
import type { OpenMediaRequest } from '../../core/client/types';
import './streamSpacing.css';

const props = withDefaults(
  defineProps<{
    items: AssistantRenderBlock[];
    mobile?: boolean;
    streamingTailIndex?: number | null;
    activityRunTailIndex?: number | null;
    live?: boolean;
    parked?: boolean;
    seedMs?: number;
    createdMs?: number;
    endedMs?: number;
    durationMs?: number;
    resolveFilePath?: (path: string) => { path: string; assumed: boolean } | null;
    resolveImage?: (src: string) => Promise<string>;
  }>(),
  {
    mobile: false,
    streamingTailIndex: null,
    activityRunTailIndex: null,
    live: false,
    parked: false,
    seedMs: undefined,
    createdMs: undefined,
    endedMs: undefined,
    durationMs: undefined,
    resolveFilePath: undefined,
    resolveImage: undefined,
  },
);

provideToolRowHoverIntentGroup();

const emit = defineEmits<{
  openMedia: [payload: OpenMediaRequest];
  detach: [toolCallId: string];
}>();

const panelApi = inject(panelApiKey, undefined);

const { t, locale } = useI18n();
const { debugModeEnabled, showDebugContext } = useDebugContextOverlay();

const streaming = computed(() => props.live);
const visibleItems = computed(() => props.items.filter(block => block.kind !== 'text' || block.text));

const phase = computed<'live' | 'parked' | 'settled'>(() => {
  if (!props.live) return 'settled';
  return props.parked ? 'parked' : 'live';
});

const historyState = inject(HistoryStateKey, undefined);
const openKey = 'turn-fold';
const open = ref((historyState?.get(openKey) as boolean | undefined) ?? (false));
watch(open, value => historyState?.set(openKey, value), { flush: 'sync' });
const effectiveOpen = computed(() => streaming.value || open.value);

const { bodyMounted, bodyOpen, bodyStyle, foldOnCompletion } = useAnimatedFoldBody(effectiveOpen, open);

const pinScroll = inject(PinScrollKey, () => {});
const headEl = ref<HTMLElement | null>(null);

const nowMs = ref(Date.now());

let tick: ReturnType<typeof setInterval> | null = null;
function stopTick(): void {
  if (tick !== null) {
    clearInterval(tick);
    tick = null;
  }
}
onUnmounted(() => {
  stopTick();
});

watch(
  phase,
  (now, prev) => {
    if (now !== 'settled') {
      nowMs.value = Date.now();
      if (tick === null) {
        tick = setInterval(() => {
          nowMs.value = Date.now();
        }, 1000);
      }
    } else {
      stopTick();
    }
    if (prev !== undefined && prev !== 'settled' && now === 'settled') {
      foldOnCompletion();
    }
  },
  { immediate: true },
);

const startMs = computed(() => {
  if (props.seedMs === undefined) return props.createdMs;
  if (props.createdMs === undefined) return props.seedMs;
  return Math.min(props.seedMs, props.createdMs);
});

const spanMs = computed(() =>
  turnWorkMs({
    startMs: startMs.value,
    endedMs: props.endedMs,
    durationMs: props.durationMs,
    state:
      phase.value === 'settled'
        ? { phase: 'settled' }
        : { phase: 'live', nowMs: nowMs.value },
  }),
);

const tfSumEl = ref<HTMLElement | null>(null);
const { isTruncated: tfTruncated, refreshTruncation } = useTextTruncation(tfSumEl);
const tfTooltipText = computed(() => (tfTruncated.value ? label.value : null));

function toggle(): void {
  open.value = !open.value;
  void nextTick(() => {
    const el = headEl.value;
    if (el) pinScroll(el);
  });
}

const label = computed(() => {
  const duration = spanMs.value === undefined ? '' : formatDuration(spanMs.value, locale.value);
  return duration ? t('conversation.fold.worked', { duration }) : t('conversation.fold.workedUnknown');
});

function isBlockStreaming(block: { sourceIndex: number }): boolean {
  return block.sourceIndex === props.streamingTailIndex;
}

function isRunStreaming(block: { items: { sourceIndex: number }[] }): boolean {
  const last = block.items.at(-1);
  return last !== undefined && last.sourceIndex === props.streamingTailIndex;
}

function isRunLive(block: { items: { sourceIndex: number }[] }): boolean {
  const last = block.items.at(-1);
  return last !== undefined && last.sourceIndex === props.activityRunTailIndex;
}
</script>

<template>
  <div v-if="items.length > 0" class="turn-fold" :class="{ open: effectiveOpen, streaming }">
    <Tooltip v-if="!streaming" :text="tfTooltipText">
      <button
        ref="headEl"
        class="tf-head"
        type="button"
        :aria-expanded="open"
        @click="toggle"
        @pointerenter="refreshTruncation"
        @focusin="refreshTruncation"
      >
        <span ref="tfSumEl" class="tf-sum">{{ label }}</span>
        <Icon class="tf-car" name="chevron-right" size="sm" aria-hidden="true" />
      </button>
    </Tooltip>
    <div v-if="bodyMounted" class="tf-body" :class="{ open: bodyOpen }" :style="bodyStyle" :inert="!effectiveOpen">
      <div class="tf-body-inner">
        <BlockList :items="visibleItems" :item-key="renderBlockKey" :enabled="!!historyState" scope="turn-fold"><template #default="{ item: blk, index: bi }">
          <ThinkingBlock
            v-if="blk.kind === 'thinking'"
            :text="blk.thinking"
            :mobile="mobile"
            :streaming="isBlockStreaming(blk)"
            :started-at="blk.startedAt"
            :duration-ms="blk.durationMs"
          />
          <div v-else-if="blk.kind === 'text' && blk.text" class="msg">
            <Markdown
              :text="blk.text"
              :streaming="isBlockStreaming(blk)"
              :state-key="renderBlockKey(blk, bi)"
              :open-file="panelApi?.openFile"
              :resolve-file-path="props.resolveFilePath"
              :resolve-image="props.resolveImage"
            />
          </div>
          <ActivityRun
            v-else-if="blk.kind === 'activity-run'"
            :items="blk.items"
            :mobile="mobile"
            :live="isRunLive(blk)"
            :streaming="isRunStreaming(blk)"
            :resolve-file-path="props.resolveFilePath"
            :resolve-image="props.resolveImage"
            @open-media="emit('openMedia', $event)"
            @detach="emit('detach', $event)"
          />
          <template v-else-if="blk.kind === 'tool'">
            <ToolCall
              :tool="blk.tool"
              :mobile="mobile"
              :resolve-file-path="props.resolveFilePath"
              :resolve-image="props.resolveImage"
              @open-media="emit('openMedia', $event)"
              @detach="emit('detach', $event)"
            />
            <ContextCueRow v-if="showDebugContext && blk.tool.note" :cue="toolNoteCue(blk.tool)!" />
          </template>
          <NotificationCard v-else-if="blk.kind === 'notification'" :items="blk.items" />
          <ContextCueRow v-else-if="blk.kind === 'context'" :cue="blk.cue" />
          <template v-if="debugModeEnabled && (blk.kind === 'thinking' || blk.kind === 'text' || blk.kind === 'tool')"><RequestDebugRow v-for="(debug, di) in blk.debug ?? []" :key="di" :debug="debug" /></template>
        </template></BlockList>
      </div>
    </div>
  </div>
</template>

<style scoped>
.turn-fold {
  display: flex;
  flex-direction: column;
}

.tf-head {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  width: 100%;
  min-height: 20px;
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-faint);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: 20px;
  text-align: left;
  cursor: pointer;
  user-select: none;
  transition: color var(--duration-base) var(--ease-out);
}
.tf-head:hover {
  color: var(--color-text-muted);
}
.tf-head:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 2px var(--color-accent-soft);
}

.tf-sum {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: var(--weight-regular);
}
.tf-body {
  display: grid;
  grid-template-rows: minmax(0, 0fr);
  overflow: hidden;
  position: relative;
  margin-right: calc(-1 * var(--space-1-5));
  transition: grid-template-rows var(--duration-base) var(--ease-out);
}
.tf-body.open {
  grid-template-rows: minmax(0, 1fr);
}

.tf-body-inner {
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  padding-right: var(--space-1-5);
}

.turn-fold.streaming .tf-body-inner > .msg:first-child,
.turn-fold.streaming .tf-body-inner > :deep(.think:first-child),
.turn-fold.streaming .tf-body-inner > :deep(.tool-group:first-child),
.turn-fold.streaming .tf-body-inner > :deep(.activity-run:first-child),
.turn-fold.streaming .tf-body-inner > :deep(.agent-group:first-child),
.turn-fold.streaming .tf-body-inner > :deep(.tool-line:first-child),
.turn-fold.streaming .tf-body-inner > :deep(.ntf-list:first-child),
.turn-fold.streaming .tf-body-inner > :deep(.media-tool:first-child),
.turn-fold.streaming .tf-body-inner > :deep(.ask-receipt:first-child),
.turn-fold.streaming .tf-body-inner > :deep(.block-list > .history-row:first-child > .msg),
.turn-fold.streaming .tf-body-inner > :deep(.block-list > .history-row:first-child > .think),
.turn-fold.streaming .tf-body-inner > :deep(.block-list > .history-row:first-child > .tool-group),
.turn-fold.streaming .tf-body-inner > :deep(.block-list > .history-row:first-child > .activity-run),
.turn-fold.streaming .tf-body-inner > :deep(.block-list > .history-row:first-child > .agent-group),
.turn-fold.streaming .tf-body-inner > :deep(.block-list > .history-row:first-child > .tool-line),
.turn-fold.streaming .tf-body-inner > :deep(.block-list > .history-row:first-child > .ntf-list),
.turn-fold.streaming .tf-body-inner > :deep(.block-list > .history-row:first-child > .media-tool),
.turn-fold.streaming .tf-body-inner > :deep(.block-list > .history-row:first-child > .ask-receipt) {
  margin-top: 0;
}

.tf-body-inner .msg {
  font-size: var(--text-base);
  line-height: var(--leading-prose);
  color: var(--color-text);
  font-weight: var(--weight-medium);
}
.tf-body-inner .msg :deep(p) { margin: 0; }
.tf-body-inner .msg :deep(p + p) { margin-top: var(--space-2); }

@container (min-width: 760px) {
  .tf-body.open:has(.md-table-wide),
  .tf-body-inner:has(.md-table-wide) {
    overflow: visible;
  }
  .tf-body-inner .msg :deep(.markstream-vue.markdown-renderer:has(.md-table-actions)) {
    content-visibility: visible;
  }
  .tf-body-inner .msg :deep(.md-table-scroll-host) {
    margin-right: calc(var(--markdown-code-action-size) + var(--markdown-code-action-gap));
  }
  .tf-body-inner .msg :deep(.table-node-wrapper.md-table-wide) {
    margin-left: calc(0.5 * min((var(--markdown-code-action-size) + var(--markdown-code-action-gap)), var(--md-table-wide-full) - var(--md-table-wide-width)));
  }
  .tf-body-inner .msg :deep(.table-node-wrapper:not(.md-table-wide)) {
    --table-cell-cap: min(var(--p-table-cell-max), 36cqi);
  }
}

</style>
<style scoped src="./markdown-wide-table.css"></style>
