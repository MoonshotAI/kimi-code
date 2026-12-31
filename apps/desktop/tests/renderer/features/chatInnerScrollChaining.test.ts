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

describe('chat stream inner scrollbars and panel hover actions', () => {
  const scrollbarCss = sourceOf('features/chat/innerScrollbar.css');
  const panelCss = sourceOf('features/chat/tool-calls/toolPanel.css');
  const scrollers = ':is(.scroll-fade-region, .tp-body.scroll, .tp .op, .tp .hl-code, .cp-list, .bsrc-list)';

  it('draws inner scrollbars with the native scrollbar and no script', () => {
    const bar = ruleBody(scrollbarCss, `${scrollers}::-webkit-scrollbar`);
    expect(declValue(bar, 'width')).toBe('var(--space-2)');
    expect(declValue(bar, 'height')).toBe('var(--space-2)');
    const thumb = ruleBody(scrollbarCss, `${scrollers}::-webkit-scrollbar-thumb`);
    expect(declValue(thumb, 'border')).toBe('var(--space-05) solid transparent');
    expect(scrollbarCss).toContain('background-color: var(--color-chat-scrollbar-hover);');
    expect(sourceOf('components/chat/ConversationPane.vue')).not.toContain('installChatInnerScrollbars');
  });

  it('colors the thumb from a property set on the scroller itself so hover repaints it', () => {
    expect(declValue(ruleBody(scrollbarCss, scrollers), '--inner-scrollbar-thumb')).toBe('transparent');
    expect(declValue(ruleBody(scrollbarCss, `${scrollers}::-webkit-scrollbar-thumb`), 'background-color')).toBe('var(--inner-scrollbar-thumb)');
    expect(scrollbarCss).not.toMatch(/:is\(:hover, :focus-visible\)[^,{]*::-webkit-scrollbar-thumb/);
    expect(scrollbarCss).toContain('--inner-scrollbar-thumb: var(--color-chat-scrollbar);');
  });

  it('shows a group scrollbar only while the pointer is not over a card or thinking block inside it', () => {
    expect(scrollbarCss).toContain('.scroll-fade-region:is(:hover, :focus-visible):not(:has(:is(.tp, .bash-boxes, .scroll-fade-region):hover)) {');
  });

  it('puts the panel scrollbar on the card edge and keeps a strip free for the hover buttons', () => {
    const edge = ruleBody(panelCss, '.tp-body.scroll,\n.tp-body:not(.scroll) > :is(.op, .cp-list)');
    expect(declValue(edge, 'margin-right')).toBe('calc(-1 * var(--tool-panel-padding-x))');
    expect(declValue(ruleBody(panelCss, '.tp-body.scroll'), 'padding-right')).toBe('calc(var(--tp-edge-reserve) - var(--space-2))');
    expect(declValue(ruleBody(panelCss, '.tp:has(> .tp-hover-actions)'), '--tp-edge-reserve')).toBe('calc(var(--tp-actions-edge) + var(--tp-actions-width) + var(--space-2))');
  });

  it('scrolls a panel section both ways in one scroller so the horizontal scrollbar stays in view', () => {
    expect(declValue(ruleBody(stylesOf('features/chat/tool-calls/ToolPanel.vue'), '.tp-body.scroll'), 'overflow')).toBe('auto');
    expect(panelCss).not.toContain('overflow-x');
    const bash = stylesOf('features/chat/tool-calls/BashTool.vue');
    expect(bash).not.toContain('overflow-x');
    expect(declValue(ruleBody(bash, '.bash-boxes.bash-out-nowrap :deep(.op)'), 'width')).toBe('max-content');
    expect(declValue(ruleBody(bash, '.bash-cmd:has(:deep(.hl-code:not(.wrap)))'), 'flex')).toBe('none');
    expect(declValue(ruleBody(bash, '.bash-cmd:has(:deep(.hl-code:not(.wrap)))'), 'padding-right')).toBe('var(--space-2)');
    expect(declValue(ruleBody(bash, '.bash-boxes.bash-out-nowrap :deep(.op)'), 'box-sizing')).toBe('border-box');
  });

  it('fades sideways-scrolled panel content at both edges and keeps the hover button strip clear', () => {
    expect(panelCss).toContain('from { --tp-fade-right: var(--tp-fade-length); }');
    expect(panelCss).toContain('to { --tp-fade-left: var(--space-6); }');
    const fade = panelCss.slice(panelCss.indexOf('@supports (animation-timeline: scroll())'));
    expect(fade).toContain('linear-gradient(to right, transparent, #000 var(--tp-fade-left), #000 calc(100% - var(--tp-fade-strip) - var(--tp-fade-right)), transparent calc(100% - var(--tp-fade-strip)))');
    const base = ruleBody(fade.replace('@supports (animation-timeline: scroll()) {', ''), '.tp-body.scroll');
    expect(declValue(base, '--tp-fade-strip')).toBe('max(0px, calc(var(--tp-edge-reserve) - 2 * var(--space-2)))');
    expect(declValue(base, '--tp-fade-length')).toBe('var(--space-6)');
    const code = ruleBody(fade, '.tp-body.scroll:has(> .hl-code:not(.framed))');
    expect(declValue(code, '--tp-fade-strip')).toBe('0px');
    expect(declValue(code, '--tp-fade-length')).toBe('max(var(--space-6), calc(var(--tp-edge-reserve) - var(--space-2)))');
    expect(fade).toContain('animation-timeline: scroll(self inline), scroll(self inline), scroll(self block);');
    expect(fade).toContain('linear-gradient(var(--tp-gutter-mask), var(--tp-gutter-mask))');
  });

  it('lets code and diff rows fill the card and keeps only their text clear of the hover buttons', () => {
    expect(declValue(ruleBody(panelCss, '.tp-body.scroll:has(> .hl-code:not(.framed))'), 'padding-right')).toBe('calc(var(--tool-panel-padding-x) - var(--space-2))');
    expect(declValue(ruleBody(panelCss, '.tp:has(> .tp-hover-actions) > .tp-body.scroll > .hl-code:not(.framed) .hl-text'), 'padding-right')).toBe('calc(var(--tp-edge-reserve) - var(--tool-panel-padding-x))');
  });

  it('centers the hover buttons on the first text line of each panel', () => {
    const buttons = stylesOf('features/chat/tool-calls/ToolPanelHoverActions.vue');
    expect(declValue(ruleBody(buttons, '.tp-hover-actions'), 'top')).toBe('calc(var(--tp-content-top) + (var(--tool-panel-line-height) - var(--tp-actions-size)) / 2)');
    expect(panelCss).toContain('--tp-content-top: var(--tool-panel-padding-y);');
    const bash = stylesOf('features/chat/tool-calls/BashTool.vue');
    expect(declValue(ruleBody(bash, '.bash-boxes > .tp,\n.bash-boxes > .tp.flush.compact'), '--tp-content-top')).toBe('0px');
    expect(declValue(ruleBody(bash, '.bash-boxes > .tp.flush.compact.has-divider'), '--tp-content-top')).toBe('var(--space-2)');
    expect(declValue(ruleBody(stylesOf('features/chat/tool-calls/EditTool.vue'), '.ed-panel--code-first'), '--tp-content-top')).toBe('calc(var(--tool-panel-padding-y) + var(--space-1))');
  });

  it('reveals the hover buttons of the hovered or keyboard-focused card only, and always on touch', () => {
    expect(panelCss).toContain('.tp:hover > .tp-hover-actions');
    expect(panelCss).toContain('.tp:has(> .tp-hover-actions :focus-visible) > .tp-hover-actions');
    expect(panelCss).not.toContain('.tool-line:hover .tp-hover-actions');
    const buttons = stylesOf('features/chat/tool-calls/ToolPanelHoverActions.vue');
    expect(buttons).toMatch(/@media \(hover: none\), \(pointer: coarse\) \{\s*\.tp-hover-actions \{\s*opacity: 1;/);
    expect(sourceOf('features/chat/tool-calls/ToolPanelHoverActions.vue').match(/tooltip-placement="bottom"/g)).toHaveLength(2);
  });

  it('keeps the markdown code and table scrollbars on the chat colors', () => {
    const markdownCss = sourceOf('features/chat/chatInnerScrollbars.css');
    expect(declValue(ruleBody(markdownCss, '.chat-scroll :is(.code-block-container, .diff-wrap, .md-code-scroll-host) > .md-code-scrollbar--horizontal'), 'display')).toBe('none !important');
    expect(markdownCss).toContain('div.ui-scroll-area .ui-scroll-area__bar .ui-scroll-area__thumb');
  });
});
