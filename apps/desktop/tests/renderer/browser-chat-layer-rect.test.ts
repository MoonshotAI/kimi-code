import { describe, expect, it } from 'vitest';

import { FLOATING_CHAT_DEFAULT, type FloatingChatLayout } from '../../src/renderer/composables/floatingChatLayout';
import { browserChatLayerDropAnchor, browserChatLayerRect, browserChatLayerUpdate, interpolateRect } from '../../src/renderer/composables/useBrowserChatLayer';

const area = { left: 600, top: 40, width: 800, height: 700 };

function layout(patch: Partial<FloatingChatLayout>): FloatingChatLayout {
  return { ...FLOATING_CHAT_DEFAULT, ...patch };
}

describe('browser chat layer bounds', () => {
  it('places an open card at its anchor inside the browser viewport', () => {
    expect(browserChatLayerRect({ layout: layout({}), area, collapsedHeight: 60 }))
      .toEqual({ left: 600 + 800 - 16 - 420, top: 40 + 700 - 16 - 560, width: 420, height: 560 });
  });

  it('shrinks a collapsed card to the reported content height, keeping its anchored edge', () => {
    const bottom = browserChatLayerRect({ layout: layout({ state: 'collapsed' }), area, collapsedHeight: 60 });
    expect(bottom).toEqual({ left: 964, top: 40 + 700 - 16 - 60, width: 420, height: 60 });
    const top = browserChatLayerRect({
      layout: layout({ state: 'collapsed', anchor: { vertical: 'top', horizontal: 'left' } }),
      area,
      collapsedHeight: 60,
    });
    expect(top).toEqual({ left: 616, top: 56, width: 420, height: 60 });
  });

  it('turns a minimized card into the restore button at the same anchor', () => {
    const rect = browserChatLayerRect({
      layout: layout({ minimized: true, anchor: { vertical: 'bottom', horizontal: 'center' } }),
      area,
      collapsedHeight: 60,
    });
    expect(rect).toEqual({ left: 600 + (800 - 40) / 2, top: 40 + 700 - 16 - 40, width: 40, height: 40 });
  });

  it('interpolates every edge of the rect', () => {
    expect(interpolateRect({ left: 0, top: 0, width: 100, height: 100 }, { left: 100, top: 50, width: 200, height: 0 }, 0.5))
      .toEqual({ left: 50, top: 25, width: 150, height: 50 });
  });

  describe('native view update', () => {
    const view = {
      mode: 'card' as const,
      state: 'open' as const,
      title: 'T',
      sessionId: 'session-1',
      session: null,
      running: false,
      handles: [],
      content: { width: 420, align: 'right' as const },
    };
    const card = { left: 620.4, top: 60.6, width: 420, height: 560 };

    it('sizes the view to the card plus the resize grips that stick out of its edges', () => {
      expect(browserChatLayerUpdate({ active: true, card, area, overlay: false, layoutWidth: 0, view })).toEqual({
        visible: true,
        bounds: { x: 617, y: 58, width: 426, height: 566 },
        view: { ...view, origin: { x: 617, y: 58 }, viewport: { width: 426, height: 566 }, size: { width: 426, height: 566 }, frame: { left: 3, top: 3, width: 420, height: 560 } },
      });
    });

    it('sizes the view to the minimized button alone, since it has no resize grips', () => {
      const button = { left: 1340, top: 684, width: 40, height: 40 };
      expect(browserChatLayerUpdate({ active: true, card: button, area, overlay: false, layoutWidth: 0, view: { ...view, mode: 'button' } }).view)
        .toMatchObject({ origin: { x: 1340, y: 684 }, size: { width: 40, height: 40 }, frame: { left: 0, top: 0, width: 40, height: 40 } });
    });

    it('covers the whole browser viewport while the card is resized, keeping the card where it was', () => {
      expect(browserChatLayerUpdate({ active: true, card, area, overlay: true, layoutWidth: 0, view })).toEqual({
        visible: true,
        bounds: { x: 600, y: 40, width: 800, height: 700 },
        view: { ...view, origin: { x: 600, y: 40 }, viewport: { width: 800, height: 700 }, size: { width: 800, height: 700 }, frame: { left: 20, top: 21, width: 420, height: 560 } },
      });
    });

    it('lays the page out as wide as the host window, so it matches the host layout whatever the view size', () => {
      expect(browserChatLayerUpdate({ active: true, card, area, overlay: false, layoutWidth: 1400.4, view }).view.viewport)
        .toEqual({ width: 1400, height: 566 });
      expect(browserChatLayerUpdate({ active: true, card, area, overlay: true, layoutWidth: 1400, view }).view.viewport)
        .toEqual({ width: 1400, height: 700 });
      expect(browserChatLayerUpdate({ active: true, card, area, overlay: true, layoutWidth: 300, view }).view.viewport)
        .toEqual({ width: 800, height: 700 });
    });

    it('hides the view when the layer is inactive or there is no card', () => {
      expect(browserChatLayerUpdate({ active: false, card, area, overlay: true, layoutWidth: 0, view }).visible).toBe(false);
      expect(browserChatLayerUpdate({ active: true, card: null, area, overlay: false, layoutWidth: 0, view }).visible).toBe(false);
    });
  });

  describe('drop anchor', () => {
    const tallTop = { left: 616, top: 56, width: 420, height: 560 };
    const tallBottom = { left: 616, top: 40 + 700 - 16 - 560, width: 420, height: 560 };
    const grab = (rect: typeof tallTop) => ({ startX: rect.left + 200, startY: rect.top + 20, startRect: rect, offsetX: 200, offsetY: 20 });

    it('docks a tall open card to the bottom when the pointer is released in the lower half', () => {
      expect(browserChatLayerDropAnchor(grab(tallTop), { x: 1350, y: 700 }, area))
        .toEqual({ vertical: 'bottom', horizontal: 'right' });
      expect(browserChatLayerDropAnchor(grab(tallTop), { x: 1000, y: 600 }, area))
        .toEqual({ vertical: 'bottom', horizontal: 'center' });
    });

    it('docks a bottom card to the top when the pointer is released in the upper half', () => {
      expect(browserChatLayerDropAnchor(grab(tallBottom), { x: 1350, y: 100 }, area))
        .toEqual({ vertical: 'top', horizontal: 'right' });
    });

    it('reaches all six spots from wherever the pointer ends', () => {
      const spots = [
        [650, 60, 'top', 'left'], [1000, 60, 'top', 'center'], [1390, 60, 'top', 'right'],
        [650, 730, 'bottom', 'left'], [1000, 730, 'bottom', 'center'], [1390, 730, 'bottom', 'right'],
      ] as const;
      for (const start of [tallTop, tallBottom]) {
        for (const [x, y, vertical, horizontal] of spots) {
          expect(browserChatLayerDropAnchor(grab(start), { x: x, y: y }, area)).toEqual({ vertical, horizontal });
        }
      }
    });
  });
});
