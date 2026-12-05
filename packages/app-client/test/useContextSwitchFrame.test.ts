// @vitest-environment jsdom
import { effectScope, ref } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useContextSwitchFrame } from '../src/composables/useContextSwitchFrame';

function contextIdOf(sessionId: string | null, workspaceId: string | null): string | null {
  return sessionId ?? workspaceId;
}

let frames: Map<number, FrameRequestCallback>;
let nextFrameId: number;
let cancelAnimationFrame: ReturnType<typeof vi.fn>;

beforeEach(() => {
  frames = new Map();
  nextFrameId = 0;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    nextFrameId += 1;
    frames.set(nextFrameId, cb);
    return nextFrameId;
  });
  cancelAnimationFrame = vi.fn<(id: number) => void>((id: number) => { frames.delete(id); });
  vi.stubGlobal('cancelAnimationFrame', cancelAnimationFrame);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it('stays true through the first rendered frame and clears on the following frame', () => {
  const scope = effectScope();
  const sessionId = ref<string | null>('a');
  const workspaceId = ref<string | null>('w1');
  const switching = scope.run(() => useContextSwitchFrame(() => contextIdOf(sessionId.value, workspaceId.value)))!;

  expect(switching.value).toBe(false);
  sessionId.value = 'b';
  expect(switching.value).toBe(true);

  sessionId.value = null;
  workspaceId.value = 'w2';
  expect(switching.value).toBe(true);
  expect(cancelAnimationFrame).toHaveBeenCalledWith(1);
  expect(cancelAnimationFrame).toHaveBeenCalledWith(2);
  expect([...frames.keys()]).toEqual([3]);

  frames.get(3)!(0);
  frames.delete(3);
  expect(switching.value).toBe(true);
  expect([...frames.keys()]).toEqual([4]);

  frames.get(4)!(0);
  expect(switching.value).toBe(false);
  scope.stop();
});

it('cancels the nested frame when the scope is disposed after the first frame', () => {
  const scope = effectScope();
  const sessionId = ref<string | undefined>('a');
  const switching = scope.run(() => useContextSwitchFrame(sessionId))!;

  sessionId.value = 'b';
  frames.get(1)!(0);
  frames.delete(1);
  expect(switching.value).toBe(true);
  expect([...frames.keys()]).toEqual([2]);

  scope.stop();
  expect(cancelAnimationFrame).toHaveBeenCalledWith(2);
  expect(frames.size).toBe(0);
});

it('accepts a ref source and cancels a pending frame when the scope is disposed', () => {
  const scope = effectScope();
  const sessionId = ref<string | undefined>('a');
  const switching = scope.run(() => useContextSwitchFrame(sessionId))!;

  sessionId.value = 'b';
  expect(switching.value).toBe(true);
  scope.stop();
  expect(cancelAnimationFrame).toHaveBeenCalledWith(1);
  expect(frames.size).toBe(0);
});
