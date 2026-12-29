<script setup lang="ts">
import { useHistoryState } from './historyState';
import { computed, inject, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon } from '../../ui';
import { track } from '../../client/contracts';
import { PinScrollKey } from '../../core/contracts';
import { useToolRowHoverIntent } from './tool-calls/useToolRowHoverIntent';
import { useFoldScrollReady, useScrollFade } from './useScrollFade';
import { SoleItemOpenKey } from './tool-calls/toolStatusContext';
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
const { t } = useI18n();

const soleOpen = inject(SoleItemOpenKey, undefined);
watch(
  () => soleOpen?.value,
  (value) => {
    if (value !== undefined) open.value = value;
  },
  { immediate: true },
);

watch(
  () => props.streaming,
  (now, prev) => {
    if (prev && !now && soleOpen?.value !== true) open.value = false;
  },
);

const pinScroll = inject(PinScrollKey, () => {});
const headEl = ref<HTMLElement | null>(null);
const bodyEl = ref<HTMLElement | null>(null);
const bodyInnerEl = ref<HTMLElement | null>(null);

const { hoverIntent, hoverSkip, onPointerEnter, onPointerLeave } = useToolRowHoverIntent(
  headEl,
  () => props.nested && !props.streaming && !open.value,
);

const scrollReady = useFoldScrollReady(open, bodyEl);
const { fade, scrollable, followToEnd, measure } = useScrollFade(bodyInnerEl, scrollReady);
watch(() => props.text, () => {
  if (open.value) nextTick(() => (props.streaming ? followToEnd() : measure()));
});

const instant = ref(false);

function onHeadClick(): void {
  if (!open.value) {
    const tall =
      (bodyInnerEl.value?.scrollHeight ?? 0) >
      (typeof window !== 'undefined' ? window.innerHeight : 0);
    instant.value = props.instantReveal || (props.streaming && tall);
  }
  open.value = !open.value;
  track('ui_element_toggled', { element: 'thinking_block', expanded: open.value, sample_rate: 1 });
  if (props.streaming) return;
  const el = headEl.value;
  if (el) nextTick(() => pinScroll(el));
}
</script>

<template>
  <div
    class="think"
    :class="{ mob: mobile, open, streaming, 'no-icon': !nested && !streaming }"
    :data-hover-intent="hoverIntent ? '' : undefined"
    :data-hover-skip="hoverSkip ? '' : undefined"
  >
    <button
      ref="headEl"
      class="think-head"
      type="button"
      :aria-expanded="open"
      @click="onHeadClick"
      @pointerenter="onPointerEnter"
      @pointerleave="onPointerLeave"
    >
      <span v-if="nested" class="think-slot">
        <span class="think-ic" aria-hidden="true"><Icon name="thinking" size="sm" /></span>
        <Icon class="think-car think-car--lead" name="chevron-right" size="sm" aria-hidden="true" />
      </span>
      <span v-else-if="streaming" class="think-ic" aria-hidden="true"><Icon name="thinking" size="sm" /></span>
      <span class="think-title">{{ streaming ? t('thinking.streaming') : nested ? t('thinking.contentTitle') : t('thinking.panelTitle') }}</span>
      <Icon v-if="!nested" class="think-car" name="chevron-right" size="sm" />
    </button>
    <div ref="bodyEl" class="think-body" :class="{ open, instant }" :inert="!open">
      <div
        ref="bodyInnerEl"
        class="think-body-inner"
        :class="{ 'scroll-fade-region': scrollReady, 'can-scroll': scrollReady }"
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
  --think-font-size: calc(var(--markdown-body-font-size) - 1px);
  --think-line-height: round(calc(var(--think-font-size) * 1.6), 1px);
  margin: 0;
  transition: margin-top var(--duration-base) var(--ease-out);
}

.think-head {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  width: 100%;
  min-height: var(--tool-row-line-height);
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-text-faint);
  font-family: var(--font-ui);
  font-size: var(--tool-row-font-size);
  line-height: var(--tool-row-line-height);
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
  color: var(--color-text-faint);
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
  color: inherit;
}
.think-slot .think-ic {
  transition: opacity 140ms cubic-bezier(0.4, 0, 1, 1), scale 140ms cubic-bezier(0.4, 0, 1, 1), filter 140ms cubic-bezier(0.4, 0, 1, 1);
}
.think-car--lead {
  position: absolute;
  inset: 0;
  margin: auto;
  opacity: 0;
  scale: 0.65;
  filter: blur(2px);
  transition: opacity 140ms cubic-bezier(0.4, 0, 1, 1), scale 140ms cubic-bezier(0.4, 0, 1, 1), filter 140ms cubic-bezier(0.4, 0, 1, 1), transform var(--duration-base) var(--ease-out);
}
.think.open .think-car--lead,
.think[data-hover-intent] .think-car--lead {
  opacity: 1;
  scale: 1;
  filter: blur(0);
  transition: opacity 180ms cubic-bezier(0.25, 0.1, 0, 1), scale 180ms cubic-bezier(0.25, 0.1, 0, 1), filter 180ms cubic-bezier(0.25, 0.1, 0, 1), transform var(--duration-base) var(--ease-out);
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
@media (prefers-reduced-motion: reduce) {
  .think-slot .think-ic,
  .think-car--lead {
    scale: 1;
    filter: none;
    transition-property: opacity, transform;
  }
}

.think-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: var(--weight-regular);
}

.think.streaming .think-title {
  animation: ui-breathe 1.6s var(--ease-in-out) infinite;
}
@media (prefers-reduced-motion: reduce) {
  .think {
    transition: none;
  }
  .think.streaming .think-title {
    animation: none;
  }
}

.think-car {
  color: var(--color-text-faint);
  flex: none;
  width: 12px;
  height: 12px;
  transition: transform var(--duration-base) var(--ease-out);
}
.think.open .think-car {
  transform: rotate(90deg);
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
.think-body.open > .think-body-inner {
  max-height: min(18rem, 50dvh);
  overflow-x: hidden;
}
.think-body.open > .think-body-inner.can-scroll {
  overflow-y: auto;
}
.think-body-inner {
  position: relative;
  min-height: 0;
  overflow: hidden;
  padding-left: calc(var(--think-gutter) + var(--think-gap));
}

.think-text {
  position: relative;
  font: var(--weight-regular) var(--think-font-size) / var(--think-line-height) var(--font-ui);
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
  left: calc((var(--think-gutter) - var(--p-hairline)) / 2 - var(--think-gutter) - var(--think-gap));
  width: var(--p-hairline);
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
