// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  readTerminalTheme,
  TERMINAL_ANSI_SLOTS,
  TERMINAL_MINIMUM_CONTRAST_RATIO,
  TERMINAL_THEME_FALLBACKS,
  TERMINAL_THEME_TOKENS,
  type TerminalTheme,
} from '../../../src/renderer/ui/lib/terminalTheme';

const OPAQUE_HEX = /^#[\da-f]{6}$/i;
const styleCss = readFileSync(resolve(import.meta.dirname, '../../../src/renderer/ui/style.css'), 'utf8');

function relativeLuminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((index) => Number.parseInt(hex.slice(index, index + 2), 16) / 255)
    .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return r! * 0.2126 + g! * 0.7152 + b! * 0.0722;
}

function contrastRatio(a: string, b: string): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function collectCustomProperties(cssBlock: string): Map<string, string> {
  const props = new Map<string, string>();
  for (const match of cssBlock.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    props.set(match[1]!, match[2]!.trim());
  }
  return props;
}

function extractThemeBlock(pattern: RegExp): Map<string, string> {
  const merged = new Map<string, string>();
  for (const match of styleCss.matchAll(pattern)) {
    for (const [key, value] of collectCustomProperties(match[1]!)) {
      merged.set(key, value);
    }
  }
  return merged;
}

const lightTokens = extractThemeBlock(/:root\s*\{([^}]*)\}/g);
const darkTokens = extractThemeBlock(/html\[data-color-scheme="dark"\]\s*\{([^}]*)\}/g);
const systemDarkTokens = extractThemeBlock(
  /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*html\[data-color-scheme="system"\]\s*\{([^}]*)\}\s*\}/g,
);

function resolveFromTokens(tokens: Map<string, string>): TerminalTheme {
  const out = {} as Record<keyof TerminalTheme, string>;
  for (const [slot, token] of Object.entries(TERMINAL_THEME_TOKENS) as Array<[keyof TerminalTheme, string]>) {
    const value = tokens.get(token);
    expect(value, `missing ${token} for ${slot}`).toBeDefined();
    out[slot] = value!;
  }
  return out;
}

describe('terminal theme tokens and contrast', () => {
  it('sets minimumContrastRatio to WCAG AA 4.5', () => {
    expect(TERMINAL_MINIMUM_CONTRAST_RATIO).toBe(4.5);
  });

  it('defines all 16 opaque hex ANSI colors in light, explicit dark, and system dark blocks', () => {
    const light = resolveFromTokens(lightTokens);
    const dark = resolveFromTokens(darkTokens);
    const systemDark = resolveFromTokens(systemDarkTokens);

    for (const slot of TERMINAL_ANSI_SLOTS) {
      expect(light[slot], `light ${slot}`).toMatch(OPAQUE_HEX);
      expect(dark[slot], `dark ${slot}`).toMatch(OPAQUE_HEX);
      expect(systemDark[slot], `system dark ${slot}`).toBe(dark[slot]);
      expect(TERMINAL_THEME_FALLBACKS.light[slot], `light fallback ${slot}`).toBe(light[slot]);
      expect(TERMINAL_THEME_FALLBACKS.dark[slot], `dark fallback ${slot}`).toBe(dark[slot]);
    }
  });

  it('preserves --color-term-black semantics reused by ScreenshotLoupe', () => {
    expect(lightTokens.get('--color-term-black')).toBe('#24292f');
    expect(darkTokens.get('--color-term-black')).toBe('#484f58');
    expect(systemDarkTokens.get('--color-term-black')).toBe('#484f58');
  });

  it('keeps all 16 light ANSI colors at WCAG AA (>= 4.5:1) on #ffffff with clear neutral hierarchy', () => {
    const light = resolveFromTokens(lightTokens);
    expect(light.background).toBe('#ffffff');
    for (const slot of TERMINAL_ANSI_SLOTS) {
      expect(contrastRatio(light[slot], light.background), `light ${slot} (${light[slot]})`).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrastRatio(light.black, light.background)).toBeGreaterThan(contrastRatio(light.brightWhite, light.background));
    expect(contrastRatio(light.brightWhite, light.background)).toBeGreaterThan(contrastRatio(light.white, light.background));
    expect(contrastRatio(light.white, light.background)).toBeGreaterThan(contrastRatio(light.brightBlack, light.background));
  });

  it('keeps all non-black dark ANSI colors (including brightBlack and all bright slots) at WCAG AA (>= 4.5:1) on #121212', () => {
    const dark = resolveFromTokens(darkTokens);
    expect(dark.background).toBe('#121212');
    for (const slot of TERMINAL_ANSI_SLOTS) {
      if (slot === 'black') continue;
      expect(contrastRatio(dark[slot], dark.background), `dark ${slot} (${dark[slot]})`).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrastRatio(dark.brightBlack, dark.background)).toBeGreaterThanOrEqual(4.5);
  });

  it('reads CSS custom properties from the DOM root and falls back to opaque hex defaults', () => {
    const fallbackLight = readTerminalTheme(false);
    expect(fallbackLight).toEqual(TERMINAL_THEME_FALLBACKS.light);

    const root = document.createElement('div');
    root.style.setProperty('--color-bg', '#fafafa');
    root.style.setProperty('--color-term-bright-white', '#333333');
    document.body.append(root);
    try {
      const resolved = readTerminalTheme(false, root);
      expect(resolved.background).toBe('#fafafa');
      expect(resolved.brightWhite).toBe('#333333');
      expect(resolved.brightYellow).toBe(TERMINAL_THEME_FALLBACKS.light.brightYellow);
    } finally {
      root.remove();
    }
  });
});
