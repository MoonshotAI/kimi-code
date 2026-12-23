import { describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref } from 'vue';
import { useMinimizeWhileAnnotating } from '../../src/renderer/composables/useMinimizeWhileAnnotating';

function setup(initiallyMinimized = false, enabled = true) {
  const annotating = ref(false);
  const minimized = ref(initiallyMinimized);
  const minimize = vi.fn(() => { minimized.value = true; });
  const restore = vi.fn(() => { minimized.value = false; });
  const scope = effectScope();
  scope.run(() => useMinimizeWhileAnnotating({ annotating, enabled: () => enabled, minimized: () => minimized.value, minimize, restore }));
  return { annotating, minimized, minimize, restore, scope };
}

describe('floating chat card while annotating the page', () => {
  it('minimizes when annotating starts and comes back when it ends', async () => {
    const t = setup();
    t.annotating.value = true;
    await nextTick();
    expect(t.minimize).toHaveBeenCalledTimes(1);
    t.annotating.value = false;
    await nextTick();
    expect(t.restore).toHaveBeenCalledTimes(1);
    expect(t.minimized.value).toBe(false);
    t.scope.stop();
  });

  it('leaves a card the user had already minimized as it is', async () => {
    const t = setup(true);
    t.annotating.value = true;
    await nextTick();
    t.annotating.value = false;
    await nextTick();
    expect(t.minimize).not.toHaveBeenCalled();
    expect(t.restore).not.toHaveBeenCalled();
    expect(t.minimized.value).toBe(true);
    t.scope.stop();
  });

  it('does not reopen a card the user restored by hand while annotating', async () => {
    const t = setup();
    t.annotating.value = true;
    await nextTick();
    t.minimized.value = false;
    t.annotating.value = false;
    await nextTick();
    expect(t.restore).not.toHaveBeenCalled();
    t.scope.stop();
  });

  it('does nothing without the browser chat layer', async () => {
    const t = setup(false, false);
    t.annotating.value = true;
    await nextTick();
    expect(t.minimize).not.toHaveBeenCalled();
    t.scope.stop();
  });
});
