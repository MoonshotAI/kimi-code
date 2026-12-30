// @vitest-environment jsdom
import { effectScope, nextTick, ref, type EffectScope } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  phoneArrivedFromList,
  phoneLeaveToList,
  phoneStepBack,
  phoneStepsSettled,
  useBackStep,
  usePhoneSteps,
  type PhonePanelPlace,
} from '../../../src/renderer/client/composables/phoneSteps';

let scope: EffectScope;
const active = ref(true);
const sessionId = ref<string | undefined>('s1');
const place = ref<PhonePanelPlace | undefined>({});

const subs: PhonePanelPlace = { tab: 'project-threads' };
const thread = (threadId: string): PhonePanelPlace => ({ ...subs, threadId });
const file: PhonePanelPlace = { tab: 'panel-tab-1' };

async function show(next: PhonePanelPlace): Promise<void> {
  place.value = next;
  await phoneStepsSettled();
  await nextTick();
}

async function press(button: () => unknown): Promise<void> {
  const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
  button();
  await popped;
  for (let round = 0; round < 4; round += 1) await nextTick();
}
const back = () => press(() => window.history.back());

beforeEach(() => {
  window.history.replaceState(null, '', '/projects');
  window.history.pushState(null, '', '/sessions/s1');
  active.value = true;
  place.value = {};
  scope = effectScope();
  scope.run(() => usePhoneSteps({ active, sessionId, place, restore: (next) => { place.value = next; } }));
});
afterEach(() => scope.stop());

it('goes back one screen at a time, down to the list', async () => {
  phoneArrivedFromList();
  await show(subs);
  await show(thread('a'));
  await show(file);
  await back();
  expect(place.value).toEqual(thread('a'));
  await back();
  expect(place.value).toEqual(subs);
  await press(phoneStepBack);
  expect(place.value).toEqual({});
  await press(phoneStepBack);
  expect(window.location.pathname).toBe('/projects');
});

it('leaves for the list the chat was opened from, without a page in between', async () => {
  phoneArrivedFromList();
  await show(subs);
  await phoneLeaveToList();
  expect(window.location.pathname).toBe('/projects');
});

it('returns to the chat when a sub-session was opened from there', async () => {
  await show(thread('a'));
  await press(phoneStepBack);
  expect(place.value).toEqual({});
  expect(phoneStepBack()).toBe(false);
});

it('steps back instead of piling up when a screen underneath is shown again', async () => {
  await show(subs);
  await show(thread('a'));
  await show({});
  const { length } = window.history;
  expect(phoneStepBack()).toBe(false);
  await show(subs);
  expect(window.history.length).toBeLessThanOrEqual(length);
});

it('takes Sub-sessions and Details as one screen', async () => {
  await show(subs);
  await show({ tab: 'project-details' });
  await back();
  expect(place.value).toEqual({});
});

it('closes an open dialog first, and keeps it when its question says so', async () => {
  const open = ref(false);
  const leave = vi.fn(() => { open.value = false; });
  scope.run(() => useBackStep(() => open.value, () => leave()));
  await show(subs);
  open.value = true;
  await nextTick();
  leave.mockImplementationOnce(() => undefined);
  await back();
  expect(open.value).toBe(true);
  await back();
  expect(open.value).toBe(false);
  expect(place.value).toEqual(subs);
});

it('leaves the history alone on a computer', async () => {
  active.value = false;
  const { length } = window.history;
  await show(subs);
  await show(thread('a'));
  expect(window.history.length).toBe(length);
  expect(phoneStepBack()).toBe(false);
});
