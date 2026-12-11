import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sfc = readFileSync(new URL('../src/components/ui/Button.vue', import.meta.url), 'utf8');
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
    expect(style).toContain('background: var(--color-fill-3)');
    expect(style).toContain('color: var(--color-text-quaternary)');
    expect(style).toMatch(/\.ui-button\.is-loading \.ui-button__content[^{]*\{[^}]*visibility:\s*hidden;/);
  });
});
