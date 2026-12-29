// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import ThinkingBlock from '../../../src/renderer/features/chat/ThinkingBlock.vue';
import WorkingIndicator from '../../../src/renderer/features/chat/WorkingIndicator.vue';
import { cleanup, render } from './helpers/dom';

describe('ThinkingBlock titles and leading icon', () => {
  afterEach(() => {
    cleanup();
  });

  it('uses 思考过程 and the shared leading icon slot for settled top-level thinking', () => {
    const { host } = render(ThinkingBlock, () => ({ text: 'thinking body', streaming: false }), { locale: 'zh' });
    expect(host.querySelector('.think-title')?.textContent).toBe('思考过程');
    expect(host.querySelector('.think-slot .think-ic')).toBeTruthy();
    expect(host.querySelector('.think-slot .think-car--lead')).toBeTruthy();
  });

  it('labels streaming thinking as 思考中… inside the shared icon slot layout', () => {
    const { host } = render(ThinkingBlock, () => ({ text: 'streaming', streaming: true }), { locale: 'zh' });
    expect(host.querySelector('.think-title')?.textContent).toBe('思考中…');
    expect(host.querySelector('.think-slot .think-ic')).toBeTruthy();
  });

  it('uses the same 思考过程 title and icon slot for thinking nested in a tool group', () => {
    const { host } = render(ThinkingBlock, () => ({ text: '**some summary** first sentence', streaming: false, nested: true }), { locale: 'zh' });
    expect(host.querySelector('.think-title')?.textContent).toBe('思考过程');
    expect(host.querySelector('.think-slot .think-ic')).toBeTruthy();
    expect(host.querySelector('.think-slot .think-car--lead')).toBeTruthy();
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
    expect(root.querySelector('.wi-label')?.getAttribute('aria-hidden')).toBe('true');
    expect(root.querySelector('.wi-label')?.textContent).toContain('12s');
  });
});
