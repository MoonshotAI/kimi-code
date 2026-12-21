import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const style = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');

it('gives interactive message pills pointer cursors and underlines wrapped browser annotation titles on hover', () => {
  const pointerSelectors = Array.from(style.matchAll(/([^{}]+)\{\s*cursor:\s*pointer;\s*\}/g), (match) => match[1]).join('\n');
  expect(pointerSelectors).toContain('.link-pill[role="link"]');
  expect(pointerSelectors).toContain('.pasted-text-pill');
  expect(style).toMatch(/\.composer-text \.browser-reference-pill\[role="button"\]:hover \.quote-pill-name\s*\{[^}]*text-decoration:\s*underline;/);
});
