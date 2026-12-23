import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../../', import.meta.url));

function read(path: string): string {
  return readFileSync(`${root}${path}`, 'utf8');
}

function declared(source: string): Set<string> {
  return new Set([...source.matchAll(/(--[\w-]+)\s*:/g), ...source.matchAll(/'(--[\w-]+)'/g)].map((match) => match[1]!));
}

const globalTokens = new Set([
  ...declared(read('apps/desktop/src/renderer/ui/style.css')),
  ...declared(read('apps/desktop/src/renderer/style.css')),
]);

function undefinedTokens(path: string): string[] {
  const source = read(path);
  const styles = [...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((match) => match[1]).join('\n');
  const local = declared(source);
  const used = new Set([...styles.matchAll(/var\((--[\w-]+)\s*\)/g)].map((match) => match[1]!));
  return [...used].filter((token) => !globalTokens.has(token) && !local.has(token));
}

describe('floating chat style tokens', () => {
  it.each([
    'apps/desktop/src/renderer/App.vue',
    'apps/desktop/src/renderer/components/browser-chat-layer/BrowserChatLayer.vue',
    'apps/desktop/src/renderer/components/chat/FloatingChatChrome.vue',
    'apps/desktop/src/renderer/components/chat/ConversationPane.vue',
    'apps/desktop/src/renderer/features/SessionTitleMenu.vue',
  ])('%s uses only CSS variables that are defined, so no surface silently loses its color', (path) => {
    expect(undefinedTokens(path)).toEqual([]);
  });

  it('drops the outline gutter inside the floating chat card while keeping it in the full chat', () => {
    const source = read('apps/desktop/src/renderer/components/chat/ConversationPane.vue');
    expect(source).toMatch(/\.con\s*\{[^}]*--transcript-gutter:\s*36px;/);
    expect(source).toMatch(/\.con\.floating\s*\{[^}]*--transcript-gutter:\s*0px;/);
  });

  it('aligns the work pills with the 16px composer input inset instead of the 32px bordered-card inset', () => {
    const source = read('apps/desktop/src/renderer/components/chat/ConversationPane.vue');
    expect(source).toMatch(/\.con\.floating\s+:deep\(\.dock-workbar\)\s*\{[^}]*padding-left:\s*var\(--space-4\);[^}]*padding-right:\s*var\(--space-4\);/);
  });

  it('elevates the floating card with the xl shadow over browser pages', () => {
    const source = read('apps/desktop/src/renderer/components/chat/ConversationPane.vue');
    expect(source).toMatch(/\.con\.floating\s*\{[^}]*box-shadow:\s*var\(--shadow-xl\);/);
  });
});
