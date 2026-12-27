<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import Toast from '../../ui/components/ui/Toast.vue';
import type { ToastOptions } from '../../ui/components/ui/toastTypes';
import { inAppTooltipOpen } from '../../ui/composables/tooltipStack';
import {
  BROWSER_TOAST_PAD,
  type BrowserToastItem,
  type BrowserToastPosition,
  type BrowserToastRendererBridge,
  type BrowserToastSurfaceConfig,
} from '../../../shared/browser-toast';

function toastTransitionName(pos: BrowserToastPosition): string {
  if (pos === 'bottom-right') return 'app-toast-right';
  return pos.startsWith('top') ? 'app-toast-top' : 'app-toast-bottom';
}

const bridge = (window as unknown as { kimiBrowserToast?: BrowserToastRendererBridge }).kimiBrowserToast;
const { locale } = useI18n();

const config = ref<BrowserToastSurfaceConfig | null>(null);
const boxRef = ref<HTMLElement | null>(null);
const closeHovered = ref(false);
const activeLeaves = ref(0);
const renderGeneration = ref(0);

let resizeObserver: ResizeObserver | null = null;
let offConfig: (() => void) | null = null;
let measureRaf = 0;

const position = computed(() => config.value?.position ?? 'top-right');
const transition = computed(() => toastTransitionName(position.value));

const boxStyle = computed<Record<string, string>>(() => {
  const vw = config.value?.viewportWidth ?? 1280;
  const vh = config.value?.viewportHeight ?? 800;
  const narrow = vw <= 640;
  const style: Record<string, string> = {
    '--host-vw': `${vw}px`,
    '--host-vh': `${vh}px`,
    padding: `${BROWSER_TOAST_PAD}px`,
    maxHeight: `${Math.round(vh * (narrow ? 0.5 : 0.56))}px`,
  };
  if (position.value === 'bottom-right') {
    const innerWidth = narrow ? Math.max(160, vw - 24) : Math.min(440, Math.max(160, vw - 32));
    style.width = `${innerWidth + BROWSER_TOAST_PAD * 2}px`;
  }
  return style;
});

function toToastProps(item: BrowserToastItem): ToastOptions {
  return {
    layout: item.layout,
    variant: item.variant,
    title: item.title,
    message: item.message,
    details: item.details,
    copyLink: item.copyLink,
    duration: item.duration,
    running: item.running,
    dismissLabel: item.dismissLabel,
    position: position.value,
    actions: item.actions?.map((action, actionIndex) => ({
      label: action.label,
      onClick: () => bridge?.emitEvent({ type: 'action', key: item.key, actionIndex }),
    })),
  };
}

function reportMeasurement(): void {
  const current = config.value;
  if (current === null) return;
  if (current.items.length === 0 && activeLeaves.value === 0) {
    closeHovered.value = false;
    bridge?.measured({
      revision: current.revision,
      width: 0,
      height: 0,
      tooltipReserve: false,
    });
    return;
  }
  const el = boxRef.value;
  if (el === null) return;
  const rect = el.getBoundingClientRect();
  const width = Math.ceil(Math.max(rect.width, el.offsetWidth));
  const height = Math.ceil(Math.max(rect.height, el.offsetHeight));
  if (width <= 0 || height <= 0) return;
  bridge?.measured({
    revision: current.revision,
    width,
    height,
    tooltipReserve: closeHovered.value || inAppTooltipOpen.value,
  });
}

function scheduleMeasure(): void {
  if (measureRaf !== 0) cancelAnimationFrame(measureRaf);
  measureRaf = requestAnimationFrame(() => {
    measureRaf = 0;
    reportMeasurement();
  });
}

function onBeforeLeave(): void {
  activeLeaves.value += 1;
}

function onAfterLeave(): void {
  activeLeaves.value = Math.max(0, activeLeaves.value - 1);
  void nextTick(() => {
    reportMeasurement();
  });
}

function onPointerOver(event: PointerEvent): void {
  const target = event.target;
  if (target instanceof Element && target.closest('.ui-toast__close') !== null) {
    if (!closeHovered.value) {
      closeHovered.value = true;
      reportMeasurement();
    }
  }
}

function onPointerOut(event: PointerEvent): void {
  if (!closeHovered.value) return;
  const related = event.relatedTarget;
  if (related instanceof Element && related.closest('.ui-toast__close') !== null) return;
  closeHovered.value = false;
  if (!inAppTooltipOpen.value) scheduleMeasure();
}

function onMouseDown(event: MouseEvent): void {
  const target = event.target;
  if (target instanceof Element && target.closest('button') !== null) {
    event.preventDefault();
  }
}

watch(inAppTooltipOpen, () => {
  reportMeasurement();
});

watch(boxRef, (el) => {
  resizeObserver?.disconnect();
  if (el !== null && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => reportMeasurement());
    resizeObserver.observe(el);
  }
});

onMounted(() => {
  offConfig =
    bridge?.onConfig((next) => {
      if (next.locale !== undefined && locale.value !== next.locale) {
        locale.value = next.locale;
      }
      if (next.reset === true) {
        renderGeneration.value += 1;
        activeLeaves.value = 0;
        closeHovered.value = false;
      }
      config.value = next;
      void nextTick(() => {
        reportMeasurement();
        scheduleMeasure();
      });
    }) ?? null;
  bridge?.ready();
});

onBeforeUnmount(() => {
  if (measureRaf !== 0) cancelAnimationFrame(measureRaf);
  resizeObserver?.disconnect();
  resizeObserver = null;
  offConfig?.();
  offConfig = null;
});
</script>

<template>
  <div
    ref="boxRef"
    class="toast-overlay-box"
    :data-position="position"
    :style="boxStyle"
    aria-live="polite"
    @pointerover="onPointerOver"
    @pointerout="onPointerOut"
    @mousedown="onMouseDown"
  >
    <TransitionGroup
      :key="renderGeneration"
      :name="transition"
      tag="div"
      class="toast-overlay-list"
      @before-leave="onBeforeLeave"
      @after-leave="onAfterLeave"
      @leave-cancelled="onAfterLeave"
    >
      <Toast
        v-for="item in config?.items ?? []"
        :key="item.key"
        v-bind="toToastProps(item)"
        @close="bridge?.emitEvent({ type: 'close', key: item.key })"
      />
    </TransitionGroup>
  </div>
</template>

<style scoped>
:global(html),
:global(body),
:global(#app) {
  width: 100%;
  height: 100%;
  margin: 0;
  overflow: clip;
  background: transparent !important;
}

.toast-overlay-box {
  position: absolute;
  left: 0;
  box-sizing: border-box;
  width: max-content;
  overflow-y: auto;
  overflow-x: visible;
}

.toast-overlay-box[data-position='top-center'],
.toast-overlay-box[data-position='top-right'] {
  top: 0;
}

.toast-overlay-box[data-position='bottom-center'],
.toast-overlay-box[data-position='bottom-right'] {
  bottom: 0;
}

.toast-overlay-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.toast-overlay-box[data-position='top-center'] .toast-overlay-list,
.toast-overlay-box[data-position='bottom-center'] .toast-overlay-list {
  align-items: center;
}

.toast-overlay-box[data-position='top-right'] .toast-overlay-list {
  align-items: flex-end;
}

.toast-overlay-box[data-position='bottom-right'] :deep(.ui-toast) {
  width: 100%;
}

.toast-overlay-box :deep(.ui-toast-bar) {
  max-width: calc(var(--host-vw, 100vw) - 32px);
}
</style>
