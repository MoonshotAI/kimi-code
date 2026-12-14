import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sfc = readFileSync(new URL('../src/components/ui/Switch.vue', import.meta.url), 'utf8');
const style = Array.from(sfc.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g), (m) => m[1]).join('\n');

describe('Switch DS style contract', () => {
  it('uses 32×18 and 44×24 borderless tracks with 2px thumb insets', () => {
    expect(style).toMatch(/\.ui-switch\s*\{[^}]*width:\s*32px;[^}]*height:\s*18px;[^}]*border:\s*none;/);
    expect(style).toMatch(/\.ui-switch--lg\s*\{[^}]*width:\s*44px;[^}]*height:\s*24px;/);
    expect(style).toMatch(/--ui-switch-thumb:\s*14px;[^}]*--ui-switch-inset:\s*2px;/);
    expect(style).toMatch(/\.ui-switch--lg\s*\{[^}]*--ui-switch-thumb:\s*20px;/);
  });

  it('uses neutral label and fill tokens instead of brand accent or borders', () => {
    expect(style).toContain('background: var(--color-fill-3);');
    expect(style).toMatch(/\.ui-switch\.is-on\s*\{\s*background:\s*var\(--color-text\);\s*\}/);
    expect(style).not.toContain('var(--color-accent)');
    expect(style).not.toContain('var(--color-line-strong)');
  });

  it('shrinks the thumb on hover anchored to its edge, and drops transitions under reduced motion', () => {
    expect(style).toMatch(/button\.ui-switch:not\(:disabled\):hover \.ui-switch__thumb\s*\{[^}]*width:\s*var\(--ui-switch-hover-thumb\);[^}]*height:\s*var\(--ui-switch-hover-thumb\);/);
    expect(style).toMatch(/button\.ui-switch\.is-on:not\(:disabled\):hover \.ui-switch__thumb\s*\{\s*left:\s*calc\(100% - var\(--ui-switch-hover-thumb\) - var\(--ui-switch-inset\)\);\s*\}/);
    expect(style).not.toContain('1.125');
    expect(style).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.ui-switch,\s*\.ui-switch__thumb\s*\{\s*transition:\s*none;\s*\}\s*\}/);
  });

  it('dims off-disabled switches to 40% and uses the F2 track with the DS disabled thumb for on-disabled switches', () => {
    const tokens = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
    expect(style).toMatch(/\.ui-switch\.is-disabled\s*\{\s*opacity:\s*0\.4;\s*\}/);
    expect(style).toMatch(/\.ui-switch\.is-on\.is-disabled\s*\{[^}]*opacity:\s*1;[^}]*background:\s*var\(--color-fill-2\);/);
    expect(style).toMatch(/\.ui-switch\.is-on\.is-disabled \.ui-switch__thumb\s*\{\s*background:\s*var\(--color-switch-thumb-disabled\);\s*\}/);
    expect(tokens).toContain('--color-switch-thumb-disabled: light-dark(#ffffff, rgba(255, 255, 255, 0.4));');
  });
});
