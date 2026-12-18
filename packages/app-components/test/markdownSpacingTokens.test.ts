import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));

describe('chat stream spacing tokens (16px anchor)', () => {
  const css = readFileSync(resolve(here, '../../app-ui/src/markdown-tokens.css'), 'utf8');

  it('anchors heading, block, list and divider spacing to the Chat font size', () => {
    expect(css).toContain('--markdown-block-space-before: var(--markdown-body-font-size);');
    expect(css).toContain('--markdown-heading-space-before: round(calc(var(--markdown-body-font-size) * 1.75), 1px);');
    expect(css).toContain('--markdown-heading-space-after: var(--markdown-body-font-size);');
    expect(css).toContain('--markdown-list-item-gap: max(2px, round(calc(var(--markdown-body-font-size) * 0.25), 1px));');
    expect(css).toContain('--markdown-divider-space-before: calc(var(--markdown-body-font-size) * 2);');
  });

  it('scales H1–H3 from the 22/20/18 Chat spec and decouples code size from body size', () => {
    expect(css).toContain('--chat-scale: calc(var(--user-transcript-size, 14px) / 16);');
    expect(css).toContain('--markdown-h1-font-size: round(calc(1.375 * var(--user-transcript-size, 14px)), 1px);');
    expect(css).toContain('--markdown-h2-font-size: round(calc(1.25 * var(--user-transcript-size, 14px)), 1px);');
    expect(css).toContain('--markdown-h3-font-size: round(calc(1.125 * var(--user-transcript-size, 14px)), 1px);');
    expect(css).toContain('--markdown-code-font-size: var(--user-code-size, 12px);');
    expect(css).not.toContain('html[data-font-scale=');
  });

  it('uses normal block spacing between consecutive headings', () => {
    const md = readFileSync(resolve(here, '../../app-markdown/src/Markdown.vue'), 'utf8');
    expect(md).toMatch(/h1, h2, h3, h4, h5, h6\)\) \+ \.node-slot:has\(> \.node-content > :is\(h1, h2, h3, h4, h5, h6\)\)\)\s*\{\s*padding-top: var\(--markdown-block-space-before\);/);
  });
});
