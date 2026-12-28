import { colorToHex, indexedColor } from '@moonshot-ai/pi-tui';
import chalk from 'chalk';
import { afterEach, describe, expect, it } from 'vitest';

import { contrastRatio } from '#/tui/theme/color-mix';
import { darkColors, lightColors } from '#/tui/theme/colors';
import { Theme, type ColorToken } from '#/tui/theme/theme';

const savedLevel = chalk.level;

afterEach(() => {
  chalk.level = savedLevel;
});

function extract256Index(ansi: string, prefix: '38' | '48'): number {
  const match = new RegExp(`^\u001b\\[${prefix};5;(\\d+)m`).exec(ansi);
  expect(match, `expected ${prefix};5;<idx> sequence, got ${JSON.stringify(ansi)}`).not.toBeNull();
  return Number(match![1]);
}

function extract16Index(ansi: string, background = false): number {
  const match = /^\u001b\[(\d+)m/.exec(ansi);
  expect(match, `expected basic 16-color SGR sequence, got ${JSON.stringify(ansi)}`).not.toBeNull();
  const code = Number(match![1]);
  if (background) {
    if (code >= 40 && code <= 47) return code - 40;
    if (code >= 100 && code <= 107) return code - 100 + 8;
  } else {
    if (code >= 30 && code <= 37) return code - 30;
    if (code >= 90 && code <= 97) return code - 90 + 8;
  }
  throw new Error(`Unexpected 16-color SGR code: ${code}`);
}

describe('Theme perceptual color degradation and WCAG 2.2 floors', () => {
  it('uses #767676 for darkColors.textMuted and darkColors.diffGutter to pass WCAG AA on black', () => {
    expect(darkColors.textMuted).toBe('#767676');
    expect(darkColors.diffGutter).toBe('#767676');
    expect(contrastRatio(darkColors.textMuted, '#000000')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkColors.diffGutter, '#000000')).toBeGreaterThanOrEqual(4.5);
  });

  it('preserves WCAG AA (>= 4.5) in 256-color mode for all qualifying lightColors and darkColors tokens', () => {
    chalk.level = 2;
    const lightTheme = new Theme(lightColors);
    for (const [token, hex] of Object.entries(lightColors) as [ColorToken, string][]) {
      const originalContrast = contrastRatio(hex, '#FFFFFF');
      if (originalContrast < 4.5) continue;
      const index = extract256Index(lightTheme.fg(token, 'x'), '38');
      const mappedHex = colorToHex(indexedColor(index));
      expect(contrastRatio(mappedHex, '#FFFFFF'), `light.${token} ${hex} -> idx ${index} (${mappedHex})`).toBeGreaterThanOrEqual(4.5);
    }

    const darkTheme = new Theme(darkColors);
    for (const [token, hex] of Object.entries(darkColors) as [ColorToken, string][]) {
      const originalContrast = contrastRatio(hex, '#000000');
      const index = extract256Index(darkTheme.fg(token, 'x'), '38');
      const mappedHex = colorToHex(indexedColor(index));
      if (originalContrast >= 4.5) {
        expect(contrastRatio(mappedHex, '#000000'), `dark.${token} ${hex} -> idx ${index} (${mappedHex})`).toBeGreaterThanOrEqual(4.5);
      } else if (originalContrast >= 3.0) {
        expect(contrastRatio(mappedHex, '#000000'), `dark.${token} ${hex} -> idx ${index} (${mappedHex})`).toBeGreaterThanOrEqual(3.0);
      }
    }
  });

  it('never degrades any darkColors token to black (index 0) in 16-color mode', () => {
    chalk.level = 1;
    const darkTheme = new Theme(darkColors);
    for (const token of Object.keys(darkColors) as ColorToken[]) {
      const fgIndex = extract16Index(darkTheme.fg(token, 'x'), false);
      expect(fgIndex, `dark.${token} fg`).not.toBe(0);
      const bgIndex = extract16Index(darkTheme.bg(token, 'x'), true);
      expect(bgIndex, `dark.${token} bg`).not.toBe(0);
    }
  });

  it('applies modifiers and background styling across all chalk color levels', () => {
    const theme = new Theme(darkColors);

    chalk.level = 0;
    expect(theme.fg('primary', 'hi')).toBe('hi');
    expect(theme.boldFg('primary', 'hi')).toBe('hi');
    expect(theme.bg('primary', 'hi')).toBe('hi');

    chalk.level = 2;
    const idx256 = extract256Index(theme.fg('primary', 'hi'), '38');
    expect(theme.boldFg('primary', 'hi')).toBe(`\u001b[38;5;${idx256}m\u001b[1mhi\u001b[22m\u001b[39m`);
    expect(theme.dimFg('primary', 'hi')).toBe(`\u001b[38;5;${idx256}m\u001b[2mhi\u001b[22m\u001b[39m`);
    expect(theme.italicFg('primary', 'hi')).toBe(`\u001b[38;5;${idx256}m\u001b[3mhi\u001b[23m\u001b[39m`);
    expect(theme.underlineFg('primary', 'hi')).toBe(`\u001b[38;5;${idx256}m\u001b[4mhi\u001b[24m\u001b[39m`);
    expect(theme.strikethroughFg('primary', 'hi')).toBe(`\u001b[38;5;${idx256}m\u001b[9mhi\u001b[29m\u001b[39m`);
    expect(theme.bg('primary', 'hi')).toBe(`\u001b[48;5;${idx256}mhi\u001b[49m`);

    chalk.level = 1;
    expect(theme.fg('textMuted', 'hi')).toBe('\u001b[90mhi\u001b[39m');
    expect(theme.boldFg('textMuted', 'hi')).toBe('\u001b[90m\u001b[1mhi\u001b[22m\u001b[39m');
    expect(theme.bg('textMuted', 'hi')).toBe('\u001b[100mhi\u001b[49m');

    chalk.level = 3;
    expect(theme.fg('textMuted', 'hi')).toBe('\u001b[38;2;118;118;118mhi\u001b[39m');
    expect(theme.bg('textMuted', 'hi')).toBe('\u001b[48;2;118;118;118mhi\u001b[49m');
  });
});
