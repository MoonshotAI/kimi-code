// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import ThinkingBlock from '../../../src/renderer/features/chat/ThinkingBlock.vue';
import WorkingIndicator from '../../../src/renderer/features/chat/WorkingIndicator.vue';
import { cleanup, render } from './helpers/dom';

describe('ThinkingBlock titles and leading icon', () => {
  afterEach(() => {
    cleanup();
  });

  it('shows 思考过程 for settled top-level thinking without a leading icon or its own timer', () => {
    const { host } = render(ThinkingBlock, () => ({ text: 'thinking body', streaming: false }), { locale: 'zh' });
    expect(host.querySelector('.think-title')?.textContent).toBe('思考过程');
    expect(host.querySelector('.think')?.classList.contains('no-icon')).toBe(true);
    expect(host.querySelector('.think-ic')).toBeNull();
    expect(host.querySelector('.think-time')).toBeNull();
  });

  it('keeps the icon while streaming and labels streaming thinking as 思考中…', () => {
    const { host } = render(ThinkingBlock, () => ({ text: 'streaming', streaming: true }), { locale: 'zh' });
    expect(host.querySelector('.think-title')?.textContent).toBe('思考中…');
    expect(host.querySelector('.think-ic')).not.toBeNull();
  });

  it('shows fixed 思考内容 for settled thinking nested in a tool group and keeps its icon slot', () => {
    const { host } = render(ThinkingBlock, () => ({ text: '**some summary** first sentence', streaming: false, nested: true }), { locale: 'zh' });
    expect(host.querySelector('.think-title')?.textContent).toBe('思考内容');
    expect(host.querySelector('.think-slot .think-ic')).not.toBeNull();
    expect(host.querySelector('.think')?.classList.contains('no-icon')).toBe(false);
  });

  it('uses English Thinking title for nested thinking in English', () => {
    const { host } = render(ThinkingBlock, () => ({ text: 'text', streaming: false, nested: true }), { locale: 'en' });
    expect(host.querySelector('.think-title')?.textContent).toBe('Thinking');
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
