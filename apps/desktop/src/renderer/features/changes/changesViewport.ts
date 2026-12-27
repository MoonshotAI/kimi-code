import type { InjectionKey, Ref } from 'vue';

export const CHANGES_VIRTUALIZE_MIN_ROWS = 150;
export const CHANGES_OVERSCAN_PX = 800;
export const CHANGES_REFILL_MARGIN_PX = 360;
export const CHANGES_DEFAULT_ROW_HEIGHT = 20;
export const CHANGES_HUNK_HEADER_HEIGHT = 28;
export const CHANGES_CARD_CHROME_HEIGHT = 52;

export interface CardViewportSlice {
  /** Buffered top offset relative to the top of `.cfc-body`, in px. */
  readonly startY: number;
  /** Buffered bottom offset relative to the top of `.cfc-body`, in px. */
  readonly endY: number;
}

export interface ChangesViewportContext {
  /** True when virtualization is active (laid-out viewport and total rows exceed threshold). */
  readonly enabled: Readonly<Ref<boolean>>;
  /** True while ChangesPanel is mounted and active (not deactivated in KeepAlive). */
  readonly panelActive: Readonly<Ref<boolean>>;
  /** Buffered viewport slice relative to `.cfc-body`, or `null` when the card is offscreen. */
  readonly sliceFor: (path: string) => CardViewportSlice | null;
  /** Request a post-render geometry measurement after card content or layout changes. */
  readonly requestMeasure: () => void;
}

export const ChangesViewportKey: InjectionKey<ChangesViewportContext> = Symbol('ChangesViewport');

/**
 * Compute the next buffered slice for a card using hysteresis so steady scrolling
 * avoids DOM mutations on most frames while keeping a generous overscan ahead of the viewport.
 */
export function nextCardSlice(
  prev: CardViewportSlice | null,
  topInView: number,
  bottomInView: number,
  bodyTopInView: number,
  bodyHeight: number,
  viewportHeight: number,
): CardViewportSlice | null {
  if (bottomInView < -CHANGES_OVERSCAN_PX || topInView > viewportHeight + CHANGES_OVERSCAN_PX) {
    return null;
  }
  if (prev === null && (bottomInView < -CHANGES_REFILL_MARGIN_PX || topInView > viewportHeight + CHANGES_REFILL_MARGIN_PX)) {
    return null;
  }

  const maxEnd = Math.max(0, bodyHeight);
  if (maxEnd <= 0) return null;

  const rawVisStart = -bodyTopInView;
  const rawVisEnd = viewportHeight - bodyTopInView;

  if (prev !== null) {
    const needTop = Math.max(0, Math.min(maxEnd, rawVisStart - CHANGES_REFILL_MARGIN_PX));
    const needBottom = Math.max(0, Math.min(maxEnd, rawVisEnd + CHANGES_REFILL_MARGIN_PX));
    if (prev.startY <= needTop && prev.endY >= needBottom) {
      return prev;
    }
  }

  const startY = Math.max(0, Math.min(maxEnd, Math.floor(rawVisStart - CHANGES_OVERSCAN_PX)));
  const endY = Math.max(0, Math.min(maxEnd, Math.ceil(rawVisEnd + CHANGES_OVERSCAN_PX)));
  if (endY <= startY) return null;
  if (prev !== null && prev.startY === startY && prev.endY === endY) return prev;
  return { startY, endY };
}
