import { describe, expect, it } from 'vitest';

import { FLOATING_CHAT_DEFAULT, type FloatingChatLayout } from '../../src/renderer/composables/floatingChatLayout';
import { browserChatLayerDropPlacement, browserChatLayerRect, browserChatLayerUpdate, interpolateRect } from '../../src/renderer/composables/useBrowserChatLayer';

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

    it('covers the whole browser viewport and places the card inside it, whatever the card is doing', () => {
      expect(browserChatLayerUpdate({ active: true, card, area, layoutWidth: 0, view })).toEqual({
        visible: true,
        bounds: { x: 600, y: 40, width: 800, height: 700 },
        view: { ...view, origin: { x: 600, y: 40 }, viewport: { width: 800, height: 700 }, size: { width: 800, height: 700 }, frame: { left: 20, top: 21, width: 420, height: 560 } },
      });
      const moved = { left: 900, top: 300, width: 300, height: 200 };
      expect(browserChatLayerUpdate({ active: true, card: moved, area, layoutWidth: 0, view: { ...view, mode: 'button' } })).toMatchObject({
        bounds: { x: 600, y: 40, width: 800, height: 700 },
        view: { frame: { left: 300, top: 260, width: 300, height: 200 } },
      });
    });

    it('falls back to the card bounds while the browser viewport is unknown', () => {
      expect(browserChatLayerUpdate({ active: true, card, area: null, layoutWidth: 0, view }).bounds).toEqual({ x: 620, y: 61, width: 420, height: 560 });
    });

    it('lays the page out as wide as the host window, so it matches the host layout whatever the view size', () => {
      expect(browserChatLayerUpdate({ active: true, card, area, layoutWidth: 1400.4, view }).view.viewport)
        .toEqual({ width: 1400, height: 700 });
      expect(browserChatLayerUpdate({ active: true, card, area, layoutWidth: 300, view }).view.viewport)
        .toEqual({ width: 800, height: 700 });
    });

    it('hides the view when the layer is inactive or there is no card', () => {
      expect(browserChatLayerUpdate({ active: false, card, area, layoutWidth: 0, view }).visible).toBe(false);
      expect(browserChatLayerUpdate({ active: true, card: null, area, layoutWidth: 0, view }).visible).toBe(false);
    });
  });

  describe('drop anchor', () => {
    const tallTop = { left: 616, top: 56, width: 420, height: 560 };
    const tallBottom = { left: 616, top: 40 + 700 - 16 - 560, width: 420, height: 560 };
    const grab = (rect: typeof tallTop) => ({ startX: rect.left + 200, startY: rect.top + 20, startRect: rect, offsetX: 200, offsetY: 20 });

    it('docks a tall open card to the bottom when the pointer is released in the lower half', () => {
      expect(browserChatLayerDropPlacement(grab(tallTop), { x: 1350, y: 700 }, area).anchor)
        .toEqual({ vertical: 'bottom', horizontal: 'right' });
      expect(browserChatLayerDropPlacement(grab(tallTop), { x: 1000, y: 600 }, area).anchor)
        .toEqual({ vertical: 'bottom', horizontal: 'center' });
    });

    it('docks a bottom card to the top when the pointer is released in the upper half', () => {
      expect(browserChatLayerDropPlacement(grab(tallBottom), { x: 1350, y: 100 }, area).anchor)
        .toEqual({ vertical: 'top', horizontal: 'right' });
    });

    it('docks a card that nearly fills the height to the edge it was dragged against, though the pointer stays in the upper half', () => {
      const nearlyFull = { left: 790, top: 56, width: 420, height: 660 };
      const pointer = { x: nearlyFull.left + 200, y: nearlyFull.top + 20 + 30 };
      expect(pointer.y).toBeLessThan(area.top + area.height / 2);
      expect(browserChatLayerDropPlacement(grab(nearlyFull), pointer, area).anchor)
        .toEqual({ vertical: 'bottom', horizontal: 'center' });
    });

    it('docks a wide card to the side it was dragged against, though the pointer stays in the middle third', () => {
      const wide = { left: 650, top: 56, width: 700, height: 300 };
      const session = { startX: wide.left + 350, startY: wide.top + 20, startRect: wide, offsetX: 350, offsetY: 20 };
      expect(browserChatLayerDropPlacement(session, { x: session.startX - 60, y: session.startY }, area).anchor)
        .toEqual({ vertical: 'top', horizontal: 'left' });
      expect(browserChatLayerDropPlacement(session, { x: session.startX + 60, y: session.startY }, area).anchor)
        .toEqual({ vertical: 'top', horizontal: 'right' });
    });

    it('falls back to the pointer when the card fills the area and cannot move', () => {
      const full = { left: area.left, top: area.top, width: area.width, height: area.height };
      expect(browserChatLayerDropPlacement(grab(full), { x: 1350, y: 600 }, area).anchor)
        .toEqual({ vertical: 'bottom', horizontal: 'right' });
      expect(browserChatLayerDropPlacement(grab(full), { x: 650, y: 100 }, area).anchor)
        .toEqual({ vertical: 'top', horizontal: 'left' });
    });

    it('reaches all six spots from wherever the pointer ends', () => {
      const spots = [
        [650, 60, 'top', 'left'], [1000, 60, 'top', 'center'], [1390, 60, 'top', 'right'],
        [650, 730, 'bottom', 'left'], [1000, 730, 'bottom', 'center'], [1390, 730, 'bottom', 'right'],
      ] as const;
      for (const start of [tallTop, tallBottom]) {
        for (const [x, y, vertical, horizontal] of spots) {
          expect(browserChatLayerDropPlacement(grab(start), { x: x, y: y }, area).anchor).toEqual({ vertical, horizontal });
        }
      }
    });
  });

  describe('dropped position', () => {
    const card = { left: 616, top: 56, width: 420, height: 300 };
    const grab = { startX: card.left + 200, startY: card.top + 20, startRect: card, offsetX: 200, offsetY: 20 };

    it('keeps the card where it was dropped instead of snapping it to the anchor', () => {
      const placement = browserChatLayerDropPlacement(grab, { x: grab.startX + 130, y: grab.startY + 90 }, area);
      expect(placement).toEqual({ anchor: { vertical: 'top', horizontal: 'center' }, offset: { x: -44, y: 90 } });
      expect(browserChatLayerRect({ layout: layout({ ...placement, size: { width: 420, height: 300 } }), area, collapsedHeight: 60 }))
        .toEqual({ left: 746, top: 146, width: 420, height: 300 });
    });

    it('measures the offset from the anchored edges, so a bottom-right card keeps its distance from that corner', () => {
      const placement = browserChatLayerDropPlacement(grab, { x: grab.startX + 300, y: grab.startY + 300 }, area);
      expect(placement.anchor).toEqual({ vertical: 'bottom', horizontal: 'right' });
      expect(placement.offset).toEqual({ x: 48, y: 68 });
      const collapsed = browserChatLayerRect({ layout: layout({ ...placement, state: 'collapsed', size: { width: 420, height: 300 } }), area, collapsedHeight: 60 });
      expect(collapsed.top + collapsed.height).toBe(40 + 700 - 16 - 68);
    });

    it('snaps to the margin when dropped against an edge', () => {
      expect(browserChatLayerDropPlacement(grab, { x: grab.startX - 200, y: grab.startY - 200 }, area).offset).toEqual({ x: 0, y: 0 });
    });
  });
});
