// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import shellSource from '../../src/renderer/components/mobile/MobileAppShell.vue?raw';

describe('mobile running Send visibility', () => {
  let host: HTMLDivElement;
  let styleEl: HTMLStyleElement;

  afterEach(() => {
    styleEl.remove();
    host.remove();
  });

  function mountComposerDom(withMedia: boolean, textEmpty: boolean): { send: HTMLElement; stop: HTMLElement } {
    const blocks = [...shellSource.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)]
      .map((match) => match[1] ?? '')
      .filter((css) => css.includes('data-empty'));
    styleEl = document.createElement('style');
    styleEl.textContent = `.send, .stop { display: block; }\n${blocks.join('\n')}`;
    document.head.append(styleEl);
    host = document.createElement('div');
    host.innerHTML = `<div class="app mobile"><section class="con mobile"><div class="composer-card${withMedia ? ' has-media' : ''}"><div class="ph" data-empty="${String(textEmpty)}"></div><div class="stop"></div><div class="send"></div></div></section></div>`;
    document.body.append(host);
    const send = host.querySelector<HTMLElement>('.send')!;
    const stop = host.querySelector<HTMLElement>('.stop')!;
    return { send, stop };
  }

  it('shows Send and hides Stop for a media-only draft while the agent is running', () => {
    const { send, stop } = mountComposerDom(true, true);
    expect([getComputedStyle(send).display, getComputedStyle(stop).display]).toEqual(['block', 'none']);
  });

  it('shows Stop for an empty draft while the agent is running', () => {
    const { send, stop } = mountComposerDom(false, true);
    expect([getComputedStyle(send).display, getComputedStyle(stop).display]).toEqual(['none', 'block']);
  });
});
