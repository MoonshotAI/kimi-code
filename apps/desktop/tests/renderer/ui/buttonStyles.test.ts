import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sfc = readFileSync(new URL('../../../src/renderer/ui/components/ui/Button.vue', import.meta.url), 'utf8');
const style = Array.from(sfc.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g), (m) => m[1]).join('\n');

describe('Button DS style contract', () => {
  it('uses 26 / 32 / 44 heights with 8 / 10 / 12 radii', () => {
    expect(style).toMatch(/\.ui-button--xs\s*\{[^}]*height:\s*26px;[^}]*border-radius:\s*var\(--radius-md\);/);
    expect(style).toMatch(/\.ui-button--md\s*\{[^}]*height:\s*32px;[^}]*border-radius:\s*var\(--radius-button\);/);
    expect(style).toMatch(/\.ui-button--lg\s*\{[^}]*height:\s*44px;[^}]*border-radius:\s*var\(--radius-lg\);/);
  });

  it('drops shadows and press scaling, and uses semantic disabled and loading rules', () => {
    expect(style).not.toContain('box-shadow: var(--shadow-xs)');
    expect(style).not.toContain('scale(0.98)');
    expect(style).toContain('background-color: var(--color-fill-3)');
    expect(style).toContain('color: var(--color-text-quaternary)');
    expect(style).toMatch(/\.ui-button\.is-loading \.ui-button__content[^{]*\{[^}]*opacity:\s*0;/);
  });

  it('keeps each variant base color intact and transitions hover through matching single-layer overlays', () => {
    expect(style).toMatch(/\.ui-button\s*\{[^}]*background-color:\s*transparent;[^}]*background-image:\s*linear-gradient\(transparent,\s*transparent\);/);
    expect(style).toMatch(/\.ui-button--primary\s*\{[^}]*background-color:\s*var\(--color-text\);/);
    expect(style).toMatch(/\.ui-button--secondary\s*\{[^}]*background-color:\s*var\(--color-fill-1\);/);
    expect(style).toMatch(/\.ui-button--primary\.ui-button--danger\s*\{[^}]*background-color:\s*var\(--color-danger\);/);
    const hoverBlocks = Array.from(
      style.matchAll(/\.ui-button--(?:primary|secondary)[^{]*:(?:hover|active)[^{]*\{([^}]*)\}/g),
      (m) => m[1],
    );
    expect(hoverBlocks.length).toBeGreaterThan(0);
    for (const block of hoverBlocks) {
      expect(block).not.toMatch(/(?:^|[\s;])background\s*:/);
      expect(block).not.toContain('background-color');
      expect(block).toMatch(/background-image:\s*linear-gradient\((?:var\(--[\w-]+\)|transparent),\s*(?:var\(--[\w-]+\)|transparent)\);/);
    }
  });
});
