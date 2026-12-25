import { describe, expect, it } from 'vitest';
import {
  clampModelMenuMaxHeight,
  clampModelMenuWidth,
  computeAnchoredFlyoutPosition,
} from '../../../src/renderer/features/composer/modelMenuLayout';

describe('clampModelMenuWidth', () => {
  it('keeps short content at the 240px floor', () => {
    expect(clampModelMenuWidth(120)).toBe(240);
    expect(clampModelMenuWidth(0, 1200)).toBe(240);
  });

  it('follows medium content, rounding fractional widths up', () => {
    expect(clampModelMenuWidth(300)).toBe(300);
    expect(clampModelMenuWidth(287.2, 1200)).toBe(288);
  });

  it('caps long content at 360px', () => {
    expect(clampModelMenuWidth(900)).toBe(360);
    expect(clampModelMenuWidth(900, 1200)).toBe(360);
  });

  it('shrinks below the floor to keep an 8px margin on each side of a narrow viewport', () => {
    expect(clampModelMenuWidth(300, 316)).toBe(300);
    expect(clampModelMenuWidth(300, 250)).toBe(234);
    expect(clampModelMenuWidth(120, 200.6)).toBe(184);
  });

  it('never returns less than 1px', () => {
    expect(clampModelMenuWidth(300, 10)).toBe(1);
  });
});

describe('clampModelMenuMaxHeight', () => {
  it('caps at 480px and subtracts 16px viewport margin from the space above the anchor', () => {
    expect(clampModelMenuMaxHeight(800)).toBe(480);
    expect(clampModelMenuMaxHeight(400)).toBe(384);
  });
});

describe('computeAnchoredFlyoutPosition', () => {
  const base = {
    menuLeft: 600,
    menuTop: 300,
    menuWidth: 240,
    triggerTop: 150,
    triggerHeight: 32,
    flyoutWidth: 240,
    flyoutHeight: 185,
    firstOptionOffset: 52,
    viewportWidth: 1200,
    viewportHeight: 800,
  };

  it('opens 4px to the right with the first option aligned to the trigger row top', () => {
    expect(computeAnchoredFlyoutPosition(base)).toEqual({ side: 'right', top: 150 - 52 });
  });

  it('shifts upward to keep an 8px bottom margin while still covering the trigger row', () => {
    const pos = computeAnchoredFlyoutPosition({ ...base, menuTop: 600, triggerTop: 120 });
    expect(600 + pos.top + base.flyoutHeight).toBe(800 - 8);
    expect(pos.top).toBeLessThanOrEqual(120);
    expect(pos.top + base.flyoutHeight).toBeGreaterThanOrEqual(120 + 32);
  });

  it('flips to the left when the right side lacks space', () => {
    expect(computeAnchoredFlyoutPosition({ ...base, menuLeft: 1000 }).side).toBe('left');
  });
});
