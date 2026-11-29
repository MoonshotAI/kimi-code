import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));

function readStyle(relativePath: string): string {
  const sfc = readFileSync(resolve(here, relativePath), 'utf8');
  return Array.from(sfc.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g), (match) => match[1]).join('\n');
}

describe('ChatDock steer tip spacing', () => {
  it('aligns the steer tip horizontally with the composer card and keeps an 8px gap below it', () => {
    const css = readStyle('../../../../packages/app-components/src/composer/Composer.vue');
    expect(css).toMatch(/\.composer-tip\s*\{[^}]*\bmargin:\s*0 0 var\(--space-2\);/);
  });

  it('widens only the tip-present gap above the composer while preserving the workbar inset and default gap', () => {
    const css = readStyle('../../src/renderer/components/chat/ChatDock.vue');
    expect(css).toMatch(
      /\.dock-workbar\s*\{[^}]*\bpadding:\s*var\(--space-1\) calc\(var\(--dock-inline-right\) \+ var\(--space-4\)\) 0 calc\(var\(--dock-inline-left\) \+ var\(--space-4\)\);/,
    );
    const defaultRule = /\.dock-workbar ~ :deep\(\.composer\)\s*\{\s*padding-top:\s*var\(--space-1\);\s*\}/;
    const tipRule = /\.dock-workbar ~ :deep\(\.composer:has\(\.composer-tip\)\)\s*\{\s*padding-top:\s*var\(--space-2\);\s*\}/;
    expect(css).toMatch(defaultRule);
    expect(css).toMatch(tipRule);
    expect(css.search(tipRule)).toBeGreaterThan(css.search(defaultRule));
  });
});
