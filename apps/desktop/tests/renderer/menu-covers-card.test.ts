// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref } from 'vue';
import { openMenuCount } from '@moonshot-ai/app-ui';
import { registerMenuSurface } from '../../../../packages/app-ui/src/composables/menuStack';
import { boxesOverlap, menuCoversCard, useMenuCoversCard } from '../../src/renderer/composables/useMenuCoversCard';

const card = { left: 600, top: 300, width: 400, height: 500 };

function surface(left: number, top: number, width: number, height: number): HTMLElement {
  const el = document.createElement('div');
  el.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) });
  return el;
}

let frames: Array<() => void> = [];

beforeEach(() => {
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb));
  vi.stubGlobal('cancelAnimationFrame', () => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  openMenuCount.value = 0;
});

function runFrame(): void {
  const pending = frames;
  frames = [];
  for (const cb of pending) cb();
}

describe('menu over the floating chat card', () => {
  it('counts only real overlap', () => {
    expect(boxesOverlap(card, { left: 1000, top: 300, width: 50, height: 50 })).toBe(false);
    expect(boxesOverlap(card, { left: 990, top: 790, width: 50, height: 50 })).toBe(true);
    expect(boxesOverlap(card, { left: 700, top: 400, width: 0, height: 50 })).toBe(false);
    expect(menuCoversCard(null, [surface(700, 400, 50, 50)])).toBe(false);
    expect(menuCoversCard(card, [{ contains: () => false }, surface(10, 10, 50, 50)])).toBe(false);
  });

  it('hands the card over only while an open menu overlaps it, following the menu as it moves', async () => {
    const covers = ref(false);
    const scope = effectScope();
    scope.run(() => useMenuCoversCard(() => card, covers));
    const far = surface(10, 10, 200, 200);
    const release = registerMenuSurface(far);
    await nextTick();
    expect(covers.value).toBe(false);
    far.getBoundingClientRect = surface(650, 350, 200, 200).getBoundingClientRect;
    runFrame();
    expect(covers.value).toBe(true);
    release();
    await nextTick();
    expect(covers.value).toBe(false);
    scope.stop();
  });
});
