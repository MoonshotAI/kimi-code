import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const rendererRoot = resolve(here, '../../../src/renderer');

function stylesOf(relativePath: string): string {
  const source = readFileSync(resolve(rendererRoot, relativePath), 'utf8');
  return Array.from(source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g), (match) => match[1]).join('\n');
}

function ruleBody(css: string, selector: string): string {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = clean.match(new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`));
  return match ? match[1] : '';
}

function declValue(body: string, prop: string): string | undefined {
  const m = body.match(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`));
  return m ? m[1].trim() : undefined;
}

function verticalOverscroll(body: string): string | undefined {
  return declValue(body, 'overscroll-behavior-y') ?? declValue(body, 'overscroll-behavior');
}

const cases: Array<{ name: string; css: () => string; selector: string }> = [
  { name: 'tool group / thinking scroll region', css: () => readFileSync(resolve(rendererRoot, 'features/chat/scrollFade.css'), 'utf8'), selector: '.scroll-fade-region' },
  { name: 'ToolPanel body', css: () => stylesOf('features/chat/tool-calls/ToolPanel.vue'), selector: '.tp-body.scroll' },
  { name: 'OutputPanel body', css: () => stylesOf('features/chat/tool-calls/OutputPanel.vue'), selector: '.op' },
  { name: 'HighlightedCode body', css: () => stylesOf('features/HighlightedCode.vue'), selector: '.hl-code' },
  { name: 'SessionContextPrelude section list', css: () => stylesOf('features/chat/SessionContextPrelude.vue'), selector: '.cp-list' },
  { name: 'BrowserSources list', css: () => stylesOf('features/chat/tool-calls/browser/BrowserSources.vue'), selector: '.bsrc-list' },
];

describe('chat stream inner scroll chaining', () => {
  for (const c of cases) {
    it(`${c.name} chains vertical overscroll to the conversation and contains horizontal overscroll`, () => {
      const body = ruleBody(c.css(), c.selector);
      expect(body).not.toBe('');
      expect(verticalOverscroll(body)).toBe('auto');
      expect(declValue(body, 'overscroll-behavior-x')).toBe('contain');
    });
  }

  it('passes overscroll="auto" for chat-stream ScrollArea instances', () => {
    const swarm = readFileSync(resolve(rendererRoot, 'features/chat/tool-calls/SwarmTool.vue'), 'utf8');
    expect(swarm).toMatch(/<ScrollArea[^>]*\boverscroll="auto"/);
  });
});
