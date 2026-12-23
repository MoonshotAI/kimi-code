// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';

vi.mock('../../../src/renderer/markdown', async () => {
  const vue = await import('vue');
  return {
    Markdown: vue.defineComponent({
      name: 'Markdown',
      props: ['text'],
      setup: (props) => () => vue.h('div', { class: 'msg' }, String(props.text ?? '')),
    }),
    createHistoryImageCache: () => ({}),
    HistoryImageCacheKey: Symbol('historyImageCache'),
  };
});

import TurnFold from '../../../src/renderer/features/chat/TurnFold.vue';
import type { AssistantRenderBlock } from '../../../src/renderer/features/chatTurnRendering';
import { cleanup, render } from './helpers/dom';

const items: AssistantRenderBlock[] = [
  { kind: 'thinking', thinking: 'checking the workspace', durationMs: 1000, sourceIndex: 0 },
];

function mountFold() {
  const live = ref(true);
  const parked = ref(false);
  const { host } = render(TurnFold, () => ({
    items,
    live: live.value,
    parked: parked.value,
  }));
  return { host, live, parked };
}

function foldOpen(host: HTMLElement): boolean {
  return host.querySelector('.turn-fold')?.classList.contains('open') === true;
}

describe('TurnFold live interaction state', () => {
  afterEach(() => cleanup());

  it('keeps a turn expanded while it waits for approval and stays expanded after approval', async () => {
    const { host, parked } = mountFold();
    await nextTick();
    expect(foldOpen(host)).toBe(true);
    expect(host.querySelector('.tf-head')).toBeNull();

    parked.value = true;
    await nextTick();
    await nextTick();
    expect(foldOpen(host)).toBe(true);
    expect(host.querySelector('.tf-body')?.classList.contains('open')).toBe(true);
    expect(host.querySelector('.tf-head')).toBeNull();

    parked.value = false;
    await nextTick();
    expect(foldOpen(host)).toBe(true);
    expect(host.querySelector('.tf-body')?.classList.contains('open')).toBe(true);
  });

  it('auto-folds once the turn settles after waiting for approval', async () => {
    const { host, live, parked } = mountFold();
    await nextTick();

    parked.value = true;
    await nextTick();
    live.value = false;
    await nextTick();
    await nextTick();

    expect(foldOpen(host)).toBe(false);
    expect(host.querySelector('.tf-body')?.classList.contains('open')).toBe(false);
    expect(host.querySelector('.tf-head')).not.toBeNull();
  });
});
