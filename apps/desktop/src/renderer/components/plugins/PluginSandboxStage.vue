<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import {
  registerHostIframeWindow,
  reportPluginSandboxCrash,
  setActivePluginHostTarget,
  useUiPlugins,
  type UiPluginHostViewKind,
} from '../../client/plugins';

const props = defineProps<{
  pageHostSlotEl: HTMLElement | null;
  panelHostSlotEl: HTMLElement | null;
  marketplaceHostSlotEl?: HTMLElement | null;
  activeHostView: { pluginId: string; viewKind: UiPluginHostViewKind; viewId: string } | null;
  occluded?: boolean;
  layoutMoving?: boolean;
  layoutSyncKey?: string;
}>();

const { hostFrames } = useUiPlugins();

const bounds = ref<{ top: number; left: number; width: number; height: number } | null>(null);
let observer: ResizeObserver | null = null;
let observedEl: HTMLElement | null = null;
let rafId = 0;

function resolveTargetSlotEl(): HTMLElement | null {
  if (!props.activeHostView) return null;
  if (props.activeHostView.viewKind === 'page') {
    return (
      props.pageHostSlotEl ??
      (typeof document !== 'undefined'
        ? document.querySelector<HTMLElement>('.ppv-host-slot')
        : null)
    );
  }
  if (props.activeHostView.viewKind === 'marketplacePage') {
    return (
      props.marketplaceHostSlotEl ??
      (typeof document !== 'undefined'
        ? document.querySelector<HTMLElement>('.ext-custom-marketplace-slot')
        : null)
    );
  }
  return (
    props.panelHostSlotEl ??
    (typeof document !== 'undefined'
      ? document.querySelector<HTMLElement>('.pt-plugin-host-slot')
      : null)
  );
}

function measureSlot(): void {
  const el = resolveTargetSlotEl();
  if (el !== observedEl) {
    attachResizeTargets(el);
  }
  if (!el || props.occluded) {
    bounds.value = null;
    return;
  }
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    bounds.value = null;
    return;
  }
  const winWidth = typeof window !== 'undefined' ? window.innerWidth : Infinity;
  const winHeight = typeof window !== 'undefined' ? window.innerHeight : Infinity;
  if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= winWidth || rect.top >= winHeight) {
    bounds.value = null;
    return;
  }
  const clippedLeft = Math.max(0, Math.round(rect.left));
  const clippedTop = Math.max(0, Math.round(rect.top));
  const clippedRight = Math.min(winWidth, Math.round(rect.right));
  const clippedBottom = Math.min(winHeight, Math.round(rect.bottom));
  const width = clippedRight - clippedLeft;
  const height = clippedBottom - clippedTop;
  if (width <= 0 || height <= 0) {
    bounds.value = null;
    return;
  }
  bounds.value = {
    top: clippedTop,
    left: clippedLeft,
    width,
    height,
  };
}

function scheduleMeasure(): void {
  if (rafId !== 0) return;
  rafId = requestAnimationFrame(() => {
    rafId = 0;
    measureSlot();
  });
}

function attachResizeTargets(el: HTMLElement | null): void {
  observer?.disconnect();
  observer = null;
  observedEl = el;
  if (!el || typeof ResizeObserver === 'undefined') return;
  observer = new ResizeObserver(() => {
    measureSlot();
  });
  observer.observe(el);
  if (el.parentElement) {
    observer.observe(el.parentElement);
  }
  const previewContainer = el.closest('.global-preview');
  if (previewContainer instanceof HTMLElement) {
    observer.observe(previewContainer);
  }
}

watch(
  () => props.activeHostView,
  (target) => {
    measureSlot();
    setActivePluginHostTarget(target);
    void nextTick(() => {
      attachResizeTargets(resolveTargetSlotEl());
      measureSlot();
      scheduleMeasure();
    });
  },
  { immediate: true },
);

watch(
  [
    () => props.pageHostSlotEl,
    () => props.panelHostSlotEl,
    () => props.marketplaceHostSlotEl,
    () => props.occluded,
    () => props.layoutSyncKey,
  ],
  () => {
    attachResizeTargets(resolveTargetSlotEl());
    measureSlot();
    void nextTick(() => {
      attachResizeTargets(resolveTargetSlotEl());
      measureSlot();
      scheduleMeasure();
    });
  },
  { immediate: true },
);

watch(
  () => props.layoutMoving === true,
  (moving, _wasMoving, onCleanup) => {
    if (!moving) {
      void nextTick(() => {
        measureSlot();
        scheduleMeasure();
      });
      return;
    }
    let followId = 0;
    const follow = (): void => {
      measureSlot();
      followId = requestAnimationFrame(follow);
    };
    follow();
    onCleanup(() => cancelAnimationFrame(followId));
  },
);

onMounted(() => {
  window.addEventListener('resize', scheduleMeasure);
  window.addEventListener('scroll', scheduleMeasure, true);
  window.addEventListener('transitionend', scheduleMeasure, true);
});

onUnmounted(() => {
  observer?.disconnect();
  observer = null;
  observedEl = null;
  if (rafId !== 0) cancelAnimationFrame(rafId);
  window.removeEventListener('resize', scheduleMeasure);
  window.removeEventListener('scroll', scheduleMeasure, true);
  window.removeEventListener('transitionend', scheduleMeasure, true);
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
      @error="reportPluginSandboxCrash(frame.pluginId, 'Failed to load extension sandbox frame')"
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
  z-index: calc(var(--z-sticky) + 1);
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
