import { describe, expect, it } from 'vitest';
import {
  FLOATING_CHAT_DEFAULT,
  FLOATING_CHAT_MARGIN,
  FLOATING_CHAT_MIN,
  clampFloatingChatRect,
  floatingChatCornerRect,
  nearestFloatingChatCorner,
  parseFloatingChatLayout,
  resizeFloatingChat,
} from '../../src/renderer/composables/floatingChatLayout';

const area = { left: 300, top: 50, width: 1000, height: 800 };

describe('floating chat layout', () => {
  it('places the card inside the panel body at each corner', () => {
    const size = { width: 400, height: 500 };
    expect(floatingChatCornerRect('bottom-right', size, area)).toEqual({
      left: 300 + 1000 - FLOATING_CHAT_MARGIN - 400,
      top: 50 + 800 - FLOATING_CHAT_MARGIN - 500,
      width: 400,
      height: 500,
    });
    expect(floatingChatCornerRect('top-left', size, area)).toEqual({
      left: 300 + FLOATING_CHAT_MARGIN,
      top: 50 + FLOATING_CHAT_MARGIN,
      width: 400,
      height: 500,
    });
  });

  it('shrinks a stored size that no longer fits the panel body', () => {
    const small = { left: 0, top: 0, width: 500, height: 400 };
    const rect = floatingChatCornerRect('bottom-left', { width: 900, height: 900 }, small);
    expect(rect.width).toBe(500 - FLOATING_CHAT_MARGIN * 2);
    expect(rect.height).toBe(400 - FLOATING_CHAT_MARGIN * 2);
    expect(rect.left).toBe(FLOATING_CHAT_MARGIN);
    expect(rect.top).toBe(FLOATING_CHAT_MARGIN);
  });

  it('snaps a dropped card to the corner of the quadrant its center lands in', () => {
    const at = (left: number, top: number) => ({ left, top, width: 200, height: 200 });
    expect(nearestFloatingChatCorner(at(320, 60), area)).toBe('top-left');
    expect(nearestFloatingChatCorner(at(1000, 60), area)).toBe('top-right');
    expect(nearestFloatingChatCorner(at(320, 600), area)).toBe('bottom-left');
    expect(nearestFloatingChatCorner(at(1000, 600), area)).toBe('bottom-right');
  });

  it('keeps a dragged card inside the panel body', () => {
    expect(clampFloatingChatRect({ left: -50, top: 2000, width: 400, height: 500 }, area)).toEqual({
      left: 300,
      top: 50 + 800 - 500,
      width: 400,
      height: 500,
    });
  });

  it('grows the card from the edges facing away from its corner', () => {
    const start = { width: 400, height: 500 };
    expect(resizeFloatingChat(start, 'bottom-right', 'xy', -40, -60, area)).toEqual({ width: 440, height: 560 });
    expect(resizeFloatingChat(start, 'top-left', 'xy', 40, 60, area)).toEqual({ width: 440, height: 560 });
    expect(resizeFloatingChat(start, 'bottom-right', 'x', -40, -60, area)).toEqual({ width: 440, height: 500 });
    expect(resizeFloatingChat(start, 'bottom-right', 'y', -40, -60, area)).toEqual({ width: 400, height: 560 });
    expect(resizeFloatingChat(start, 'bottom-right', 'xy', 1000, 1000, area)).toEqual(FLOATING_CHAT_MIN);
  });

  it('falls back to defaults for missing or malformed stored layouts', () => {
    expect(parseFloatingChatLayout(null)).toEqual(FLOATING_CHAT_DEFAULT);
    expect(parseFloatingChatLayout({ state: 'huge', corner: 'middle', size: { width: -1, height: 'x' } })).toEqual(
      FLOATING_CHAT_DEFAULT,
    );
    expect(
      parseFloatingChatLayout({ state: 'minimized', corner: 'top-left', size: { width: 500, height: 600 } }),
    ).toEqual({ state: 'minimized', corner: 'top-left', size: { width: 500, height: 600 } });
  });
});
