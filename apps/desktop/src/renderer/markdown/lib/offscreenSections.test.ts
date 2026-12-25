// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createOffscreenSections, MEASURED_SECTION } from './offscreenSections';

let root: HTMLElement;
let width: number;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  root = document.createElement('div');
  width = 600;
  Object.defineProperty(root, 'clientWidth', { get: () => width });
});

afterEach(() => vi.useRealTimers());

function start(texts: (string | null)[]) {
  root.replaceChildren(...texts.map(() => document.createElement('div')));
  const sections = createOffscreenSections(root);
  sections.update(texts);
  return sections;
}

const marked = () => [...root.children].map(child => child.hasAttribute(MEASURED_SECTION));

it('marks every section but the last one after it was laid out in full', () => {
  start(['One', 'Two', 'Three']);
  vi.advanceTimersToNextFrame();
  expect(marked()).toEqual([false, false, false]);
  vi.advanceTimersToNextFrame();
  expect(marked()).toEqual([true, true, false]);
});

it.each(['![a](b.png)', 'An <img src="b.png"> inline', 'A $x$ formula', '```mermaid\ngraph TD\n```'])('leaves out a section whose height can change later: %s', text => {
  start([text, 'Two', null, 'Three']);
  vi.runAllTimers();
  expect(marked()).toEqual([false, true, false, false]);
});

it('measures again when the width changes', () => {
  const sections = start(['One', 'Two']);
  vi.runAllTimers();
  sections.resize();
  expect(marked()).toEqual([true, false]);
  width = 400;
  sections.resize();
  expect(marked()).toEqual([false, false]);
  vi.runAllTimers();
  expect(marked()).toEqual([true, false]);
});

it('removes every mark when the reply ends', () => {
  const sections = start(['One', 'Two']);
  vi.runAllTimers();
  sections.update([]);
  vi.runAllTimers();
  expect(marked()).toEqual([false, false]);
});
