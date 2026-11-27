import { onBeforeUnmount, ref, watch, type Ref } from 'vue';
import type { BrowserChatLayerFrame, BrowserChatLayerViewModel } from '../../shared/browser-chat-layer';

const VIEWPORT_TOLERANCE = 2;

export interface BrowserChatLayerPlacement {
  frame: BrowserChatLayerFrame;
  origin: BrowserChatLayerViewModel['origin'];
}

function fitsViewport(viewport: BrowserChatLayerViewModel['viewport']): boolean {
  return Math.abs(window.innerWidth - viewport.width) <= VIEWPORT_TOLERANCE
    && Math.abs(window.innerHeight - viewport.height) <= VIEWPORT_TOLERANCE;
}

export function useBrowserChatLayerPlacement(view: Ref<BrowserChatLayerViewModel | null>): Ref<BrowserChatLayerPlacement | null> {
  const placement = ref<BrowserChatLayerPlacement | null>(null);

  function sync(): void {
    const current = view.value;
    if (current === null) return;
    if (placement.value !== null && !fitsViewport(current.viewport)) return;
    placement.value = { frame: current.frame, origin: current.origin };
  }

  watch(view, sync, { immediate: true });
  window.addEventListener('resize', sync);
  onBeforeUnmount(() => window.removeEventListener('resize', sync));
  return placement;
}
