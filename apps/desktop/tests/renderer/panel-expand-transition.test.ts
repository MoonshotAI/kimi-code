// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref, type EffectScope } from 'vue';
import { usePanelExpandTransition } from '../../src/renderer/composables/usePanelExpandTransition';

class FakeAnimation extends EventTarget {
  state: 'paused' | 'running' | 'finished' | 'idle' = 'running';
  constructor(readonly keyframes: Keyframe[], readonly timing: KeyframeAnimationOptions) { super(); }
  pause(): void { this.state = 'paused'; }
  play(): void { this.state = 'running'; }
  cancel(): void { this.state = 'idle'; }
  finish(): void { this.state = 'finished'; this.dispatchEvent(new Event('finish')); }
}

let frames: FrameRequestCallback[] = [];
let scope: EffectScope;
let animations: FakeAnimation[];
let width: number;
let element: HTMLElement;
let shell: HTMLElement;
let reducedMotion: boolean;

function runFrame(): void {
  const pending = frames;
  frames = [];
  for (const callback of pending) callback(0);
}

beforeEach(() => {
  frames = [];
  animations = [];
  width = 900;
  reducedMotion = false;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal('matchMedia', () => ({ matches: reducedMotion }));
  element = document.createElement('aside');
  shell = document.createElement('div');
  element.style.setProperty('--duration-slow', '260ms');
  element.getBoundingClientRect = () => ({ width }) as DOMRect;
  element.animate = ((keyframes: Keyframe[], timing: KeyframeAnimationOptions) => {
    const animation = new FakeAnimation(keyframes, timing);
    animations.push(animation);
    return animation;
  }) as unknown as HTMLElement['animate'];
});

afterEach(() => {
  scope.stop();
  vi.unstubAllGlobals();
});

function setup(enabled = true) {
  const expanded = ref(false);
  const onGeometryChange = vi.fn();
  scope = effectScope();
  scope.run(() => usePanelExpandTransition({ expanded, enabled: () => enabled, element: ref(element), shell: ref(shell), onGeometryChange }));
  return { expanded, onGeometryChange };
}

async function toggle(expanded: { value: boolean }, nextWidth: number): Promise<void> {
  expanded.value = !expanded.value;
  width = nextWidth;
  await nextTick();
}

it('grows the panel from its old width to the new one, anchored to the right edge', async () => {
  const { expanded, onGeometryChange } = setup();

  await toggle(expanded, 1400);

  expect(animations).toHaveLength(1);
  expect(animations[0]!.keyframes).toEqual([{ width: '900px' }, { width: '1400px' }]);
  expect(animations[0]!.timing.duration).toBe(260);
  expect(element.style.justifySelf).toBe('end');
  expect(shell.style.width).toBe('100%');
  expect(animations[0]!.state).toBe('paused');

  runFrame();
  runFrame();
  expect(animations[0]!.state).toBe('running');
  expect(onGeometryChange.mock.calls.length).toBeGreaterThanOrEqual(3);

  animations[0]!.finish();
  expect(element.style.justifySelf).toBe('');
  expect(shell.style.width).toBe('');
});

it('starts a reversal from the width reached so far and keeps its own styles', async () => {
  const { expanded } = setup();
  await toggle(expanded, 1400);
  width = 1100;

  await toggle(expanded, 900);

  expect(animations[0]!.state).toBe('idle');
  expect(animations[1]!.keyframes).toEqual([{ width: '1100px' }, { width: '900px' }]);
  expect(element.style.justifySelf).toBe('end');
  expect(shell.style.width).toBe('100%');
  animations[0]!.dispatchEvent(new Event('finish'));
  expect(element.style.justifySelf).toBe('end');
});

it('switches at once when the transition is disabled or motion is reduced', async () => {
  const disabled = setup(false);
  await toggle(disabled.expanded, 1400);
  scope.stop();

  reducedMotion = true;
  const reduced = setup();
  await toggle(reduced.expanded, 900);

  expect(animations).toHaveLength(0);
  expect(element.style.justifySelf).toBe('');
});
