import { describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';
import type { ScrollSnapshot } from '../../src/renderer/core/lib';

import { keepScrollWhileHidden } from '../../src/renderer/composables/useTranscriptScroll';

const READING: ScrollSnapshot = { mode: 'anchored', anchor: { row: 'turn-12' }, offset: 48 };

describe('keeping the transcript scroll while the floating chat is folded', () => {
  it('puts the transcript back where the reader left it when the card unfolds', async () => {
    const hidden = ref(false);
    const snapshot = vi.fn(() => READING);
    const restore = vi.fn();
    keepScrollWhileHidden(hidden, { snapshot, restore });
    hidden.value = true;
    await nextTick();
    expect(snapshot).toHaveBeenCalledOnce();
    expect(restore).not.toHaveBeenCalled();
    hidden.value = false;
    await nextTick();
    expect(restore.mock.calls).toEqual([[READING]]);
  });

  it('does nothing on unfold when there was no position to keep', async () => {
    const hidden = ref(false);
    const restore = vi.fn();
    keepScrollWhileHidden(hidden, { snapshot: () => null, restore });
    hidden.value = true;
    await nextTick();
    hidden.value = false;
    await nextTick();
    expect(restore).not.toHaveBeenCalled();
  });

  it('reports and accepts the kept position while folded, and applies a position handed in while folded on unfold', async () => {
    const hidden = ref(false);
    const restore = vi.fn();
    const kept = keepScrollWhileHidden(hidden, { snapshot: () => READING, restore });
    hidden.value = true;
    await nextTick();
    expect(kept.snapshot()).toEqual(READING);
    const handedIn: ScrollSnapshot = { mode: 'anchored', anchor: { row: 'turn-3' }, offset: 0 };
    kept.restore(handedIn);
    expect(restore).not.toHaveBeenCalled();
    expect(kept.snapshot()).toEqual(handedIn);
    hidden.value = false;
    await nextTick();
    expect(restore.mock.calls).toEqual([[handedIn]]);
  });
});
