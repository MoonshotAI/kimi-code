// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import shellSource from '../../src/renderer/components/mobile/MobileAppShell.vue?raw';

const BASE_CSS = `
.mention-pill { max-width: none; min-width: auto; }
.tl-name { flex-shrink: 0; min-width: auto; max-width: none; overflow: visible; text-overflow: clip; white-space: normal; }
.context-cue-row .tl-lead .ui-badge { display: inline-flex; flex-shrink: 0; min-width: auto; overflow: visible; text-overflow: clip; }
.q-imgs { flex-wrap: nowrap; max-width: none; }
.q-file { max-width: 160px; min-width: auto; }
.q-file-name { min-width: auto; overflow: visible; text-overflow: clip; white-space: normal; }
.tp-title { flex-shrink: 0; min-width: auto; overflow: visible; text-overflow: clip; white-space: normal; }
.ed-path { display: block; flex-grow: 0; flex-shrink: 0; }
.ed-dir { min-width: auto; overflow: visible; }
.ed-dir-text { min-width: auto; overflow: visible; text-overflow: clip; white-space: normal; }
.ed-dir-sep { flex-shrink: 1; }
.ed-file { max-width: none; }
.ed-file-name { min-width: auto; overflow: visible; text-overflow: clip; white-space: normal; }
`;

const BODY = `
<div class="u-bub"><span class="mention-pill mention-file"><span class="mention-pill-name">很长中文引用文件名</span></span><span class="mention-pill link-pill link-pill"><span class="mention-pill-name">链接</span></span></div>
<div class="tool-line"><div class="tl-head"><span class="tl-lead"><span class="tl-name">mcp__long_name</span></span></div></div>
<div class="context-cue-row tool-line"><div class="tl-head"><span class="tl-lead"><span class="ui-badge">很长上下文名字</span></span></div></div>
<div class="q-bub u-bub"><div class="q-imgs"><span class="q-file"><svg></svg><span class="q-file-name">很长排队文件名</span></span></div></div>
<div class="tp"><div class="tp-head"><span class="tp-titles"><span class="tp-title">很长面板标题</span></span><button class="ui-icon-button"></button></div></div>
<div class="tp"><div class="tp-head"><span class="tp-titles"><span class="ed-path"><span class="ed-dir"><span class="ed-dir-text">/very/long/dir</span><span class="ed-dir-sep">/</span></span><button class="ed-file"><span class="ed-file-name">file.md</span></button></span></span></div></div>
`;

describe('mobile stream overflow rules', () => {
  let host: HTMLDivElement | undefined;
  let styleEl: HTMLStyleElement | undefined;

  afterEach(() => {
    styleEl?.remove();
    host?.remove();
  });

  function mount(): { mobile: HTMLElement; plain: HTMLElement } {
    const css = [...shellSource.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1] ?? '').join('\n');
    styleEl = document.createElement('style');
    styleEl.textContent = `${BASE_CSS}\n${css}`;
    document.head.append(styleEl);
    host = document.createElement('div');
    host.innerHTML = `<div class="app mobile">${BODY}</div><div class="app">${BODY}</div>`;
    document.body.append(host);
    const mobile = host.querySelector<HTMLElement>('.app.mobile');
    const plain = host.querySelector<HTMLElement>('.app:not(.mobile)');
    if (!mobile || !plain) throw new Error('Expected both roots');
    return { mobile, plain };
  }

  function one(root: HTMLElement, selector: string): HTMLElement {
    const el = root.querySelector<HTMLElement>(selector);
    if (!el) throw new Error(`Expected ${selector}`);
    return el;
  }

  it('caps file mention pills in mobile user bubbles to the bubble width and leaves link pills alone', () => {
    const { mobile, plain } = mount();
    expect([
      getComputedStyle(one(mobile, '.mention-pill')).maxWidth,
      getComputedStyle(one(mobile, '.mention-pill')).minWidth,
    ]).toEqual(['100%', '0']);
    expect(getComputedStyle(one(mobile, '.link-pill')).maxWidth).toBe('none');
    expect(getComputedStyle(one(plain, '.mention-pill')).maxWidth).toBe('none');
  });

  it('caps long tool header names at half the lead width with ellipsis while keeping short names whole', () => {
    const { mobile, plain } = mount();
    const cs = getComputedStyle(one(mobile, '.tl-name'));
    expect([cs.flexShrink, cs.minWidth, cs.maxWidth, cs.overflowX, cs.textOverflow, cs.whiteSpace]).toEqual(['0', '0', '50%', 'hidden', 'ellipsis', 'nowrap']);
    expect(getComputedStyle(one(plain, '.tl-name')).maxWidth).toBe('none');
  });

  it('constrains context cue badges so they ellipsize instead of pushing the chevron out', () => {
    const { mobile, plain } = mount();
    const cs = getComputedStyle(one(mobile, '.ui-badge'));
    expect([cs.display, cs.flexShrink, cs.minWidth, cs.overflowX, cs.textOverflow]).toEqual(['block', '1', '0', 'hidden', 'ellipsis']);
    expect(getComputedStyle(one(plain, '.ui-badge')).display).toBe('inline-flex');
  });

  it('wraps queued file chips and ellipsizes the filename text inside each chip', () => {
    const { mobile, plain } = mount();
    expect([
      getComputedStyle(one(mobile, '.q-imgs')).flexWrap,
      getComputedStyle(one(mobile, '.q-imgs')).maxWidth,
    ]).toEqual(['wrap', '100%']);
    expect(getComputedStyle(one(mobile, '.q-file')).maxWidth).toBe('100%');
    const label = getComputedStyle(one(mobile, '.q-file-name'));
    expect([label.minWidth, label.overflowX, label.textOverflow, label.whiteSpace]).toEqual(['0', 'hidden', 'ellipsis', 'nowrap']);
    expect(getComputedStyle(one(plain, '.q-imgs')).flexWrap).toBe('nowrap');
  });

  it('lets ToolPanel titles shrink so they do not cover the copy button', () => {
    const { mobile, plain } = mount();
    const cs = getComputedStyle(one(mobile, '.tp-title'));
    expect([cs.flexShrink, cs.minWidth, cs.textOverflow, cs.overflowX]).toEqual(['1', '0', 'ellipsis', 'hidden']);
    expect(getComputedStyle(one(plain, '.tp-title')).flexShrink).toBe('0');
  });

  it('ellipsizes the directory part on mobile Edit headers while keeping the filename visible', () => {
    const { mobile, plain } = mount();
    expect([getComputedStyle(one(mobile, '.ed-path')).display, getComputedStyle(one(mobile, '.ed-path')).flexGrow]).toEqual(['flex', '1']);
    const dir = getComputedStyle(one(mobile, '.ed-dir'));
    expect([dir.flexShrink, dir.minWidth]).toEqual(['1', '0']);
    const dirText = getComputedStyle(one(mobile, '.ed-dir-text'));
    expect([dirText.textOverflow, dirText.overflowX, dirText.whiteSpace]).toEqual(['ellipsis', 'hidden', 'nowrap']);
    expect(getComputedStyle(one(mobile, '.ed-dir-sep')).flexShrink).toBe('0');
    const fileName = getComputedStyle(one(mobile, '.ed-file-name'));
    expect([fileName.textOverflow, fileName.overflowX]).toEqual(['ellipsis', 'hidden']);
    expect(getComputedStyle(one(plain, '.ed-path')).display).toBe('block');
  });
});
