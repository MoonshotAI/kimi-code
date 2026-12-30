import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const rendererRoot = resolve(here, '../../../src/renderer');

function sourceOf(relativePath: string): string {
  return readFileSync(resolve(rendererRoot, relativePath), 'utf8');
}

function stylesOf(relativePath: string): string {
  const source = sourceOf(relativePath);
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
  { name: 'tool group / thinking scroll region', css: () => sourceOf('features/chat/scrollFade.css'), selector: '.scroll-fade-region' },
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
    const swarm = sourceOf('features/chat/tool-calls/SwarmTool.vue');
    expect(swarm).toMatch(/<ScrollArea[^>]*\boverscroll="auto"/);
  });
});

describe('chat stream unified hover thin scrollbars', () => {
  const sharedCss = sourceOf('features/chat/chatInnerScrollbars.css');

  it('hides native scrollbars on inner chat scroll regions so overlay thumbs never double', () => {
    expect(declValue(ruleBody(sharedCss, '.chat-scroll :is(.scroll-fade-region, .tp-body.scroll, .op, .bash-cmd, .hl-code, .cp-list, .bsrc-list)'), 'scrollbar-width')).toBe('none');
    expect(declValue(ruleBody(sourceOf('features/chat/scrollFade.css'), '.scroll-fade-region'), 'scrollbar-width')).toBeUndefined();
    expect(declValue(ruleBody(stylesOf('features/chat/tool-calls/BashTool.vue'), '.bash-cmd'), 'scrollbar-width')).toBeUndefined();
  });

  it('installs and disposes the overlay scrollbar manager in ConversationPane', () => {
    const pane = sourceOf('components/chat/ConversationPane.vue');
    expect(pane).toContain("import { installChatInnerScrollbars } from '../../features/chat/chatInnerScrollbars';");
    expect(pane).toContain('watch(panesRef, (el) => {');
    expect(pane).toContain('installChatInnerScrollbars(el)');
    expect(pane).toContain('disposeInnerScrollbars?.();');
  });

  it('styles custom overlay thumbs with outer chat width, border inset and color tokens', () => {
    const thumbBody = ruleBody(sharedCss, '.chat-inner-sb-thumb');
    expect(declValue(thumbBody, 'width')).toBe('var(--space-2)');
    expect(declValue(thumbBody, 'border')).toBe('var(--space-05) solid transparent');
    expect(declValue(thumbBody, 'background-clip')).toBe('padding-box');
    expect(declValue(thumbBody, 'background-color')).toBe('var(--color-chat-scrollbar)');
    const trackVisible = ruleBody(sharedCss, '.chat-inner-sb-track.is-visible');
    expect(declValue(trackVisible, 'opacity')).toBe('1');
    expect(declValue(trackVisible, 'pointer-events')).toBe('auto');
  });

  it('aligns chat markdown overlay scrollbars and ScrollArea thumbs to outer chat colors', () => {
    expect(sharedCss).toContain('background-color: var(--color-chat-scrollbar);');
    expect(sharedCss).toContain('opacity: 0;\n  pointer-events: none;');
    expect(sharedCss).toContain('div.ui-scroll-area .ui-scroll-area__bar .ui-scroll-area__thumb');
  });

  it('hides non-table horizontal markdown bars inside chat and avoids horizontal overlay bars from manager', () => {
    expect(declValue(ruleBody(sharedCss, '.chat-scroll :is(.code-block-container, .diff-wrap, .md-code-scroll-host) > .md-code-scrollbar--horizontal'), 'display')).toBe('none !important');
  });

  it('renders hover actions outside scrolling bodies and styles pure icon buttons without wrapper backdrop', () => {
    const tp = sourceOf('features/chat/tool-calls/ToolPanel.vue');
    expect(tp).toContain('<slot name="hover-actions">');
    for (const rel of ['ReadTool.vue', 'EditTool.vue', 'BashTool.vue']) {
      const src = sourceOf(`features/chat/tool-calls/${rel}`);
      expect(src).not.toContain('createCodeScrollbars');
      expect(src).not.toContain('bash-sec-actions');
    }
    expect(sourceOf('features/chat/tool-calls/ReadTool.vue')).not.toMatch(/<ToolPanel[^>]*>\s*<ToolPanelHoverActions/);
    expect(sourceOf('features/chat/tool-calls/EditTool.vue')).not.toMatch(/<ToolPanel[^>]*>\s*<ToolPanelHoverActions/);

    expect(sourceOf('features/chat/tool-calls/ToolPanelHoverActions.vue')).toContain('right: var(--tp-actions-inset, calc(var(--space-2) - var(--p-hairline)));');
    expect(sourceOf('features/chat/tool-calls/ToolPanelHoverActions.vue')).toContain('top: var(--tp-actions-top, calc(var(--space-2) - var(--p-hairline)));');
    expect(sourceOf('features/chat/tool-calls/BashTool.vue')).toContain('--tp-actions-inset: calc(var(--space-2) - var(--tool-panel-padding-x) - var(--p-hairline));');
    expect(sourceOf('features/chat/chatInnerScrollbars.ts')).not.toContain('marginRight =');

    const tpGlobalCss = sourceOf('features/chat/tool-calls/toolPanel.css');
    expect(tpGlobalCss).toContain('.tp:hover > .tp-hover-actions');
    expect(tpGlobalCss).toContain('.tp.is-inner-sb-hover > .tp-hover-actions');
    expect(tpGlobalCss).toContain('.tp:has(> .tp-hover-actions :focus-visible) > .tp-hover-actions');
    expect(tpGlobalCss).not.toContain('.tp:focus-within > .tp-hover-actions');
    expect(tpGlobalCss).not.toContain('.tool-line:hover .tp-hover-actions');
    expect(tpGlobalCss).not.toContain('clip-path');

    const btnCss = stylesOf('features/chat/tool-calls/ToolPanelHoverActions.vue');
    const wrapRule = ruleBody(btnCss, '.tp-hover-actions');
    expect(declValue(wrapRule, 'background')).toBeUndefined();
    expect(declValue(wrapRule, 'background-color')).toBeUndefined();
    expect(declValue(wrapRule, 'padding-left')).toBeUndefined();
    expect(ruleBody(btnCss, '.tp-hover-actions :deep(.ui-icon-button.ui-icon-button)')).toContain('background-color: var(--color-bg);');
    expect(ruleBody(btnCss, '.tp-hover-actions :deep(.ui-icon-button.ui-icon-button.is-pressed)')).toContain('background-color: var(--color-bg);');
    expect(btnCss).toMatch(/ui-icon-button:hover:not\(:disabled\)[\s\S]*?\{[^}]*background-color:\s*var\(--color-surface\)/);
    expect(btnCss).not.toContain('var(--color-fill-2)');
    expect(sourceOf('features/chat/tool-calls/ToolPanelHoverActions.vue').match(/tooltip-placement="bottom"/g)).toHaveLength(2);
    expect(tpGlobalCss).toMatch(/\.tp:has\(> \.tp-hover-actions\)\s*>\s*\.tp-body\.scroll\s*\{[^}]*margin-right:/);
    expect(tpGlobalCss).toMatch(/\.bash-boxes\s*>\s*\.bash-sec:has\(> \.tp-hover-actions\)\s*>\s*\.tp-body\s*>\s*\.bash-cmd[\s\S]*?\{[^}]*margin-right:/);
    expect(tpGlobalCss).not.toContain('mask-image');
    expect(sourceOf('features/chat/chatInnerScrollbars.ts')).toContain("el.closest<HTMLElement>('.bash-boxes') ?? el.closest<HTMLElement>('.tp')");
  });
});
