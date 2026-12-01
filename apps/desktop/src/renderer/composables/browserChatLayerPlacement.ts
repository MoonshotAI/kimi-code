import { onBeforeUnmount, ref, watch, type Ref } from 'vue';
import type { BrowserChatLayerFrame, BrowserChatLayerViewModel } from '../../shared/browser-chat-layer';
import { realViewportSize } from '../lib/visibleViewport';

const VIEWPORT_TOLERANCE = 2;
export const BROWSER_CHAT_LAYER_STALE_MS = 250;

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

export function useBrowserChatLayerPlacement(
  view: Ref<BrowserChatLayerViewModel | null>,
  onLayoutStale: () => void,
): Ref<BrowserChatLayerPlacement | null> {
  const placement = ref<BrowserChatLayerPlacement | null>(null);
  let staleTimer: ReturnType<typeof setTimeout> | undefined;

  function clearStale(): void {
    if (staleTimer !== undefined) clearTimeout(staleTimer);
    staleTimer = undefined;
  }

  function reportIfStillStale(): void {
    staleTimer = undefined;
    const current = view.value;
    if (current !== null && !fitsViewport(current.viewport)) onLayoutStale();
  }

  function sync(): void {
    const current = view.value;
    if (current === null) return;
    if (placement.value !== null && !fitsViewport(current.viewport)) {
      staleTimer ??= setTimeout(reportIfStillStale, BROWSER_CHAT_LAYER_STALE_MS);
      return;
    }
    clearStale();
    placement.value = { frame: current.frame, origin: current.origin, size: current.size };
  }

  watch(view, sync, { immediate: true });
  window.addEventListener('resize', sync);
  onBeforeUnmount(() => {
    clearStale();
    window.removeEventListener('resize', sync);
  });
  return placement;
}
