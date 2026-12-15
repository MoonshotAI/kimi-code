import { onScopeDispose, watch, type Ref } from 'vue';
import { openMenuCount, openMenuSurfaces } from '@moonshot-ai/app-ui';
import type { FloatingChatRect } from './floatingChatLayout';

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function boxesOverlap(a: Box, b: Box): boolean {
  if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
  return a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
}

export function menuCoversCard(card: FloatingChatRect | null, surfaces: readonly unknown[]): boolean {
  if (card === null) return false;
  return surfaces.some((surface) => surface instanceof Element && boxesOverlap(card, surface.getBoundingClientRect()));
}

export function useMenuCoversCard(card: () => FloatingChatRect | null, covers: Ref<boolean>): void {
  let frame: number | null = null;

  function stop(): void {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
  }

  function check(): void {
    frame = null;
    if (openMenuCount.value === 0) {
      covers.value = false;
      return;
    }
    covers.value = menuCoversCard(card(), openMenuSurfaces());
    frame = requestAnimationFrame(check);
  }

  watch(
    openMenuCount,
    (count) => {
      if (count === 0) {
        stop();
        covers.value = false;
        return;
      }
      if (frame === null) check();
    },
    { immediate: true, flush: 'post' },
  );
  onScopeDispose(stop);
}
