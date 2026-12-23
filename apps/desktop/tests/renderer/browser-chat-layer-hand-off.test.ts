import { describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';
import type { ScrollSnapshot } from '../../src/renderer/core/lib';

import { HAND_BACK_TIMEOUT_MS, useBrowserChatLayerHandOff } from '../../src/renderer/composables/browserChatLayerHandOff';

const LAYER_AT: ScrollSnapshot = { mode: 'anchored', anchor: { row: 'turn-4' }, offset: 12 };
const HOST_AT: ScrollSnapshot = { mode: 'anchored', anchor: { row: 'turn-9' }, offset: 30 };

function setup(initial = false) {
  const yielded = ref(initial);
  const session = ref('session-1');
  const paints: (() => void)[] = [];
  const timers: { run: () => void; ms: number }[] = [];
  const host = { snapshot: vi.fn<() => ScrollSnapshot | null>(() => HOST_AT), restore: vi.fn() };
  const restoreLayerScroll = vi.fn();
  const handOff = useBrowserChatLayerHandOff({
    yielded,
    sessionId: () => session.value,
    hostScroll: () => host,
    restoreLayerScroll,
    afterPaint: (run) => paints.push(run),
    setTimer: (run, ms) => timers.push({ run, ms }),
  });
  const paint = () => paints.splice(0).forEach((run) => run());
  return { yielded, session, host, restoreLayerScroll, handOff, paint, timers };
}

describe('handing the floating chat between the browser layer and the host card', () => {
  it('shows the host card at the layer scroll position before the layer card goes away', async () => {
    const { yielded, host, handOff, paint } = setup();
    handOff.noteLayerScroll('session-1', LAYER_AT);
    yielded.value = true;
    await nextTick();
    expect(handOff.hostCardShown.value).toBe(true);
    await nextTick();
    expect(host.restore.mock.calls).toEqual([[LAYER_AT]]);
    expect(handOff.parked.value).toBe(false);
    paint();
    expect(handOff.parked.value).toBe(true);
  });

  it('does not carry a scroll position from another session into the host card', async () => {
    const { yielded, session, host, handOff, paint } = setup();
    handOff.noteLayerScroll('session-1', LAYER_AT);
    session.value = 'session-2';
    yielded.value = true;
    await nextTick();
    await nextTick();
    paint();
    expect(host.restore).not.toHaveBeenCalled();
    expect(handOff.parked.value).toBe(true);
  });

  it('brings the layer card back at the host scroll position and keeps the host card until the layer has painted', async () => {
    const { yielded, restoreLayerScroll, handOff, paint, timers } = setup(true);
    expect(handOff.parked.value).toBe(true);
    yielded.value = false;
    await nextTick();
    expect(restoreLayerScroll.mock.calls).toEqual([[HOST_AT]]);
    expect(handOff.parked.value).toBe(false);
    expect(handOff.hostCardShown.value).toBe(true);
    handOff.notePresented();
    expect(handOff.hostCardShown.value).toBe(false);
    timers.forEach(({ run }) => run());
    paint();
    expect(handOff.hostCardShown.value).toBe(false);
  });

  it('drops the host card after a timeout when the layer never reports that it painted', async () => {
    const { yielded, handOff, timers } = setup(true);
    yielded.value = false;
    await nextTick();
    expect(timers.map(({ ms }) => ms)).toEqual([HAND_BACK_TIMEOUT_MS]);
    timers[0]!.run();
    expect(handOff.hostCardShown.value).toBe(false);
  });

  it('keeps the host card when the chat yields again before the layer card came back', async () => {
    const { yielded, handOff, paint, timers } = setup(true);
    yielded.value = false;
    await nextTick();
    yielded.value = true;
    await nextTick();
    handOff.notePresented();
    timers.forEach(({ run }) => run());
    expect(handOff.hostCardShown.value).toBe(true);
    await nextTick();
    paint();
    expect(handOff.parked.value).toBe(true);
  });

  it('hides the host card at once when the yield ends before the layer was parked', async () => {
    const { yielded, handOff, timers } = setup();
    yielded.value = true;
    await nextTick();
    yielded.value = false;
    await nextTick();
    expect(handOff.parked.value).toBe(false);
    expect(handOff.hostCardShown.value).toBe(false);
    expect(timers).toHaveLength(0);
  });
});
