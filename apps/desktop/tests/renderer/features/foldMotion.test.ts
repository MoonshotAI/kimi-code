// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';

import ActivityRun from '../../../src/renderer/features/chat/ActivityRun.vue';
import TurnFold from '../../../src/renderer/features/chat/TurnFold.vue';
import { cleanup, render } from './helpers/dom';

vi.mock('../../../src/renderer/markdown', () => import('./helpers/plainMarkdown'));

const items = [{ kind: 'thinking', thinking: 'Checking the file', durationMs: 1000, sourceIndex: 0 }];

afterEach(cleanup);

it.each([
  { name: 'tool summary', component: ActivityRun, body: '.ar-body', head: '.ar-head' },
  { name: 'turn summary', component: TurnFold, body: '.tf-body', head: '.tf-head' },
])('settles the $name without moving the result, but lets the user toggle it normally', async ({ component, body, head }) => {
  const live = ref(true);
  const { host } = render(component, () => ({ items, live: live.value }));
  const details = () => host.querySelector<HTMLElement>(body)!;
  const button = () => host.querySelector<HTMLButtonElement>(head)!;
  await nextTick();
  expect(details().classList.contains('open')).toBe(true);

  live.value = false;
  await nextTick();
  expect(button().getAttribute('aria-expanded')).toBe('false');
  expect(details().classList.contains('open')).toBe(false);
  expect(getComputedStyle(details()).transition).toBe('none');

  button().click();
  await nextTick();
  expect(button().getAttribute('aria-expanded')).toBe('true');
  expect(details().classList.contains('open')).toBe(true);
  expect(getComputedStyle(details()).transition).not.toBe('none');

  button().click();
  await nextTick();
  expect(button().getAttribute('aria-expanded')).toBe('false');
  expect(getComputedStyle(details()).transition).not.toBe('none');
});
