// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import chatPane from '../../../src/renderer/features/chat/ChatPane.vue?raw';
import disclosure from '../../../src/renderer/features/chat/tool-calls/ToolDisclosure.vue?raw';
import composer from '../../../src/renderer/features/composer/Composer.vue?raw';
import composerToolbar from '../../../src/renderer/features/composer/ComposerToolbar.vue?raw';

const styles = document.createElement('style');

beforeAll(() => {
  styles.textContent = [chatPane, disclosure, composer, composerToolbar]
    .flatMap(source => Array.from(source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g), match => match[1]))
    .join('\n');
  document.head.append(styles);
});

afterAll(() => styles.remove());

describe('narrow conversation layout', () => {
  it.each(['u-text', 'skill-act-args'])('clamping %s does not widen the box whose line count determines the clamp', (kind) => {
    const bubble = document.createElement('div');
    bubble.className = 'u-bub';
    bubble.style.width = '44px';
    const wrap = document.createElement('div');
    wrap.className = 'u-text-wrap';
    const text = document.createElement('div');
    text.className = kind;
    text.textContent = 'Run the slow build and watch the logs.';
    wrap.append(text);
    bubble.append(wrap);
    document.body.append(bubble);
    try {
      const limits = () => [wrap, text].map(el => {
        const style = getComputedStyle(el);
        return [style.width, style.minWidth, style.maxWidth];
      });
      const expanded = limits();
      wrap.classList.add('is-clamped');
      expect(limits()).toEqual(expanded);
      expect(getComputedStyle(text).overflow).toBe('hidden');
    } finally {
      bubble.remove();
    }
  });

  it('lets trailing actions move to another line while long commands can still shrink', () => {
    const header = document.createElement('div');
    header.className = 'tl-main';
    header.innerHTML = '<span class="tl-lead">Run<button class="tl-car"></button></span><span class="tl-tail"><button>To background</button></span>';
    document.body.append(header);
    try {
      expect(getComputedStyle(header).flexWrap).toBe('wrap');
      const lead = getComputedStyle(header.querySelector('.tl-lead')!);
      expect(lead.flexBasis).not.toBe('auto');
      expect(parseFloat(lead.flexBasis)).toBeGreaterThan(0);
      expect(lead.flexShrink).toBe('1');
      const tail = header.querySelector('.tl-tail')!;
      expect(getComputedStyle(tail).display).not.toBe('none');
      tail.replaceChildren();
      expect(getComputedStyle(tail).display).toBe('none');
    } finally {
      header.remove();
    }
  });

  it('lets narrow composer controls wrap without waiting for the model picker to disappear', () => {
    const toolbar = document.createElement('div');
    toolbar.className = 'toolbar';
    toolbar.innerHTML = '<div class="toolbar-left"></div><div class="toolbar-right"><button class="model-pill icon-only"></button></div>';
    document.body.append(toolbar);
    try {
      const picker = toolbar.querySelector('.model-pill')!;
      const initial = getComputedStyle(toolbar).flexWrap;
      picker.classList.add('model-gone');
      expect(getComputedStyle(toolbar).flexWrap).toBe(initial);
      const narrow = Array.from(styles.sheet!.cssRules)
        .filter((rule): rule is CSSContainerRule => rule.cssText.startsWith('@container'))
        .flatMap(rule => Array.from(rule.cssRules))
        .filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule && rule.selectorText === '.toolbar');
      const active = document.createElement('style');
      active.textContent = narrow.map(rule => rule.cssText).join('\n');
      toolbar.append(active);
      expect(getComputedStyle(toolbar).flexWrap).toBe('wrap');
      picker.classList.remove('model-gone');
      expect(getComputedStyle(toolbar).flexWrap).toBe('wrap');
    } finally {
      toolbar.remove();
    }
  });

  it('truncates forwarded receipt titles inside the title button rather than the label wrapper', () => {
    const turn = document.createElement('div');
    turn.className = 'u-turn';
    turn.innerHTML = '<div class="u-forward"><span class="u-forward-to">已转发给 <button type="button" class="u-forward-name">推送 feat/tower-projects 并等待构建</button></span><span class="u-forward-queue">已排队</span></div>';
    document.body.append(turn);
    try {
      const label = getComputedStyle(turn.querySelector('.u-forward-to')!);
      const name = getComputedStyle(turn.querySelector('.u-forward-name')!);
      expect(label.display).toBe('flex');
      expect(label.minWidth).toBe('0');
      expect(label.textOverflow).not.toBe('ellipsis');
      expect(name.minWidth).toBe('0');
      expect(name.overflow).toBe('hidden');
      expect(name.textOverflow).toBe('ellipsis');
      expect(name.whiteSpace).toBe('nowrap');
      expect(name.textAlign).toBe('left');
    } finally {
      turn.remove();
    }
  });
});
