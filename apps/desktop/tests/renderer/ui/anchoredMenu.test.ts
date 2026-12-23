import { describe, expect, it } from 'vitest';

import { placeAnchoredMenu } from '../../../src/renderer/ui/lib/anchoredMenu';

const viewport = { innerWidth: 1024, innerHeight: 768 };
const menu = { offsetWidth: 160, offsetHeight: 120 };

function trigger(rect: { top: number; bottom: number; left: number; right: number }) {
  return { getBoundingClientRect: () => rect };
}

describe('placeAnchoredMenu', () => {
  it('opens below the trigger with right edges aligned when aligned to the end', () => {
    expect(placeAnchoredMenu(trigger({ top: 100, bottom: 130, left: 600, right: 630 }), menu, 'end', viewport)).toEqual({
      style: { top: '134px', left: '470px' },
      flipped: false,
      alignedRight: true,
    });
  });

  it('keeps an end-aligned menu inside the left margin', () => {
    expect(placeAnchoredMenu(trigger({ top: 100, bottom: 130, left: 20, right: 50 }), menu, 'end', viewport).style.left).toBe('8px');
  });

  it('opens below with left edges aligned when aligned to the start', () => {
    expect(placeAnchoredMenu(trigger({ top: 100, bottom: 130, left: 100, right: 130 }), menu, 'start', viewport)).toEqual({
      style: { top: '134px', left: '100px' },
      flipped: false,
      alignedRight: false,
    });
  });

  it('switches a start-aligned menu to right edges when it would cross the right margin', () => {
    expect(placeAnchoredMenu(trigger({ top: 100, bottom: 130, left: 900, right: 930 }), menu, 'start', viewport)).toEqual({
      style: { top: '134px', left: '770px' },
      flipped: false,
      alignedRight: true,
    });
  });

  it('flips above the trigger when the menu would cross the bottom margin', () => {
    expect(placeAnchoredMenu(trigger({ top: 700, bottom: 730, left: 600, right: 630 }), menu, 'end', viewport)).toEqual({
      style: { top: '576px', left: '470px' },
      flipped: true,
      alignedRight: true,
    });
  });

  it('keeps a flipped menu inside the top margin', () => {
    const short = { innerWidth: 1024, innerHeight: 200 };
    const tall = { offsetWidth: 160, offsetHeight: 180 };
    expect(placeAnchoredMenu(trigger({ top: 50, bottom: 80, left: 100, right: 130 }), tall, 'start', short)).toMatchObject({
      style: { top: '8px' },
      flipped: true,
    });
  });

  it('stays below when the menu exactly reaches the bottom margin', () => {
    expect(placeAnchoredMenu(trigger({ top: 600, bottom: 636, left: 600, right: 630 }), menu, 'end', viewport).flipped).toBe(false);
  });

  it('rounds the position to whole pixels', () => {
    expect(placeAnchoredMenu(trigger({ top: 100, bottom: 130.6, left: 100.4, right: 130.4 }), menu, 'start', viewport).style).toEqual({
      top: '135px',
      left: '100px',
    });
  });
});
