<script setup lang="ts">
import { useHistoryState } from './historyState';
import { computed, inject, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon } from '@moonshot-ai/app-ui';
import { track } from '@moonshot-ai/app-client/contracts';
import { PinScrollKey } from '@moonshot-ai/app-core/contracts';
import { summarizeThinking } from '@moonshot-ai/app-core/lib';
import { SoleItemOpenKey } from './tool-calls/toolStatusContext';
import { useToolRowHoverIntent } from './tool-calls/useToolRowHoverIntent';
import { useScrollFade } from './useScrollFade';
import './scrollFade.css';

const props = withDefaults(
  defineProps<{
    text: string;
    mobile?: boolean;
    streaming?: boolean;
    startedAt?: string;
    durationMs?: number;
    instantReveal?: boolean;
    nested?: boolean;
  }>(),
  { mobile: false, streaming: false, startedAt: undefined, durationMs: undefined, instantReveal: false, nested: false },
);

const open = useHistoryState('thinking:open', false);
const soleItemOpen = inject(SoleItemOpenKey, undefined);
watch(
  () => soleItemOpen?.value,
  (next) => {
    if (next !== undefined) open.value = next;
  },
  { immediate: true },
);
const { t } = useI18n();
const showIcon = computed(() => props.nested || props.streaming);
const title = computed(() => {
  if (props.streaming) return t('thinking.streaming');
  return summarizeThinking(props.text) || t('thinking.panelTitle');
});

watch(
  () => props.streaming,
  (now, prev) => {
    if (prev && !now) open.value = false;
  },
);

const pinScroll = inject(PinScrollKey, () => {});
const headEl = ref<HTMLElement | null>(null);
const {
  hoverIntent,
  hoverSkip,
  onPointerEnter: onHeadPointerEnter,
  onPointerLeave: onHeadPointerLeave,
} = useToolRowHoverIntent(headEl, () => props.nested && !props.streaming && !open.value);
const bodyInnerEl = ref<HTMLElement | null>(null);
const { fade, scrollable, followToEnd, resetToStart, measure } = useScrollFade(bodyInnerEl, open);

watch(
  () => props.text,
  () => {
    if (!open.value) return;
    nextTick(() => {
      if (props.streaming) followToEnd();
      else measure();
    });
  },
);

const instant = ref(false);

function onHeadClick(): void {
  if (!open.value) {
    const tall =
      (bodyInnerEl.value?.scrollHeight ?? 0) >
      (typeof window !== 'undefined' ? window.innerHeight : 0);
    instant.value = props.instantReveal || (props.streaming && tall);
  }
  open.value = !open.value;
  if (open.value) {
    nextTick(() => {
      if (props.streaming) followToEnd(true);
      else resetToStart();
    });
  }
  track('ui_element_toggled', { element: 'thinking_block', expanded: open.value, sample_rate: 1 });
  if (props.streaming) return;
  const el = headEl.value;
  if (el) nextTick(() => pinScroll(el));
}
</script>

<template>
  <div
    class="think"
    :class="{ mob: mobile, open, streaming, 'no-icon': !showIcon }"
    :data-hover-intent="hoverIntent ? '' : undefined"
    :data-hover-skip="hoverSkip ? '' : undefined"
  >
    <button
      ref="headEl"
      class="think-head"
      :class="{ 'tool-shimmer-text': streaming }"
      type="button"
      :aria-expanded="open"
      @click="onHeadClick"
      @pointerenter="onHeadPointerEnter"
      @pointerleave="onHeadPointerLeave"
    >
      <span v-if="nested" class="think-slot" aria-hidden="true">
        <span class="think-ic"><Icon name="thinking" size="sm" /></span>
        <Icon class="think-car think-car--lead" name="chevron-right" size="sm" />
      </span>
      <span v-else-if="showIcon" class="think-ic" aria-hidden="true"><Icon name="thinking" size="sm" /></span>
      <span class="think-title">{{ title }}</span>
      <Icon v-if="!nested" class="think-car" name="chevron-right" size="sm" />
    </button>
    <div class="think-body" :class="{ open, instant }" :inert="!open">
      <div
        ref="bodyInnerEl"
        class="think-body-inner"
        :class="{ 'scroll-fade-region': open }"
        :data-fade="fade || undefined"
        :tabindex="scrollable ? 0 : undefined"
        :role="scrollable ? 'region' : undefined"
        :aria-label="scrollable ? t('thinking.panelTitle') : undefined"
      >
        <pre class="think-text">{{ text }}</pre>
      </div>
    </div>
  </div>
</template>

<style scoped>
.think {
  --think-gutter: 20px;
  --think-gap: var(--space-2);
  margin: 0;
  transition: margin-top var(--duration-base) var(--ease-out);
}

.think-head {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  width: 100%;
  height: var(--tool-row-line-height);
  min-height: var(--tool-row-line-height);
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-text-faint);
  font-family: var(--font-ui);
  font-size: var(--tool-row-font-size);
  line-height: var(--think-gutter);
  text-align: left;
  cursor: pointer;
  user-select: none;
  transition: color var(--duration-base) var(--ease-out);
}
.think-head:hover {
  color: var(--color-text-muted);
}
.think-head:focus-visible {
  outline: none;
  border-radius: var(--radius-sm);
  box-shadow: var(--p-focus-ring);
}

.think-ic {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: var(--think-gutter);
  height: var(--think-gutter);
  margin-right: calc(var(--think-gap) - var(--space-1));
  color: inherit;
}
.think-ic :deep(.kw-icon) {
  width: var(--tool-row-icon-size);
  height: var(--tool-row-icon-size);
}
.think-slot {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: var(--think-gutter);
  height: var(--think-gutter);
  margin-right: calc(var(--think-gap) - var(--space-1));
  color: inherit;
}
.think-slot .think-ic {
  margin-right: 0;
  transition: opacity 140ms cubic-bezier(0.4, 0, 1, 1),
    scale 140ms cubic-bezier(0.4, 0, 1, 1),
    filter 140ms cubic-bezier(0.4, 0, 1, 1);
}
.think-car--lead {
  position: absolute;
  inset: 0;
  margin: auto;
  opacity: 0;
  scale: 0.65;
  filter: blur(2px);
  transition: opacity 140ms cubic-bezier(0.4, 0, 1, 1),
    scale 140ms cubic-bezier(0.4, 0, 1, 1),
    filter 140ms cubic-bezier(0.4, 0, 1, 1),
    transform var(--duration-base) var(--ease-out);
}
.think.open .think-car--lead,
.think[data-hover-intent] .think-car--lead {
  opacity: 1;
  scale: 1;
  filter: blur(0);
  transition: opacity 180ms cubic-bezier(0.25, 0.1, 0, 1),
    scale 180ms cubic-bezier(0.25, 0.1, 0, 1),
    filter 180ms cubic-bezier(0.25, 0.1, 0, 1),
    transform var(--duration-base) var(--ease-out);
}
.think[data-hover-skip] .think-car--lead {
  transition-duration: 140ms;
}
.think.open .think-slot .think-ic,
.think[data-hover-intent] .think-slot .think-ic {
  opacity: 0;
  scale: 0.65;
  filter: blur(2px);
}
.think-head:focus-visible .think-car--lead {
  opacity: 1;
  scale: 1;
  filter: none;
  transition: none;
}
.think-head:focus-visible .think-slot .think-ic {
  opacity: 0;
  transition: none;
}

.think-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: var(--weight-regular);
}

.think.streaming .think-head .think-title {
  color: transparent;
}
.think.streaming .think-head .think-car,
.think.streaming .think-head .think-ic {
  color: var(--color-text-faint);
}
@media (prefers-reduced-motion: reduce) {
  .think {
    transition: none;
  }
  .think.streaming .think-head .think-title {
    color: inherit;
  }
}

.think-car {
  color: inherit;
  flex: none;
  width: 12px;
  height: 12px;
  transition: transform var(--duration-base) var(--ease-out);
}
.think.open .think-car {
  transform: rotate(90deg);
}
.think:not(.open) .think-car:not(.think-car--lead) {
  display: none;
}
@media (prefers-reduced-motion: reduce) {
  .think-slot .think-ic,
  .think-car--lead {
    scale: 1;
    filter: none;
    transition-property: opacity, transform;
  }
}

.think-body {
  display: grid;
  grid-template-rows: minmax(0, 0fr);
  overflow: hidden;
  transition: grid-template-rows var(--duration-base) var(--ease-out);
}
.think-body.instant {
  transition: none;
}
.think-body.open {
  grid-template-rows: minmax(0, 1fr);
}
.think-body-inner {
  position: relative;
  min-height: 0;
  overflow: hidden;
  padding-left: calc(var(--think-gutter) + var(--think-gap));
}
.think-body.open > .think-body-inner {
  max-height: min(18rem, 50dvh);
  overflow-y: auto;
  overflow-x: hidden;
}
.think-text {
  position: relative;
  font: var(--weight-regular) var(--tool-panel-font-size)/var(--tool-panel-line-height) var(--font-ui);
  font-weight: var(--weight-regular);
  color: var(--color-text-muted);
  white-space: pre-wrap;
  word-break: break-word;
  margin: 0;
  padding: 6px 0 0;
}
.think-text::before {
  content: '';
  position: absolute;
  top: 6px;
  bottom: 4px;
  left: calc(9.75px - var(--think-gutter) - var(--think-gap));
  width: 0.5px;
  background: var(--color-line);
  pointer-events: none;
}
.think.no-icon .think-text::before {
  display: none;
}

.mob .think-text {
  color: var(--color-text-muted);
}
</style>
