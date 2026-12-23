// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToString } from 'katex';
import { compileStyle, parse } from 'vue/compiler-sfc';
import { afterEach, beforeEach, expect, it } from 'vitest';
import source from './Markdown.vue?raw';

const markdownTokens = readFileSync(resolve(import.meta.dirname, '../ui/markdown-tokens.css'), 'utf8');

const SCOPE = 'data-v-test';
let style: HTMLStyleElement;

beforeEach(() => {
  const { descriptor } = parse(source);
  style = document.createElement('style');
  style.textContent = descriptor.styles
    .map(block => compileStyle({ source: block.content, filename: 'Markdown.vue', id: SCOPE, scoped: block.scoped }).code)
    .join('\n');
  document.head.append(style);
});

afterEach(() => {
  style.remove();
  document.body.innerHTML = '';
});

function render(html: string): HTMLElement {
  const root = document.createElement('div');
  root.className = 'md';
  root.setAttribute(SCOPE, '');
  root.innerHTML = html;
  document.body.append(root);
  return root;
}

it('caps every code block form at the shared code max height', () => {
  const root = render(`
    <div class="code-block-container"><div class="code-block-shell-content"><pre class="code-pre-fallback"></pre></div></div>
    <div class="code-block-container"><div class="code-block-shell-content"><div class="code-editor-layer"><div class="code-editor-container"></div></div></div></div>
    <div class="diff-wrap" ${SCOPE}><pre class="diff-pre" ${SCOPE}></pre></div>
  `);
  for (const el of root.querySelectorAll<HTMLElement>('.code-block-shell-content, .code-editor-container, .diff-pre')) {
    expect(getComputedStyle(el).maxHeight).toBe('var(--markdown-code-max-height)');
  }
  expect(getComputedStyle(root.querySelector('.code-editor-container')!).height).toBe('auto');
});

it('gives the pending fallback pre the highlighted code metrics', () => {
  const root = render(`<div class="code-block-container"><div class="code-block-shell-content"><pre class="code-pre-fallback"></pre></div></div>`);
  const pre = getComputedStyle(root.querySelector('pre')!);
  expect(pre.paddingTop).toBe('0px');
  expect(pre.paddingBottom).toBe('var(--markdown-code-padding-bottom)');
  expect(pre.fontSize).toBe('var(--markdown-code-font-size)');
  expect(pre.lineHeight).toBe('var(--markdown-code-line-height)');
});

it('hides the native scrollbar on the pending fallback pre so overflowing lines keep its height', () => {
  const root = render(`<div class="code-block-container"><div class="code-block-shell-content"><pre class="code-pre-fallback"></pre></div></div>`);
  expect(getComputedStyle(root.querySelector('pre')!).getPropertyValue('scrollbar-width')).toBe('none');
});

it('centers display math with safe horizontal overflow and trims outer block margins at container edges', () => {
  const displayMath = renderToString(String.raw`\begin{aligned} E &= mc^2 \\ p &= mv \end{aligned}`, { displayMode: true });
  const inlineMath = renderToString('E = mc^2', { displayMode: false });
  const slot = (content: string) => `<div class="node-slot"><div class="node-content">${content}</div></div>`;
  const mathSlot = slot(`<div class="math-block"><div class="math-block__content">${displayMath}</div></div>`);
  const root = render(`
    <div class="markstream-vue markdown-renderer">
      ${mathSlot}
      ${slot(`<p class="paragraph-node">Before <span class="math-inline">${inlineMath}</span> after</p>`)}
      ${mathSlot}
      ${slot(`<ul class="list-node"><li class="list-item"><div class="markstream-vue markdown-renderer">${slot('<p class="paragraph-node">Step</p>')}${mathSlot}${slot('<p class="paragraph-node">Next</p>')}</div></li></ul>`)}
      ${mathSlot}
    </div>
  `);

  const displays = root.querySelectorAll<HTMLElement>('.katex-display');
  expect(displays).toHaveLength(4);

  const [first, middle, nestedMiddle, last] = Array.from(displays);
  for (const el of [first!, middle!, nestedMiddle!, last!]) {
    const displayStyle = getComputedStyle(el);
    expect(displayStyle.display).toBe('block');
    expect(displayStyle.overflowX).toBe('auto');
    expect(displayStyle.overflowY).toBe('hidden');
    expect(displayStyle.textAlign).toBe('center');
    expect(displayStyle.paddingBottom).toBe('var(--markdown-math-display-padding-bottom)');

    const formulaStyle = getComputedStyle(el.querySelector<HTMLElement>(':scope > .katex')!);
    expect(formulaStyle.display).toBe('block');
    expect(formulaStyle.textAlign).toBe('center');
    expect(formulaStyle.width).toBe('max-content');
    expect(formulaStyle.minWidth).toBe('100%');
    expect(formulaStyle.maxWidth).toBe('none');
    expect(formulaStyle.marginLeft).toBe('auto');
    expect(formulaStyle.marginRight).toBe('auto');
  }

  expect(getComputedStyle(first!).marginTop).toBe('0px');
  expect(getComputedStyle(first!).marginBottom).toBe('var(--markdown-math-display-margin-block)');

  expect(getComputedStyle(middle!).marginTop).toBe('var(--markdown-math-display-margin-block)');
  expect(getComputedStyle(middle!).marginBottom).toBe('var(--markdown-math-display-margin-block)');

  expect(getComputedStyle(nestedMiddle!).marginTop).toBe('var(--markdown-math-display-margin-block)');
  expect(getComputedStyle(nestedMiddle!).marginBottom).toBe('var(--markdown-math-display-margin-block)');

  expect(getComputedStyle(last!).marginTop).toBe('var(--markdown-math-display-margin-block)');
  expect(getComputedStyle(last!).marginBottom).toBe('0px');

  const singleRoot = render(`<div class="markstream-vue markdown-renderer">${mathSlot}</div>`);
  const single = singleRoot.querySelector<HTMLElement>('.katex-display')!;
  expect(getComputedStyle(single).marginTop).toBe('0px');
  expect(getComputedStyle(single).marginBottom).toBe('0px');

  expect(getComputedStyle(root.querySelector<HTMLElement>('.math-inline')!).verticalAlign).toBe('baseline');
  expect(markdownTokens).toContain('--markdown-math-display-margin-block:');
});
