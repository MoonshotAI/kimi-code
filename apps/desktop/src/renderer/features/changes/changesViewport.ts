import type { InjectionKey, Ref } from 'vue';

export const CHANGES_VIRTUALIZE_MIN_ROWS = 150;
export const CHANGES_OVERSCAN_PX = 800;
export const CHANGES_REFILL_MARGIN_PX = 360;
export const CHANGES_DEFAULT_ROW_HEIGHT = 20;
export const CHANGES_HUNK_HEADER_HEIGHT = 28;
export const CHANGES_CARD_CHROME_HEIGHT = 52;

export interface CardViewportSlice {
  readonly startY: number;
  readonly endY: number;
}

export interface ChangesViewportContext {
  readonly enabled: Readonly<Ref<boolean>>;
  readonly panelActive: Readonly<Ref<boolean>>;
  readonly sliceFor: (path: string) => CardViewportSlice | null;
  readonly requestMeasure: () => void;
}

export const ChangesViewportKey: InjectionKey<ChangesViewportContext> = Symbol('ChangesViewport');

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
