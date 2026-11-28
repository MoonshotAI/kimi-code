import { onBeforeUnmount, ref, watch, type Ref } from 'vue';
import type { BrowserChatLayerFrame, BrowserChatLayerViewModel } from '../../shared/browser-chat-layer';
import { realViewportSize } from '../lib/visibleViewport';

const VIEWPORT_TOLERANCE = 2;

export interface BrowserChatLayerPlacement {
  frame: BrowserChatLayerFrame;
  origin: BrowserChatLayerViewModel['origin'];
  size: BrowserChatLayerViewModel['size'];
}

function fitsViewport(viewport: BrowserChatLayerViewModel['viewport']): boolean {
  const real = realViewportSize();
  return Math.abs(real.width - viewport.width) <= VIEWPORT_TOLERANCE
    && Math.abs(real.height - viewport.height) <= VIEWPORT_TOLERANCE;
}

export function useBrowserChatLayerPlacement(view: Ref<BrowserChatLayerViewModel | null>): Ref<BrowserChatLayerPlacement | null> {
  const placement = ref<BrowserChatLayerPlacement | null>(null);

  function sync(): void {
    const current = view.value;
    if (current === null) return;
    if (placement.value !== null && !fitsViewport(current.viewport)) return;
    placement.value = { frame: current.frame, origin: current.origin, size: current.size };
  }

  watch(view, sync, { immediate: true });
  window.addEventListener('resize', sync);
  onBeforeUnmount(() => window.removeEventListener('resize', sync));
  return placement;
}
