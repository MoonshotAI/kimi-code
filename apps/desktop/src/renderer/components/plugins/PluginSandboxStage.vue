<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import {
  registerHostIframeWindow,
  setActivePluginHostTarget,
  useUiPlugins,
} from '@moonshot-ai/app-client/plugins';

const props = defineProps<{
  pageHostSlotEl: HTMLElement | null;
  panelHostSlotEl: HTMLElement | null;
  activeHostView: { pluginId: string; viewKind: 'page' | 'panel'; viewId: string } | null;
  occluded?: boolean;
}>();

const { hostFrames } = useUiPlugins();

const bounds = ref<{ top: number; left: number; width: number; height: number } | null>(null);
let observer: ResizeObserver | null = null;
let rafId = 0;

const targetSlotEl = computed<HTMLElement | null>(() => {
  if (!props.activeHostView) return null;
  return props.activeHostView.viewKind === 'page'
    ? props.pageHostSlotEl
    : props.panelHostSlotEl;
});

function measureSlot(): void {
  const el = targetSlotEl.value;
  if (!el || props.occluded) {
    bounds.value = null;
    return;
  }
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    bounds.value = null;
    return;
  }
  bounds.value = {
    top: Math.round(rect.top),
    left: Math.round(rect.left),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
  };
}

function scheduleMeasure(): void {
  if (rafId !== 0) return;
  rafId = requestAnimationFrame(() => {
    rafId = 0;
    measureSlot();
  });
}

watch(
  () => props.activeHostView,
  (target) => {
    setActivePluginHostTarget(target);
    void nextTick(measureSlot);
  },
  { immediate: true },
);

watch(
  [targetSlotEl, () => props.occluded],
  ([el]) => {
    observer?.disconnect();
    observer = null;
    if (el && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        measureSlot();
      });
      observer.observe(el);
    }
    void nextTick(measureSlot);
  },
  { immediate: true },
);

onMounted(() => {
  window.addEventListener('resize', scheduleMeasure);
  window.addEventListener('scroll', scheduleMeasure, true);
});

onUnmounted(() => {
  observer?.disconnect();
  observer = null;
  if (rafId !== 0) cancelAnimationFrame(rafId);
  window.removeEventListener('resize', scheduleMeasure);
  window.removeEventListener('scroll', scheduleMeasure, true);
});

function bindIframe(pluginId: string, el: unknown): void {
  if (el instanceof HTMLIFrameElement) {
    registerHostIframeWindow(pluginId, el.contentWindow);
  } else {
    registerHostIframeWindow(pluginId, null);
  }
}

function isFrameVisible(pluginId: string): boolean {
  return (
    !props.occluded &&
    props.activeHostView?.pluginId === pluginId &&
    bounds.value !== null
  );
}

const frameStyle = computed(() => {
  const b = bounds.value;
  if (!b) return undefined;
  return {
    top: `${b.top}px`,
    left: `${b.left}px`,
    width: `${b.width}px`,
    height: `${b.height}px`,
  };
});
</script>

<template>
  <div class="plugin-sandbox-stage" aria-hidden="false">
    <iframe
      v-for="frame in hostFrames"
      v-show="isFrameVisible(frame.pluginId)"
      :key="frame.bootKey"
      :ref="(el) => bindIframe(frame.pluginId, el)"
      class="plugin-sandbox-frame"
      :style="isFrameVisible(frame.pluginId) ? frameStyle : undefined"
      :src="frame.src"
      :sandbox="frame.sandbox"
      :allow="frame.allow || undefined"
      :data-plugin-host-frame="frame.pluginId"
      @load="registerHostIframeWindow(frame.pluginId, ($event.currentTarget as HTMLIFrameElement)?.contentWindow ?? null)"
    />
  </div>
</template>

<style scoped>
.plugin-sandbox-stage {
  position: fixed;
  top: 0;
  left: 0;
  width: 0;
  height: 0;
  z-index: var(--z-raised);
  pointer-events: none;
}
.plugin-sandbox-frame {
  position: fixed;
  border: none;
  background: var(--color-bg);
  pointer-events: auto;
  box-sizing: border-box;
}
</style>
