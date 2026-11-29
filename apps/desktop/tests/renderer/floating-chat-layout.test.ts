import { describe, expect, it } from 'vitest';
import {
  FLOATING_CHAT_DEFAULT,
  FLOATING_CHAT_MARGIN,
  FLOATING_CHAT_MIN,
  clampFloatingChatRect,
  floatingChatAnchorRect,
  floatingChatResizeHandles,
  nearestFloatingChatAnchor,
  parseFloatingChatLayout,
  resizeFloatingChat,
} from '../../src/renderer/composables/floatingChatLayout';

const area = { left: 300, top: 50, width: 900, height: 800 };
const size = { width: 360, height: 500 };

describe('floating chat layout', () => {
  it('places the card at each of the six dock positions inside the panel body', () => {
    const w = size.width;
    const lefts = {
      left: 300 + FLOATING_CHAT_MARGIN,
      center: Math.round(300 + (900 - w) / 2),
      right: 300 + 900 - FLOATING_CHAT_MARGIN - w,
    };
    const tops = { top: 50 + FLOATING_CHAT_MARGIN, bottom: 50 + 800 - FLOATING_CHAT_MARGIN - 500 };
    for (const vertical of ['top', 'bottom'] as const) {
      for (const horizontal of ['left', 'center', 'right'] as const) {
        expect(floatingChatAnchorRect({ vertical, horizontal }, size, area)).toEqual({
          left: lefts[horizontal],
          top: tops[vertical],
          width: w,
          height: 500,
        });
      }
    }
  });

  it('shrinks a stored size that no longer fits the panel body', () => {
    const small = { left: 0, top: 0, width: 500, height: 400 };
    const rect = floatingChatAnchorRect({ vertical: 'bottom', horizontal: 'left' }, { width: 900, height: 900 }, small);
    expect(rect).toEqual({
      left: FLOATING_CHAT_MARGIN,
      top: FLOATING_CHAT_MARGIN,
      width: 500 - FLOATING_CHAT_MARGIN * 2,
      height: 400 - FLOATING_CHAT_MARGIN * 2,
    });
  });

  it('snaps a dropped card to the dock position of the sixth the pointer is released in', () => {
    const at = (x: number, y: number) => ({ x, y });
    expect(nearestFloatingChatAnchor(at(400, 200), area)).toEqual({ vertical: 'top', horizontal: 'left' });
    expect(nearestFloatingChatAnchor(at(750, 200), area)).toEqual({ vertical: 'top', horizontal: 'center' });
    expect(nearestFloatingChatAnchor(at(1100, 200), area)).toEqual({ vertical: 'top', horizontal: 'right' });
    expect(nearestFloatingChatAnchor(at(400, 700), area)).toEqual({ vertical: 'bottom', horizontal: 'left' });
    expect(nearestFloatingChatAnchor(at(750, 700), area)).toEqual({ vertical: 'bottom', horizontal: 'center' });
    expect(nearestFloatingChatAnchor(at(1100, 700), area)).toEqual({ vertical: 'bottom', horizontal: 'right' });
  });

  it('keeps a dragged card inside the panel body', () => {
    expect(clampFloatingChatRect({ left: -50, top: 2000, width: 400, height: 500 }, area)).toEqual({
      left: 300,
      top: 50 + 800 - 500,
      width: 400,
      height: 500,
    });
  });

  it('offers resize handles only on the edges facing away from the dock position', () => {
    expect(floatingChatResizeHandles({ vertical: 'bottom', horizontal: 'right' })).toEqual([
      { y: 'top' },
      { x: 'left' },
      { x: 'left', y: 'top' },
    ]);
    expect(floatingChatResizeHandles({ vertical: 'top', horizontal: 'center' })).toEqual([
      { y: 'bottom' },
      { x: 'left' },
      { x: 'right' },
      { x: 'left', y: 'bottom' },
      { x: 'right', y: 'bottom' },
    ]);
  });

  it('grows the card so the grabbed edge follows the pointer', () => {
    const start = { width: 400, height: 500 };
    const bottomRight = { vertical: 'bottom', horizontal: 'right' } as const;
    expect(resizeFloatingChat(start, bottomRight, { x: 'left', y: 'top' }, -40, -60, area)).toEqual({ width: 440, height: 560 });
    expect(resizeFloatingChat(start, bottomRight, { x: 'left' }, -40, -60, area)).toEqual({ width: 440, height: 500 });
    expect(resizeFloatingChat(start, bottomRight, { y: 'top' }, -40, -60, area)).toEqual({ width: 400, height: 560 });
    expect(
      resizeFloatingChat(start, { vertical: 'top', horizontal: 'center' }, { x: 'right', y: 'bottom' }, 20, 60, area),
    ).toEqual({ width: 440, height: 560 });
    expect(resizeFloatingChat(start, bottomRight, { x: 'left', y: 'top' }, 1000, 1000, area)).toEqual(FLOATING_CHAT_MIN);
  });

  it('falls back to defaults for missing or malformed stored layouts', () => {
    expect(parseFloatingChatLayout(null)).toEqual(FLOATING_CHAT_DEFAULT);
    expect(
      parseFloatingChatLayout({ state: 'huge', anchor: { vertical: 'middle' }, size: { width: -1, height: 'x' } }),
    ).toEqual(FLOATING_CHAT_DEFAULT);
    expect(
      parseFloatingChatLayout({
        state: 'collapsed',
        minimized: true,
        anchor: { vertical: 'top', horizontal: 'center' },
        size: { width: 500, height: 600 },
      }),
    ).toEqual({
      state: 'collapsed',
      minimized: true,
      anchor: { vertical: 'top', horizontal: 'center' },
      offset: { x: 0, y: 0 },
      size: { width: 500, height: 600 },
    });
  });

  it('reads back a stored drop offset and ignores a malformed one', () => {
    expect(parseFloatingChatLayout({ offset: { x: -40, y: 120 } }).offset).toEqual({ x: -40, y: 120 });
    expect(parseFloatingChatLayout({ offset: { x: 'a', y: Number.NaN } }).offset).toEqual({ x: 0, y: 0 });
  });
});
