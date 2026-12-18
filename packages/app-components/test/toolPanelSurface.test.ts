import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));

function ruleBody(rel: string, selector: string): string {
  const sfc = readFileSync(resolve(here, rel), 'utf8');
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(sfc);
  expect(match, `missing rule ${selector} in ${rel}`).not.toBeNull();
  return match![1];
}

function expectOutlined(body: string): void {
  expect(body).toContain('background: transparent;');
  expect(body).toContain('border: var(--p-hairline) solid var(--color-line);');
  expect(body).not.toContain('var(--color-fill-1)');
}

describe('tool panel outlined surface', () => {
  it.each([
    ['../src/chat/tool-calls/ToolPanel.vue', '.tp'],
    ['../src/chat/tool-calls/BashTool.vue', '.bash-boxes'],
    ['../src/chat/tool-calls/McpAuthorizationTool.vue', '.mcp-auth-card'],
    ['../src/chat/tool-calls/SwarmTool.vue', '.sw-wrap'],
    ['../src/chat/tool-calls/SwarmTool.vue', '.sw-fallback'],
    ['../src/chat/tool-calls/SwarmTool.vue', '.sw-waiting'],
  ])('%s %s uses a transparent fill with a hairline separator border', (rel, selector) => {
    expectOutlined(ruleBody(rel, selector));
  });

  it('keeps nested inner panels borderless so frames never double up', () => {
    const bash = readFileSync(resolve(here, '../src/chat/tool-calls/BashTool.vue'), 'utf8');
    const innerBash = /\.bash-boxes > :deep\(\.tp\),\s*\.bash-boxes > :deep\(\.tp\.flush\.compact\)\s*\{([^}]*)\}/.exec(bash)?.[1] ?? '';
    expect(innerBash).toContain('border: none;');
    expect(innerBash).toContain('background: transparent;');

    const browser = readFileSync(resolve(here, '../src/chat/tool-calls/browser/BrowserToolDetails.vue'), 'utf8');
    const innerBrowser = /\.btd :deep\(\.bfold-body > \.tp\),\s*\.btd-raw > \.tp\s*\{([^}]*)\}/.exec(browser)?.[1] ?? '';
    expect(innerBrowser).toContain('border: none;');
    expect(innerBrowser).toContain('background: transparent;');
  });
});
