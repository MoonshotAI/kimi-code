<script setup lang="ts">
import { computed, inject, nextTick, provide, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, Tooltip } from '@moonshot-ai/app-ui';
import { HistoryStateKey, PinScrollKey } from '@moonshot-ai/app-core/contracts';
import BlockList from './BlockList.vue';
import { useHistoryState } from './historyState';
import { useActivityRunFolding, useDebugContextOverlay } from '@moonshot-ai/app-client/composables';
import ThinkingBlock from './ThinkingBlock.vue';
import ToolCall from './ToolCall.vue';
import ContextCueRow from './ContextCueRow.vue';
import RequestDebugRow from './RequestDebugRow.vue';
import { useAnimatedFoldBody } from './useAnimatedFoldBody';
import BrowserReceiptStrip from './tool-calls/browser/BrowserReceiptStrip.vue';
import BrowserLiveEntry from './tool-calls/browser/BrowserLiveEntry.vue';
import BrowserRetryRun from './tool-calls/browser/BrowserRetryRun.vue';
import { BrowserToolContextKey } from './tool-calls/browserToolContext';
import { SoleItemOpenKey } from './tool-calls/toolStatusContext';
import { provideToolRowHoverIntentGroup } from './tool-calls/useToolRowHoverIntent';
import { browserToolFailed } from './tool-calls/browserToolPresentation';
import { foldBrowserRetries, type ActivityRunItem } from './tool-calls/browserRetries';
import { toolNoteCue, toolStackKey, type ActivityItem } from '../chatTurnRendering';
import type { OpenMediaRequest } from '@moonshot-ai/app-core/client/types';
import { summarizeActivity, summarizeLive, type SummaryClause, type SummaryTone } from '../lib/activitySummary';
import type { ToolCall as ToolCallData } from '@moonshot-ai/app-core/client/types';
import { useScrollFade } from './useScrollFade';
import './scrollFade.css';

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

const historyState = inject(HistoryStateKey, undefined);
const openKey = `activity:${props.items[0] ? itemKey(props.items[0]) : ''}`;
const isSingleItem = computed(() => props.items.length === 1);
const soleItemOpen = ref(false);
provide(
  SoleItemOpenKey,
  computed<boolean | undefined>({
    get: () => (isSingleItem.value ? soleItemOpen.value : undefined),
    set: (value) => {
      if (isSingleItem.value && value !== undefined) soleItemOpen.value = value;
    },
  }),
);
const open = ref((historyState?.get(openKey) as boolean | undefined) ?? (runStatus.value === 'running' && !isSingleItem.value));
watch(open, value => historyState?.set(openKey, value), { flush: 'sync' });
const { activityRunFolding } = useActivityRunFolding();
const { debugModeEnabled, showDebugContext } = useDebugContextOverlay();
const effectiveOpen = computed(() => props.forceOpen || !activityRunFolding.value || open.value);
const { bodyMounted, bodyOpen } = useAnimatedFoldBody(effectiveOpen);
const bodyInnerEl = ref<HTMLElement | null>(null);

function syncChildAllowance(el: HTMLElement): void {
  let extra = 0;
  el.querySelectorAll('.tool-line.open > .tl-body, .think.open > .think-body').forEach((panel) => {
    const h = panel.getBoundingClientRect().height;
    if (h > 0) extra += Math.min(h, 260) + 6;
  });
  const next = `${Math.min(Math.round(extra), 320)}px`;
  if (el.style.getPropertyValue('--ar-extra') !== next) el.style.setProperty('--ar-extra', next);
}

const { fade, scrollable, followToEnd, resetToStart, measure } = useScrollFade(bodyInnerEl, bodyOpen, syncChildAllowance);

watch(
  effectiveOpen,
  (now) => {
    if (!now) return;
    nextTick(() => {
      if (runStatus.value === 'running') followToEnd(true);
      else resetToStart();
    });
  },
  { flush: 'post' },
);

watch(
  () => folded.value.items.length,
  (len, prev) => {
    if (!bodyOpen.value || prev === undefined || len <= prev) return;
    nextTick(() => followToEnd());
  },
);

const pinScroll = inject(PinScrollKey, () => {});
const headEl = ref<HTMLElement | null>(null);

watch(
  [runStatus, isSingleItem],
  ([status, single], prev) => {
    const prevStatus = prev?.[0];
    const prevSingle = prev?.[1];
    if (status === 'running') {
      if (!single && prevStatus !== undefined && (prevStatus !== 'running' || prevSingle === true)) {
        open.value = true;
      }
      return;
    }
    if (prevStatus === 'running') {
      open.value = false;
      soleItemOpen.value = false;
    }
  },
  { immediate: true },
);

watch(activityRunFolding, () => {
  open.value = runStatus.value === 'running' && !isSingleItem.value;
});

function toggle(): void {
  if (props.forceOpen) return;
  open.value = !open.value;
  if (isSingleItem.value) soleItemOpen.value = open.value;
  if (props.streaming) return;
  const el = headEl.value;
  if (el) nextTick(() => pinScroll(el));
}

const browserSummary = computed(() => ({ contextOf, recovered: folded.value.recovered }));

const { t } = useI18n();
const live = computed(() => summarizeLive(t, props.items, currentItem.value, browserSummary.value));
const settled = computed(() => summarizeActivity(t, props.items, { browser: browserSummary.value }));

const displayClauses = computed<SummaryClause[]>(() => {
  if (runStatus.value !== 'running') return settled.value.clauses;
  const clauses: SummaryClause[] = [];
  if (live.value.current) clauses.push(live.value.current);
  clauses.push(...live.value.done);
  return clauses;
});

const plainTitle = computed(() => {
  const summary = runStatus.value === 'running' ? live.value.plain : settled.value.plain;
  const detail = runStatus.value === 'running' ? live.value.detail : settled.value.detail;
  return [summary, detail].filter(Boolean).join(' · ');
});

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
      <Tooltip v-if="showHead" :text="plainTitle">
        <component
          :is="forceOpen ? 'div' : 'button'"
          ref="headEl"
          class="ar-head disclosure-head stream-fold-head"
          :class="{ 'is-static': forceOpen }"
          v-bind="forceOpen ? {} : { type: 'button', 'aria-expanded': effectiveOpen }"
          @click="toggle"
        >
          <span class="ar-sr-only" role="status">{{ runStatus }}</span>
          <span class="ar-sum">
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
    <div v-if="!historyState || bodyMounted" class="ar-body" :class="{ open: bodyOpen }" :inert="!effectiveOpen">
      <div
        ref="bodyInnerEl"
        class="ar-body-inner"
        :class="{ 'scroll-fade-region': bodyOpen }"
        :data-fade="fade || undefined"
        :tabindex="scrollable ? 0 : undefined"
        :role="scrollable ? 'region' : undefined"
        :aria-label="scrollable ? plainTitle : undefined"
      >
        <BrowserReceiptStrip :items="items" @open-media="emit('openMedia', $event)" />
        <BlockList :items="folded.items" :item-key="itemKey" :enabled="!!historyState" :scope="openKey" :gap="(_, index) => index ? 'var(--tool-row-item-gap)' : '0px'"><template #default="{ item }">
          <ThinkingBlock
            v-if="item.kind === 'thinking'"
            :text="item.thinking"
            :mobile="mobile"
            :streaming="isThinkingStreaming(item)"
            :started-at="item.startedAt"
            :duration-ms="item.durationMs"
            :instant-reveal="forceOpen"
            nested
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
  animation: kimi-card-in var(--duration-base) var(--ease-out);
}

.ar-top {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
  min-width: 0;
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
.ar-car {
  color: inherit;
  flex: none;
  width: 12px;
  height: 12px;
  transition: transform var(--duration-base) var(--ease-out);
}
.activity-run.open .ar-car {
  transform: rotate(90deg);
}
.activity-run:not(.open) .ar-car {
  display: none;
}

.ar-body {
  display: grid;
  grid-template-rows: minmax(0, 0fr);
  overflow: hidden;
  margin-right: calc(-1 * var(--space-1-5));
  transition: grid-template-rows var(--duration-base) var(--ease-out);
}
.ar-body.open {
  grid-template-rows: minmax(0, 1fr);
}
.ar-body > .ar-body-inner {
  opacity: 0;
  transition: opacity var(--duration-base) var(--ease-out);
}
.ar-body.open > .ar-body-inner {
  opacity: 1;
  max-height: calc(min(18rem, 50dvh) + var(--ar-extra, 0px));
  overflow-y: auto;
  overflow-x: hidden;
  transition: opacity var(--duration-base) var(--ease-out), max-height var(--duration-base) var(--ease-out);
}
@media (prefers-reduced-motion: reduce) {
  .ar-body,
  .ar-body > .ar-body-inner {
    transition: none;
  }
}
.ar-body-inner {
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  gap: var(--tool-row-item-gap);
  padding-top: var(--tool-row-item-gap);
  padding-right: var(--space-1-5);
}
.ar-body-inner > :deep(.tool-line.open + *),
.ar-body-inner > :deep(.block-list > .history-row:has(> .tool-line.open) + .history-row > *:not(.history-navigation)) {
  margin-top: var(--tool-row-item-gap);
}
</style>
