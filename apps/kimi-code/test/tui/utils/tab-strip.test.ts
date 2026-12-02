import { describe, expect, it } from 'bun:test';

import chalk from 'chalk';

import { darkColors } from '#/tui/theme/colors';
import { layoutStyledTabStrip, renderTabStrip } from '#/tui/utils/tab-strip';

const ANSI_SGR = /\u001B\[[0-9;]*m/g;

function strip(text: string): string {
  return text.replaceAll(ANSI_SGR, '');
}

function render(labels: readonly string[], width: number, activeIndex = 0): string {
  const previousChalkLevel = chalk.level;
  chalk.level = 3;
  try {
    return strip(renderTabStrip({ labels, activeIndex, width, colors: darkColors }));
  } finally {
    chalk.level = previousChalkLevel;
  }
}

describe('renderTabStrip', () => {
  const labels = ['Installed', 'Official', 'Third-party', 'Custom'];
  const FULL_WIDTH = 46;

  it('shows the full strip when it exactly fits', () => {
    const out = render(labels, FULL_WIDTH);
    expect(out).toContain('Installed');
    expect(out).toContain('Custom');
    expect(out).not.toContain('<');
    expect(out).not.toContain('>');
  });

  it('scrolls (shows markers) when one column narrower than full fit', () => {
    const out = render(labels, FULL_WIDTH - 1, 0);
    expect(out).toContain('>');
    expect(out).not.toContain('Custom');
  });

  it('does not truncate the last tab when separators just barely fit', () => {
    const out = render(labels, FULL_WIDTH);
    expect(out.endsWith(' Custom ')).toBe(true);
  });
});

describe('layoutStyledTabStrip', () => {
  function layout(
    segments: readonly string[],
    width: number,
    activeIndex = 0,
    separator = '  ',
  ): ReturnType<typeof layoutStyledTabStrip> {
    return layoutStyledTabStrip({
      segments,
      activeIndex,
      width,
      separator,
      styleMarker: (text) => text,
    });
  }

  it('lays styled segments out with the wider separator and reports their columns', () => {
    const strip = layout([' a ', ' b '], 20);
    expect(strip.text).toBe('  a    b ');
    expect(strip.spans).toEqual([
      { index: 0, start: 1, end: 4 },
      { index: 1, start: 6, end: 9 },
    ]);
  });

  it('points a scroll marker at the tab it reveals', () => {
    const strip = layout(['aaaa', 'bbbb', 'cccc'], 10);
    expect(strip.text).toBe(' aaaa >');
    expect(strip.spans.some((span) => span.index === 1)).toBe(true);
  });

  it('clips a single active segment to the room the frame leaves', () => {
    const strip = layout(['a-very-wide-tab'], 8);
    expect(strip.text.replaceAll(ANSI_SGR, '')).toBe(' a-ve...');
  });
});
