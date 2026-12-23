import { effectScope, nextTick } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useLayoutTransition } from '../../../src/renderer/client/composables/useLayoutTransition';

let duration: string;

beforeEach(() => {
  vi.useFakeTimers();
  duration = '0.26s';
  vi.stubGlobal('getComputedStyle', () => ({ transitionDuration: duration }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup() {
  const scope = effectScope();
  const transition = scope.run(() => useLayoutTransition())!;
  return { scope, transition };
}

function transitionEnd(target: object, propertyName: string): TransitionEvent {
  return { target, propertyName } as unknown as TransitionEvent;
}

it('reports motion from the start until the target property finishes its transition', async () => {
  const { scope, transition } = setup();
  const element = {} as Element;
  void transition.start(() => element, 'width');
  expect(transition.moving.value).toBe(true);
  await nextTick();
  transition.onTransitionEnd(transitionEnd({}, 'width'));
  transition.onTransitionEnd(transitionEnd(element, 'padding-left'));
  expect(transition.moving.value).toBe(true);
  transition.onTransitionEnd(transitionEnd(element, 'width'));
  expect(transition.moving.value).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
  scope.stop();
});

it('finishes on its own when the transition end never arrives', async () => {
  const { scope, transition } = setup();
  void transition.start(() => ({}) as Element, 'height');
  await nextTick();
  await vi.advanceTimersByTimeAsync(300);
  expect(transition.moving.value).toBe(true);
  await vi.advanceTimersByTimeAsync(20);
  expect(transition.moving.value).toBe(false);
  scope.stop();
});

it('lets a newer motion supersede the previous target and deadline', async () => {
  const { scope, transition } = setup();
  const first = {} as Element;
  const second = {} as Element;
  void transition.start(() => first, 'width');
  await nextTick();
  await vi.advanceTimersByTimeAsync(200);
  void transition.start(() => second, 'width');
  await nextTick();
  transition.onTransitionEnd(transitionEnd(first, 'width'));
  await vi.advanceTimersByTimeAsync(200);
  expect(transition.moving.value).toBe(true);
  transition.onTransitionEnd(transitionEnd(second, 'width'));
  expect(transition.moving.value).toBe(false);
  scope.stop();
});

it('stops an in-flight motion immediately when finished early', async () => {
  const { scope, transition } = setup();
  const element = {} as Element;
  void transition.start(() => element, 'width');
  transition.finish();
  await nextTick();
  expect(transition.moving.value).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
  void transition.start(() => element, 'width');
  await nextTick();
  transition.finish();
  expect(transition.moving.value).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
  scope.stop();
});

it('does not report motion when transitions are disabled or the element is gone', async () => {
  const { scope, transition } = setup();
  duration = '0.001ms';
  void transition.start(() => ({}) as Element, 'width');
  await nextTick();
  expect(transition.moving.value).toBe(false);
  duration = '0.26s';
  void transition.start(() => null, 'width');
  await nextTick();
  expect(transition.moving.value).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
  scope.stop();
});

it('uses the longest listed duration and clears its deadline on dispose', async () => {
  const { scope, transition } = setup();
  duration = '0.1s, 400ms';
  void transition.start(() => ({}) as Element, 'width');
  await nextTick();
  await vi.advanceTimersByTimeAsync(300);
  expect(transition.moving.value).toBe(true);
  scope.stop();
  expect(vi.getTimerCount()).toBe(0);
});
