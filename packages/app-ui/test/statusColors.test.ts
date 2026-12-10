import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const styleCss = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');

function readSource(relativePath: string): string {
  return readFileSync(new URL(relativePath, import.meta.url), 'utf8');
}

describe('app-ui semantic status colors', () => {
  it('keeps the tuned light and dark status ramp instead of neon primaries', () => {
    for (const token of [
      '--color-success: #0e7a38;',
      '--color-danger: #c0392b;',
      '--color-warning: #a9610a;',
      '--color-accent: #1783ff;',
      '--color-info: #1783ff;',
      '--color-success: #3fb950;',
      '--color-danger: #f85149;',
      '--color-warning: #d29922;',
      '--color-accent: #1a88ff;',
      '--color-info: #1a88ff;',
    ]) {
      expect(styleCss).toContain(token);
    }
  });

  it('does not define separate bright aliases for diff counts, attention dots or stars', () => {
    for (const token of ['--color-diff-add-fg:', '--color-diff-del-fg:', '--color-attention:', '--star:']) {
      expect(styleCss).not.toContain(token);
    }
  });

  it('colors diff addition and deletion counts with the shared success and danger tokens', () => {
    for (const file of [
      '../../../apps/desktop/src/renderer/components/chat/SessionInfoFolder.vue',
      '../../app-components/src/chat/tool-calls/EditTool.vue',
      '../../app-components/src/chat/tool-calls/ToolDisclosure.vue',
      '../../app-components/src/chat/TurnFilesSummary.vue',
    ]) {
      const source = readSource(file);
      expect(source, file).toContain('color: var(--color-success);');
      expect(source, file).toContain('color: var(--color-danger);');
    }
  });
});
