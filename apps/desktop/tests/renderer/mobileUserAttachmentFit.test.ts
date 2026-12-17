// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import shellSource from '../../src/renderer/components/mobile/MobileAppShell.vue?raw';

describe('mobile user attachment fit', () => {
  let host: HTMLDivElement | undefined;
  let styleEl: HTMLStyleElement | undefined;

  afterEach(() => {
    styleEl?.remove();
    host?.remove();
  });

  function mountAttachments(): { mobileList: HTMLElement; mobileInline: HTMLElement; desktopList: HTMLElement } {
    const css = [...shellSource.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((match) => match[1] ?? '').join('\n');
    styleEl = document.createElement('style');
    styleEl.textContent = `.attachment-pill { max-width: none; min-width: auto; }\n${css}`;
    document.head.append(styleEl);
    host = document.createElement('div');
    const bubble = `<div class="u-bub"><div class="u-atts"><span class="attachment-pill attachment-file"><span class="attachment-pill-name">这是一个特别特别长的中文附件文件名用来测试窄屏气泡下的省略号显示效果最终版.pdf</span></span></div><div class="u-text"><span class="attachment-pill attachment-file"><span class="attachment-pill-name">这是一个特别特别长的中文附件文件名用来测试窄屏气泡下的省略号显示效果最终版.pdf</span></span></div></div>`;
    host.innerHTML = `<div class="app mobile">${bubble}</div><div class="app">${bubble}</div>`;
    document.body.append(host);
    const listPills = host.querySelectorAll<HTMLElement>('.app.mobile .u-atts .attachment-pill');
    const inlinePills = host.querySelectorAll<HTMLElement>('.app.mobile .u-text .attachment-pill');
    const desktopList = host.querySelector<HTMLElement>('.app:not(.mobile) .u-atts .attachment-pill');
    if (!listPills[0] || !inlinePills[0] || !desktopList) throw new Error('Expected attachment pills to be mounted');
    return { mobileList: listPills[0], mobileInline: inlinePills[0], desktopList };
  }

  it('caps list and inline attachment pills to the user bubble width on mobile', () => {
    const { mobileList, mobileInline } = mountAttachments();
    expect([getComputedStyle(mobileList).maxWidth, getComputedStyle(mobileList).minWidth]).toEqual(['100%', '0']);
    expect([getComputedStyle(mobileInline).maxWidth, getComputedStyle(mobileInline).minWidth]).toEqual(['100%', '0']);
  });

  it('leaves desktop user bubble attachment sizing on the base rules', () => {
    const { desktopList } = mountAttachments();
    expect([getComputedStyle(desktopList).maxWidth, getComputedStyle(desktopList).minWidth]).toEqual(['none', 'auto']);
  });
});
