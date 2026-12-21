<script lang="ts">
import { ref as vueRef } from 'vue';

// Shared across tool rows so off-screen or backgrounded shimmer loops stop painting.
const windowInactive = vueRef(false);
let rowObserver: IntersectionObserver | null = null;
const visibilityCallbacks = new Map<Element, (visible: boolean) => void>();
let lifecycleRefs = 0;

function observeRowVisibility(el: Element, cb: (visible: boolean) => void): () => void {
  if (typeof IntersectionObserver === 'undefined') return () => {};
  if (!rowObserver) {
    rowObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) visibilityCallbacks.get(entry.target)?.(entry.isIntersecting);
    });
  }
  const obs = rowObserver;
  visibilityCallbacks.set(el, cb);
  obs.observe(el);
  return () => {
    visibilityCallbacks.delete(el);
    obs.unobserve(el);
  };
}

function syncWindowInactive(): void {
  windowInactive.value = document.hidden || !document.hasFocus();
}
function onWindowBlur(): void {
  windowInactive.value = true;
}
function onWindowFocus(): void {
  windowInactive.value = document.hidden;
}
</script>

<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, StatusDot, Tooltip } from '@moonshot-ai/app-ui';
import { track } from '@moonshot-ai/app-client/contracts';
import { PinScrollKey } from '@moonshot-ai/app-core/contracts';
import './toolPanel.css';
import { RecoveredToolKey, SoleItemOpenKey } from './toolStatusContext';

const props = withDefaults(
  defineProps<{
    status: 'running' | 'ok' | 'error' | 'suspended' | 'cancelled';
    open?: boolean;
    expandable?: boolean;
    soft?: boolean;
  }>(),
  { open: false, expandable: false, soft: false },
);

const emit = defineEmits<{ toggle: [] }>();
const openModel = defineModel<boolean>('open');

const { t } = useI18n();
const effectiveOpen = computed(() => openModel.value ?? props.open);
const soleItemOpen = inject(SoleItemOpenKey, undefined);

watch(
  [() => soleItemOpen?.value, () => props.expandable],
  ([next, expandable]) => {
    if (next === undefined || !expandable || next === effectiveOpen.value) return;
    if (openModel.value !== undefined) openModel.value = next;
    else emit('toggle');
  },
  { immediate: true },
);

const pinScroll = inject(PinScrollKey, () => {});
const headEl = ref<HTMLElement | null>(null);
const rootEl = ref<HTMLElement | null>(null);
const offscreen = ref(false);
let stopObserving: (() => void) | undefined;

watch(
  [rootEl, () => props.status === 'running'],
  ([el, running]) => {
    stopObserving?.();
    stopObserving = undefined;
    if (!el || !running) {
      offscreen.value = false;
      return;
    }
    stopObserving = observeRowVisibility(el, (visible) => {
      offscreen.value = !visible;
    });
  },
  { flush: 'post' },
);

onMounted(() => {
  if (lifecycleRefs++ === 0 && typeof window !== 'undefined') {
    windowInactive.value = document.hidden;
    document.addEventListener('visibilitychange', syncWindowInactive);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('focus', onWindowFocus);
  }
});

onBeforeUnmount(() => {
  stopObserving?.();
  if (--lifecycleRefs === 0 && typeof window !== 'undefined') {
    document.removeEventListener('visibilitychange', syncWindowInactive);
    window.removeEventListener('blur', onWindowBlur);
    window.removeEventListener('focus', onWindowFocus);
  }
});

const recoveredTool = inject(RecoveredToolKey, undefined);
const effectiveSoft = computed(() => props.soft || (props.status === 'error' && recoveredTool?.() === true));

function toggle(): void {
  if (!props.expandable) return;
  const next = !effectiveOpen.value;
  if (openModel.value !== undefined) openModel.value = next;
  track('ui_element_toggled', { element: 'tool_call', expanded: next, sample_rate: 1 });
  emit('toggle');
  const el = headEl.value;
  if (el) nextTick(() => pinScroll(el));
}

const chevronLabel = computed(() =>
  effectiveOpen.value ? t('tools.disclosure.collapse') : t('tools.disclosure.expand'),
);
</script>

<template>
  <div
    ref="rootEl"
    class="tool-line"
    :data-motion-paused="status === 'running' && (offscreen || windowInactive) ? '' : undefined"
    :class="{
      open: effectiveOpen,
      expandable,
      soft: effectiveSoft,
      err: status === 'error' && !effectiveSoft,
      'is-running': status === 'running',
      'is-cancelled': status === 'cancelled',
    }"
  >
    <div ref="headEl" class="tl-head" :class="{ clickable: expandable }" @click="toggle">
      <span class="tl-ic" aria-hidden="true"><slot name="leading" /></span>
      <span class="tl-main">
        <span class="tl-lead">
          <slot />
          <slot name="status">
            <span
              v-if="status === 'error' && !effectiveSoft"
              class="tl-status error tl-status-err"
              role="status"
              :aria-label="status"
            >· {{ t('tools.agent.status.error') }}</span>
            <span
              v-else-if="status === 'cancelled'"
              class="tl-status cancelled tl-status-dim"
              role="status"
              :aria-label="status"
            >· {{ t('tools.agent.status.cancelled') }}</span>
          </slot>
          <Tooltip v-if="expandable" :text="chevronLabel">
            <button
              class="tl-car"
              type="button"
              :aria-expanded="effectiveOpen"
              :aria-label="chevronLabel"
              @click.stop="toggle"
            >
              <Icon class="tl-car-ic" name="chevron-right" size="sm" aria-hidden="true" />
            </button>
          </Tooltip>
        </span>
        <span class="tl-tail">
          <slot name="trailing" />
          <span v-if="status === 'suspended'" class="tl-status suspended" role="status" :aria-label="status">
            <StatusDot status="suspended" />
          </span>
        </span>
      </span>
    </div>
    <div v-if="expandable" class="tl-body" :class="{ open: effectiveOpen }" :inert="!effectiveOpen">
      <div class="tl-body-inner">
        <div class="tl-body-content">
          <slot name="body" />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tool-line {
  --tl-gutter: 20px;
  --tl-gap: var(--space-2);
  --tl-indent: calc(var(--tl-gutter) + var(--tl-gap));
}

.tl-head {
  display: flex;
  align-items: center;
  gap: var(--tl-gap);
  width: 100%;
  height: var(--tool-row-line-height);
  min-height: var(--tool-row-line-height);
  overflow: hidden;
  color: var(--color-text-faint);
  font-family: var(--font-ui);
  font-size: var(--tool-row-font-size);
  line-height: var(--tl-gutter);
  text-align: left;
  transition: color var(--duration-base) var(--ease-out);
}
.tl-head.clickable {
  cursor: pointer;
  user-select: none;
}
.tl-head.clickable:hover {
  color: var(--color-text-muted);
}

.tl-ic {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: var(--tl-gutter);
  height: var(--tl-gutter);
  color: inherit;
}
.tl-ic :deep(.kw-icon) {
  width: var(--tool-row-icon-size);
  height: var(--tool-row-icon-size);
}

.tl-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--tl-gap);
}

.tl-lead {
  display: flex;
  flex: 1 1 8em;
  align-items: center;
  gap: var(--space-1);
  min-width: 0;
  overflow: hidden;
}

.tl-tail {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex: none;
  margin-inline-start: auto;
}
.tl-tail:empty {
  display: none;
}
.tl-status {
  display: inline-flex;
  align-items: center;
  flex: none;
}
.tl-status.error {
  color: var(--color-danger);
}
.tl-status.cancelled {
  color: var(--color-text-faint);
}

.tl-car {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  align-self: center;
  width: 12px;
  height: 12px;
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: inherit;
  cursor: pointer;
  flex: none;
}
.tl-car:hover {
  color: var(--color-text-muted);
}
.tl-car:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.tl-car-ic {
  width: 12px;
  height: 12px;
  transition: transform var(--duration-base) var(--ease-out);
}
.tool-line.open .tl-car-ic {
  transform: rotate(90deg);
}
.tool-line:not(.open) .tl-car {
  display: none;
}

.tl-body {
  display: grid;
  grid-template-rows: minmax(0, 0fr);
  overflow: hidden;
  transition: grid-template-rows var(--duration-base) var(--ease-in-out);
}
.tl-body.open {
  grid-template-rows: minmax(0, 1fr);
}
.tool-line.is-running .tl-body {
  transition: none;
}
@media (prefers-reduced-motion: reduce) {
  .tl-body,
  .tl-car-ic { transition: none; }
}
.tl-body-inner {
  position: relative;
  min-height: 0;
  overflow: hidden;
  padding-left: var(--tl-indent);
}
.tl-body-inner::before {
  content: '';
  position: absolute;
  top: 6px;
  bottom: 4px;
  left: 9.75px;
  width: 0.5px;
  background: var(--color-line);
}
.tl-body-content {
  padding-top: var(--tool-panel-top-gap);
  padding-bottom: 0;
}

.tl-lead :slotted(.tl-name) {
  font-weight: var(--weight-regular);
  color: inherit;
  flex: none;
}
.tl-lead :slotted(.tl-dim) {
  color: inherit;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tl-lead :slotted(.tl-faint) {
  color: var(--color-text-quaternary);
  font-size: inherit;
  line-height: inherit;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tl-lead :slotted(.tl-mono) {
  color: inherit;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tl-lead :deep(.tl-file) {
  font-weight: var(--weight-regular);
  color: inherit;
  flex: 0 1 auto;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border: none;
  border-radius: var(--radius-xs);
  background: var(--color-fill-1);
  padding: 1px 4px;
  font-family: var(--font-mono);
  font-size: 12.5px;
  line-height: 16px;
  cursor: pointer;
}
.tl-lead :deep(.tl-file):hover {
  color: var(--color-text-muted);
  background: var(--color-fill-2);
  text-decoration: none;
}
.tl-lead :deep(.tl-file):focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.tl-lead :slotted(.tl-add) {
  color: var(--color-diff-add-fg);
  flex: none;
}
.tl-lead :slotted(.tl-del) {
  color: var(--color-diff-del-fg);
  flex: none;
}
.tl-lead :slotted(.tl-chip) {
  color: var(--color-text-faint);
  flex: none;
  white-space: nowrap;
}
.tl-tail :slotted(.tl-pill) {
  font-size: var(--text-xs);
  line-height: 1.5;
  padding: 0 var(--space-2);
  border-radius: var(--radius-full);
  flex: none;
  white-space: nowrap;
}
.tl-tail :slotted(.tl-chip) {
  color: var(--color-text-faint);
  font-size: inherit;
  flex: none;
  white-space: nowrap;
}
.tl-tail :slotted(.tl-add) {
  color: var(--color-diff-add-fg);
  font-size: var(--text-xs);
  flex: none;
}
.tl-tail :slotted(.tl-del) {
  color: var(--color-diff-del-fg);
  font-size: var(--text-xs);
  flex: none;
}
</style>
