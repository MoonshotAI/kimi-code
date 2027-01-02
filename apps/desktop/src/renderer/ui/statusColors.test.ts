import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./style.css', import.meta.url), 'utf8');

function blockOf(source: string, marker: string): string {
  const start = source.indexOf(marker);
  if (start === -1) throw new Error(`Missing block: ${marker}`);
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  throw new Error(`Unclosed block: ${marker}`);
}

function parseTokens(block: string): Record<string, string> {
  const tokens: Record<string, string> = {};
  for (const match of block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    tokens[match[1]!] = match[2]!.trim();
  }
  return tokens;
}

const light = Object.assign({}, ...[...css.matchAll(/:root\s*\{([^}]*)\}/g)].map((m) => parseTokens(m[1]!)));
const darkExplicit = { ...light, ...parseTokens(blockOf(css, 'html[data-color-scheme="dark"] {\n  --color-bg')) };
const darkSystem = { ...light, ...parseTokens(blockOf(css, 'html[data-color-scheme="system"] {\n    --color-bg')) };

function resolve(raw: string, tokens: Record<string, string>, scheme: 'light' | 'dark', depth = 0): string {
  if (depth > 8) throw new Error(`Circular token reference: ${raw}`);
  const ld = raw.match(/^light-dark\(([^,]+),\s*([^)]+)\)$/);
  if (ld) return resolve(scheme === 'dark' ? ld[2]! : ld[1]!, tokens, scheme, depth + 1);
  const alias = raw.match(/^var\((--[\w-]+)\)$/);
  if (alias) return resolve(tokens[alias[1]!]!, tokens, scheme, depth + 1);
  return raw;
}

function rgbOf(value: string, alpha = 1): [number, number, number, number] {
  if (value.startsWith('#')) {
    const h = value.slice(1);
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), alpha];
  }
  const m = value.match(/^rgba?\(([^)]+)\)$/);
  if (!m) throw new Error(`Unsupported color: ${value}`);
  const parts = m[1]!.replace(/\//g, ' ').split(/[\s,]+/).filter(Boolean).map(Number);
  return [parts[0]!, parts[1]!, parts[2]!, parts[3] ?? alpha];
}

function over(foreground: [number, number, number, number], background: [number, number, number, number]): [number, number, number] {
  const a = foreground[3];
  return [0, 1, 2].map((i) => Math.round(foreground[i]! * a + background[i]! * (1 - a))) as [number, number, number];
}

function luminance(rgb: [number, number, number]): number {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return r! * 0.2126 + g! * 0.7152 + b! * 0.0722;
}

function contrast(fg: [number, number, number], bg: [number, number, number]): number {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function pairOnSurface(tokens: Record<string, string>, scheme: 'light' | 'dark', fgName: string, bgName: string, surfaceName = '--color-bg'): number {
  const surface = rgbOf(resolve(tokens[surfaceName]!, tokens, scheme));
  const bg = over(rgbOf(resolve(tokens[bgName]!, tokens, scheme)), surface);
  const fg = rgbOf(resolve(tokens[fgName]!, tokens, scheme));
  return contrast(over(fg, bg), bg);
}

describe('status color tokens', () => {
  it('keeps explicit dark and system dark status tokens in sync', () => {
    for (const key of ['--color-pr-merged', '--color-pr-merged-soft', '--color-pr-merged-bd', '--color-diff-add-bg', '--color-diff-del-bg', '--color-info']) {
      expect(darkExplicit[key], key).toBe(darkSystem[key]);
    }
  });

  it('meets WCAG AA 4.5:1 for warning, info badge text and diff lines in light mode', () => {
    expect(pairOnSurface(light, 'light', '--color-warning', '--color-warning-soft')).toBeGreaterThanOrEqual(4.5);
    expect(pairOnSurface(light, 'light', '--color-link', '--color-accent-soft')).toBeGreaterThanOrEqual(4.5);
    expect(pairOnSurface(light, 'light', '--color-diff-add-fg', '--color-diff-add-bg')).toBeGreaterThanOrEqual(4.5);
    expect(pairOnSurface(light, 'light', '--color-diff-del-fg', '--color-diff-del-bg')).toBeGreaterThanOrEqual(4.5);
  });

  it('meets WCAG AA 4.5:1 for link text on raised cards and diff lines in dark mode', () => {
    expect(pairOnSurface(darkExplicit, 'dark', '--color-link', '--color-surface-raised', '--color-surface-raised')).toBeGreaterThanOrEqual(4.5);
    expect(pairOnSurface(darkExplicit, 'dark', '--color-diff-add-fg', '--color-diff-add-bg')).toBeGreaterThanOrEqual(4.5);
    expect(pairOnSurface(darkExplicit, 'dark', '--color-diff-del-fg', '--color-diff-del-bg')).toBeGreaterThanOrEqual(4.5);
  });

  it('contains no banned high-saturation hex values or rgba equivalents', () => {
    expect(css).not.toMatch(/#(?:ff3849|ff9500|16c456)\b/i);
    expect(css).not.toMatch(/rgba?\(\s*(?:255[\s,]+56[\s,]+73|255[\s,]+149[\s,]+0|22[\s,]+196[\s,]+86)/i);
  });
});
