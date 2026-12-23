import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sharedStyle = readFileSync(new URL('../../../src/renderer/features/chat/markdown-wide-table.css', import.meta.url), 'utf8');

describe('markdown wide table layout', () => {
  it('fits widened tables to their content within the prose minimum and wide cap', () => {
    expect(sharedStyle).toMatch(/\.table-node-wrapper\.md-table-wide[^{]*\{[^}]*\bwidth:\s*max-content;/);
    expect(sharedStyle).toMatch(/\bmin-width:\s*min\(100%,\s*var\(--md-table-wide-width\)\);/);
    expect(sharedStyle).toMatch(/\bmax-width:\s*var\(--md-table-wide-width\)\s*!important;/);
  });

  it.each([
    ['ChatPane.vue', '../../../src/renderer/features/chat/ChatPane.vue'],
    ['TurnFold.vue', '../../../src/renderer/features/chat/TurnFold.vue'],
  ])('applies the shared wide table sizing in %s', (_name, path) => {
    expect(readFileSync(new URL(path, import.meta.url), 'utf8')).toContain('<style scoped src="./markdown-wide-table.css"></style>');
  });
});
