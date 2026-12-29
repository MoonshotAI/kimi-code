<script setup lang="ts">
import { computed, inject, nextTick, provide, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, Tooltip } from '../../ui';
import { HistoryStateKey, PinScrollKey } from '../../core/contracts';
import BlockList from './BlockList.vue';
import { useHistoryState } from './historyState';
import { useActivityRunFolding, useDebugContextOverlay } from '../../client/composables';
import ThinkingBlock from './ThinkingBlock.vue';
import ToolCall from './ToolCall.vue';
import ContextCueRow from './ContextCueRow.vue';
import RequestDebugRow from './RequestDebugRow.vue';
import { useAnimatedFoldBody } from './useAnimatedFoldBody';
import { useScrollFade } from './useScrollFade';
import { useMaxHeightFold } from './useMaxHeightFold';
import { useTextTruncation } from './useTextTruncation';
import { animateInnerScroll, computeInnerRevealBottomGap, computeInnerRevealScrollTop } from './activityInnerReveal';
import './scrollFade.css';
import './foldChevron.css';
import BrowserReceiptStrip from './tool-calls/browser/BrowserReceiptStrip.vue';
import BrowserLiveEntry from './tool-calls/browser/BrowserLiveEntry.vue';
import BrowserRetryRun from './tool-calls/browser/BrowserRetryRun.vue';
import { BrowserToolContextKey } from './tool-calls/browserToolContext';
import { provideToolRowHoverIntentGroup } from './tool-calls/useToolRowHoverIntent';
import { GroupChildToggleKey, SoleItemOpenKey } from './tool-calls/toolStatusContext';
import { browserToolFailed } from './tool-calls/browserToolPresentation';
import { foldBrowserRetries, type ActivityRunItem } from './tool-calls/browserRetries';
import { toolNoteCue, toolStackKey, type ActivityItem } from '../chatTurnRendering';
import type { OpenMediaRequest } from '../../core/client/types';
import { summarizeActivity, summarizeLive, type SummaryClause, type SummaryTone } from '../lib/activitySummary';
import type { ToolCall as ToolCallData } from '../../core/client/types';

const props = withDefaults(
  defineProps<{
    items: ActivityItem[];
    mobile?: boolean;
    live?: boolean;
    streaming?: boolean;
    forceOpen?: boolean;
    resolveFilePath?: (path: string) => { path: string; assumed: boolean } | null;
    resolveImage?: (src: string) => Promise<string>;
  }>(),
  { mobile: false, live: false, streaming: false, forceOpen: false, resolveFilePath: undefined, resolveImage: undefined },
);

const emit = defineEmits<{
  openMedia: [payload: OpenMediaRequest];
  detach: [toolCallId: string];
}>();

provideToolRowHoverIntentGroup();

const lastItem = computed(() => props.items.at(-1));

const currentItem = computed<ActivityItem | null>(() => {
  const last = lastItem.value;
  if (props.streaming && last?.kind === 'thinking') return last;
  for (let i = props.items.length - 1; i >= 0; i--) {
    const item = props.items[i];
    if (item?.kind === 'tool' && item.tool.status === 'running') return item;
  }
  return null;
});

const browserContexts = inject(BrowserToolContextKey, undefined);
const contextOf = (tool: ToolCallData) => browserContexts?.value.get(tool);
const folded = computed(() => foldBrowserRetries(props.items, contextOf));

const runStatus = computed<'running' | 'error' | 'done'>(() => {
  if (props.live || props.streaming) return 'running';
  for (const item of props.items) {
    if (item.kind === 'tool' && item.tool.status === 'running') return 'running';
  }
  for (const item of props.items) {
    if (item.kind === 'tool' && browserToolFailed(item.tool) && !folded.value.recovered.has(item.tool)) return 'error';
  }
  return 'done';
});

const isSole = computed(() => props.items.length === 1);
const soleInnerOpen = ref(false);
provide(SoleItemOpenKey, computed({
  get: () => (isSole.value ? soleInnerOpen.value : undefined),
  set: (value) => {
    if (isSole.value && value !== undefined) soleInnerOpen.value = value;
  },
}));

const historyState = inject(HistoryStateKey, undefined);
const openKey = `activity:${props.items[0] ? itemKey(props.items[0]) : ''}`;
const open = ref((historyState?.get(openKey) as boolean | undefined) ?? (runStatus.value === 'running' && !isSole.value));
watch(open, value => historyState?.set(openKey, value), { flush: 'sync' });
const { activityRunFolding } = useActivityRunFolding();
const { debugModeEnabled, showDebugContext } = useDebugContextOverlay();
const effectiveOpen = computed(() => props.forceOpen || !activityRunFolding.value || open.value);
const { bodyMounted, bodyOpen, bodyStyle, foldOnCompletion } = useAnimatedFoldBody(effectiveOpen, open);
const limitBodyHeightMode = computed(() => activityRunFolding.value && !props.forceOpen);
const limitBodyHeight = computed(() => bodyOpen.value && limitBodyHeightMode.value);

const bodyInnerEl = ref<HTMLElement | null>(null);
let cancelInnerReveal: (() => void) | null = null;

function openBodyRenderedHeight(row: HTMLElement): number {
  const bodyEl = row.querySelector<HTMLElement>(':scope > .tl-body, :scope > .think-body');
  return bodyEl ? bodyEl.getBoundingClientRect().height : 0;
}

function openBodyNaturalHeight(row: HTMLElement): number {
  const toolBody = row.querySelector<HTMLElement>(':scope > .tl-body');
  if (toolBody) {
    const inner = toolBody.firstElementChild as HTMLElement | null;
    return (inner ? inner.scrollHeight : 0) || toolBody.getBoundingClientRect().height;
  }
  const thinkBody = row.querySelector<HTMLElement>(':scope > .think-body');
  if (thinkBody) {
    const inner = thinkBody.firstElementChild as HTMLElement | null;
    return (inner ? inner.offsetHeight || inner.scrollHeight : 0) || thinkBody.getBoundingClientRect().height;
  }
  return 0;
}

function sumExtra(heights: Iterable<number>): number {
  let extra = 0;
  for (const h of heights) {
    if (h > 0) extra += Math.min(h, 260) + 6;
  }
  return Math.min(Math.round(extra), 320);
}

function updateExtraHeight(el: HTMLElement): void {
  const heights: number[] = [];
  el.querySelectorAll<HTMLElement>('.tool-line.open, .think.open').forEach((row) => {
    heights.push(openBodyRenderedHeight(row));
  });
  const value = `${sumExtra(heights)}px`;
  if (el.style.getPropertyValue('--ar-extra') !== value) el.style.setProperty('--ar-extra', value);
}

const { fade, scrollable, followToEnd, resetToStart, measure } = useScrollFade(bodyInnerEl, limitBodyHeight, updateExtraHeight);
const foldStyle = useMaxHeightFold(effectiveOpen, bodyInnerEl);

function findBottomDockInfo(container: HTMLElement): { dockTop: number; veilPx: number } | null {
  let host = container.parentElement;
  while (host) {
    const dock = host.querySelector<HTMLElement>('.chat-dock');
    if (dock) {
      const rect = dock.getBoundingClientRect();
      if (rect.height > 0) {
        const pseudoTop = parseFloat(getComputedStyle(dock, '::before').top);
        const veilPx = Number.isFinite(pseudoTop) && pseudoTop < 0 ? -pseudoTop : 48;
        return { dockTop: rect.top, veilPx };
      }
    }
    host = host.parentElement;
  }
  return null;
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function handleGroupChildToggle(childHeadEl: HTMLElement, opening: boolean): boolean {
  if (!opening) {
    cancelInnerReveal?.();
    return false;
  }
  if (!effectiveOpen.value || !limitBodyHeightMode.value) return false;
  const container = bodyInnerEl.value;
  if (!container || !container.contains(childHeadEl)) return false;
  const row = childHeadEl.closest<HTMLElement>('.tool-line, .think');
  if (!row) return false;
  void nextTick(() => {
    if (!container.isConnected || !effectiveOpen.value || !limitBodyHeightMode.value || !row.classList.contains('open')) return;
    cancelInnerReveal?.();
    const currentViewHeight = container.clientHeight;
    if (currentViewHeight <= 0) return;
    const currentScrollTop = container.scrollTop;
    const rowHead = row.querySelector<HTMLElement>(':scope > .tl-head, :scope > .think-head') ?? childHeadEl;
    const headHeight = rowHead.offsetHeight || rowHead.getBoundingClientRect().height;
    const naturalBodyHeight = openBodyNaturalHeight(row);
    const naturalHeights: number[] = [];
    container.querySelectorAll<HTMLElement>('.tool-line.open, .think.open').forEach((openRow) => {
      naturalHeights.push(openBodyNaturalHeight(openRow));
    });
    const rootFontSize = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const viewportHeight = document.documentElement.clientHeight || window.innerHeight;
    const baseCap = Math.min(18 * rootFontSize, viewportHeight * 0.5);
    const finalExtra = sumExtra(naturalHeights);
    const naturalBodyGain = Math.max(0, naturalBodyHeight - openBodyRenderedHeight(row));
    const finalViewHeight = Math.max(
      currentViewHeight,
      Math.min(baseCap + finalExtra, container.scrollHeight + naturalBodyGain),
    );
    const containerRect = container.getBoundingClientRect();
    const headContentTop = rowHead.getBoundingClientRect().top - containerRect.top + currentScrollTop;
    const dockInfo = findBottomDockInfo(container);
    const dockVeilTopOffset = dockInfo ? dockInfo.dockTop - dockInfo.veilPx - containerRect.top : null;
    const groupFadeHeight = parseFloat(getComputedStyle(container).getPropertyValue('--space-6')) || 24;
    const bottomGap = computeInnerRevealBottomGap({
      viewHeight: finalViewHeight,
      groupFadeHeight,
      dockVeilTopOffset,
    });
    const targetScrollTop = computeInnerRevealScrollTop({
      headContentTop,
      rowHeight: headHeight + naturalBodyHeight,
      viewHeight: finalViewHeight,
      currentScrollTop,
      bottomGap,
    });
    updateExtraHeight(container);
    const groupHead = headEl.value;
    if (groupHead) pinScroll(groupHead, 500);
    cancelInnerReveal = animateInnerScroll(container, targetScrollTop, {
      durationMs: 160,
      reducedMotion: prefersReducedMotion(),
      beforeFrame: () => updateExtraHeight(container),
      onDone: () => {
        cancelInnerReveal = null;
        updateExtraHeight(container);
        measure();
      },
    });
  });
  return true;
}

provide(GroupChildToggleKey, handleGroupChildToggle);

watch(effectiveOpen, (next) => {
  if (!next) cancelInnerReveal?.();
});

watch(
  bodyInnerEl,
  (el, _prev, onCleanup) => {
    if (!el || typeof MutationObserver === 'undefined') return;
    let openContentObserver: ResizeObserver | null = null;
    const syncOpenContentObserver = (): void => {
      if (typeof ResizeObserver === 'undefined') return;
      openContentObserver ??= new ResizeObserver(() => measure());
      openContentObserver.disconnect();
      el.querySelectorAll<HTMLElement>('.tool-line.open > .tl-body, .think.open > .think-body')
        .forEach((node) => openContentObserver?.observe(node));
    };
    const mutationObserver = new MutationObserver((records) => {
      let relevant = false;
      for (const record of records) {
        if (record.type === 'childList') {
          relevant = true;
          break;
        }
        if (record.target instanceof HTMLElement && record.target.matches('.tool-line, .think')) {
          const hadOpen = (record.oldValue ?? '').split(/\s+/).includes('open');
          if (hadOpen !== record.target.classList.contains('open')) {
            relevant = true;
            break;
          }
        }
      }
      if (!relevant) return;
      syncOpenContentObserver();
      measure();
    });
    mutationObserver.observe(el, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['class'],
      attributeOldValue: true,
    });
    syncOpenContentObserver();
    onCleanup(() => {
      mutationObserver.disconnect();
      openContentObserver?.disconnect();
      cancelInnerReveal?.();
    });
  },
  { immediate: true, flush: 'post' },
);

watch(effectiveOpen, (next) => {
  if (next) nextTick(() => (runStatus.value === 'running' ? followToEnd(true) : resetToStart()));
}, { flush: 'post' });

watch(() => props.items.length, (next, prev) => {
  if (!limitBodyHeight.value || prev === undefined || next <= prev) return;
  nextTick(() => followToEnd());
});

const pinScroll = inject(PinScrollKey, () => {});
const headEl = ref<HTMLElement | null>(null);

watch(
  [runStatus, isSole],
  ([status, sole], old) => {
    const prevStatus = old?.[0];
    const prevSole = old?.[1];
    if (status === 'running') {
      if (!sole && prevStatus !== undefined && (prevStatus !== 'running' || prevSole === true)) open.value = true;
      return;
    }
    if (prevStatus === 'running') {
      foldOnCompletion();
      soleInnerOpen.value = false;
    }
  },
  { immediate: true },
);

watch(activityRunFolding, () => {
  open.value = runStatus.value === 'running' && !isSole.value;
});

function toggle(): void {
  if (props.forceOpen) return;
  open.value = !open.value;
  if (isSole.value) soleInnerOpen.value = open.value;
  if (props.streaming) return;
  const el = headEl.value;
  if (el) nextTick(() => pinScroll(el));
}

const browserSummary = computed(() => ({ contextOf, recovered: folded.value.recovered }));

const { t } = useI18n();
const live = computed(() => summarizeLive(t, props.items, currentItem.value, browserSummary.value));
const settled = computed(() => summarizeActivity(t, props.items, { browser: browserSummary.value }));

const pureThinking = computed(() => props.items.length > 0 && props.items.every((item) => item.kind === 'thinking'));

const displayClauses = computed<SummaryClause[]>(() => {
  if (pureThinking.value) {
    return [{ fragments: [{ text: t(runStatus.value === 'running' ? 'thinking.streaming' : 'thinking.panelTitle'), tone: 'normal' }] }];
  }
  if (runStatus.value !== 'running') return settled.value.clauses;
  const clauses: SummaryClause[] = [];
  if (live.value.current) clauses.push(live.value.current);
  clauses.push(...live.value.done);
  return clauses;
});

const plainTitle = computed(() => {
  if (pureThinking.value) return t(runStatus.value === 'running' ? 'thinking.streaming' : 'thinking.panelTitle');
  const summary = runStatus.value === 'running' ? live.value.plain : settled.value.plain;
  const detail = runStatus.value === 'running' ? live.value.detail : settled.value.detail;
  return [summary, detail].filter(Boolean).join(' · ');
});

const summaryTextEl = ref<HTMLElement | null>(null);
const { isTruncated, refreshTruncation } = useTextTruncation(summaryTextEl);
const summaryDetail = computed(() => (runStatus.value === 'running' ? live.value.detail : settled.value.detail));
const tooltipText = computed(() =>
  (summaryDetail.value?.trim() || isTruncated.value) ? plainTitle.value : null,
);

const showHead = computed(() => props.forceOpen || activityRunFolding.value);
const showLive = computed(() => runStatus.value === 'running' && !props.forceOpen);

function fragClass(tone: SummaryTone): string | undefined {
  if (tone === 'faint') return 'ar-faint';
  return undefined;
}

function itemKey(item: ActivityRunItem): string {
  if (item.kind === 'browser-retry') return `retry-${toolStackKey(item)}`;
  return item.kind === 'tool' ? toolStackKey(item) : `thinking-${item.sourceIndex}`;
}

function isThinkingStreaming(item: ActivityRunItem): boolean {
  return (
    props.streaming &&
    item.kind === 'thinking' &&
    item.durationMs === undefined &&
    item.sourceIndex === lastItem.value?.sourceIndex
  );
}
</script>

<template>
  <div class="activity-run" :class="{ open: effectiveOpen }">
    <div v-if="showHead || showLive" class="ar-top">
      <Tooltip v-if="showHead" :text="tooltipText">
        <component
          :is="forceOpen ? 'div' : 'button'"
          ref="headEl"
          class="ar-head disclosure-head"
          :class="{ 'is-static': forceOpen }"
          @pointerenter="refreshTruncation"
          @focusin="refreshTruncation"
          v-bind="forceOpen ? {} : { type: 'button', 'aria-expanded': effectiveOpen }"
          @click="toggle"
        >
          <span class="ar-sr-only" role="status">{{ runStatus }}</span>
          <span ref="summaryTextEl" class="ar-sum">
            <template v-for="(clause, ci) in displayClauses" :key="ci">
              <span v-if="ci > 0" class="ar-sep"> · </span><span
                v-for="(frag, fi) in clause.fragments"
                :key="fi"
                :class="fragClass(frag.tone)"
                >{{ frag.text }}</span
              >
            </template>
          </span>
          <Icon v-if="!forceOpen" class="ar-car" name="chevron-right" size="sm" aria-hidden="true" />
        </component>
      </Tooltip>
      <BrowserLiveEntry v-if="showLive" :items="items" />
    </div>
    <div v-if="!historyState || bodyMounted" class="ar-body" :class="{ open: bodyOpen }" :style="[bodyStyle, foldStyle]" :inert="!effectiveOpen">
      <div
        ref="bodyInnerEl"
        class="ar-body-inner"
        :class="{ 'scroll-fade-region': limitBodyHeightMode, 'is-capped': limitBodyHeightMode, 'no-head': !showHead && !showLive }"
        :data-fade="fade || undefined"
        :tabindex="scrollable ? 0 : undefined"
        :role="scrollable ? 'region' : undefined"
        :aria-label="scrollable ? plainTitle : undefined"
      >
        <BrowserReceiptStrip :items="items" @open-media="emit('openMedia', $event)" />
        <BlockList :items="folded.items" :item-key="itemKey" :enabled="!!historyState" :scope="openKey" :gap="(_, index) => index ? 4 : 0"><template #default="{ item }">
          <ThinkingBlock
            v-if="item.kind === 'thinking'"
            nested
            :text="item.thinking"
            :mobile="mobile"
            :streaming="isThinkingStreaming(item)"
            :started-at="item.startedAt"
            :duration-ms="item.durationMs"
            :instant-reveal="forceOpen"
          />
          <BrowserRetryRun
            v-else-if="item.kind === 'browser-retry'"
            :item="item"
            :mobile="mobile"
            @open-media="emit('openMedia', $event)"
            @detach="emit('detach', $event)"
          />
          <template v-else>
            <ToolCall
              :tool="item.tool"
              :mobile="mobile"
              :resolve-file-path="props.resolveFilePath"
              :resolve-image="props.resolveImage"
              @open-media="emit('openMedia', $event)"
              @detach="emit('detach', $event)"
            />
            <ContextCueRow v-if="showDebugContext && item.tool.note" :cue="toolNoteCue(item.tool)!" />
          </template>
          <template v-if="debugModeEnabled && item.kind !== 'browser-retry'"><RequestDebugRow v-for="(debug, di) in item.debug ?? []" :key="di" :debug="debug" /></template>
        </template></BlockList>
      </div>
    </div>
  </div>
</template>

<style scoped src="../lib/disclosure-head.css"></style>
<style scoped>
.activity-run {
  display: flex;
  flex-direction: column;
  animation: kimi-card-in var(--duration-base) var(--ease-out) backwards;
}

.ar-top {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
  min-width: 0;
}
.ar-head {
  flex: 1;
  color: var(--color-text-faint);
  font-family: var(--font-ui);
  transition: color var(--duration-base) var(--ease-out);
}
.ar-head:hover {
  color: var(--color-text-muted);
}
.ar-head.is-static,
.ar-head.is-static:hover {
  cursor: default;
  color: var(--color-text-faint);
}
.ar-head:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 2px var(--color-accent-soft);
}

.ar-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}

.ar-sum {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: var(--weight-regular);
}
.ar-faint {
  color: var(--color-text-faint);
}
.ar-sep {
  color: var(--color-text-faint);
}
.ar-body {
  max-height: 0;
  overflow: hidden;
  margin-right: calc(-1 * var(--space-1-5));
  transition: max-height var(--duration-base) var(--ease-out);
}
.ar-body-inner {
  opacity: 0;
  transition: opacity var(--duration-base) var(--ease-out);
}
.ar-body.open .ar-body-inner {
  opacity: 1;
}
@media (prefers-reduced-motion: reduce) {
  .ar-body,
  .ar-body-inner {
    transition: none;
  }
}
.ar-body-inner {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding-top: 6px;
  padding-right: var(--space-1-5);
}
.ar-body-inner.is-capped {
  max-height: calc(min(18rem, 50dvh) + var(--ar-extra, 0px));
  overflow-y: auto;
  overflow-x: hidden;
}
.ar-body-inner.no-head {
  padding-top: 0;
}
.ar-body-inner > :deep(.tool-line.open + *),
.ar-body-inner > :deep(.block-list > .history-row:has(> .tool-line.open) + .history-row > *:not(.history-navigation)) {
  margin-top: 4px;
}
</style>
