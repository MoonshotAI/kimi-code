// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import ThinkingBlock from '../../../src/renderer/features/chat/ThinkingBlock.vue';
import WorkingIndicator from '../../../src/renderer/features/chat/WorkingIndicator.vue';
import { cleanup, render } from './helpers/dom';

describe('ThinkingBlock titles and leading icon', () => {
  afterEach(() => {
    cleanup();
  });

  it('shows 思考过程 for settled top-level thinking with a trailing chevron and no leading icon', () => {
    const { host } = render(ThinkingBlock, () => ({ text: 'thinking body', streaming: false }), { locale: 'zh' });
    expect(host.querySelector('.think-title')?.textContent).toBe('思考过程');
    expect(host.querySelector('.think')?.classList.contains('no-icon')).toBe(true);
    expect(host.querySelector('.think-ic')).toBeNull();
    expect(host.querySelector('.think-slot')).toBeNull();
    expect(host.querySelector('.think-title + .think-car--trail')).toBeTruthy();
  });

  it('labels streaming top-level thinking 思考中… without a leading icon', () => {
    const { host } = render(ThinkingBlock, () => ({ text: 'streaming', streaming: true }), { locale: 'zh' });
    expect(host.querySelector('.think-title')?.textContent).toBe('思考中…');
    expect(host.querySelector('.think-ic')).toBeNull();
    expect(host.querySelector('.think-slot')).toBeNull();
    expect(host.querySelector('.think')?.classList.contains('no-icon')).toBe(true);
  });

  it('sweeps the row text only while thinking streams', () => {
    const streaming = render(ThinkingBlock, () => ({ text: 'streaming', streaming: true }), { locale: 'zh' });
    const settled = render(ThinkingBlock, () => ({ text: 'done', streaming: false }), { locale: 'zh' });
    expect(streaming.host.querySelector('.think-title')?.classList.contains('tool-shimmer-text')).toBe(true);
    expect(settled.host.querySelector('.think-title')?.classList.contains('tool-shimmer-text')).toBe(false);
  });

  it('keeps the leading icon slot and no trailing chevron for thinking nested in a tool group', () => {
    const { host } = render(ThinkingBlock, () => ({ text: '**some summary** first sentence', streaming: false, nested: true }), { locale: 'zh' });
    expect(host.querySelector('.think-title')?.textContent).toBe('思考过程');
    expect(host.querySelector('.think-slot .think-ic')).toBeTruthy();
    expect(host.querySelector('.think-slot .think-car--lead')).toBeTruthy();
    expect(host.querySelector('.think-car--trail')).toBeNull();
    expect(host.querySelector('.think')?.classList.contains('no-icon')).toBe(false);
  });

  it('uses English Thinking title for both top-level and nested thinking in English', () => {
    const top = render(ThinkingBlock, () => ({ text: 'text', streaming: false }), { locale: 'en' });
    const nested = render(ThinkingBlock, () => ({ text: 'text', streaming: false, nested: true }), { locale: 'en' });
    expect(top.host.querySelector('.think-title')?.textContent).toBe('Thinking');
    expect(nested.host.querySelector('.think-title')?.textContent).toBe('Thinking');
  });
});

describe('WorkingIndicator accessible label', () => {
  afterEach(() => {
    cleanup();
  });

  it('exposes a stable aria-label while hiding ticking visual detail from live regions', () => {
    const { host } = render(WorkingIndicator, () => ({
      label: 'Working',
      labelDetail: '12s',
      ariaLabel: 'Working',
    }), { locale: 'en' });
    const root = host.querySelector<HTMLElement>('.working-indicator')!;
    expect(root.getAttribute('aria-label')).toBe('Working');
    const label = root.querySelector<HTMLElement>('.wi-label')!;
    expect(label.getAttribute('aria-hidden')).toBeNull();
    expect(label.querySelector('span[aria-hidden="true"]')?.textContent).toContain('12s');
  });
});
