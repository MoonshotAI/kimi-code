import { afterEach, assert, beforeEach, expect, it, vi } from 'vitest';

import { FakeModelClosedError, WaitTimeoutError } from '#/errors';
import { createFakeModel, type FakeModel } from '#/model/fake-model';
import { after, held, say } from '#/model/steps';

let model: FakeModel;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  model = createFakeModel();
});

afterEach(async () => {
  vi.useRealTimers();
  await model.close();
});

function send(text: string, headers: Record<string, string> = {}, signal?: AbortSignal) {
  return model.fetch('http://testkit.invalid/v1/chat/completions', {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({
      model: 'testkit-model', stream: true, prompt_cache_key: text, messages: [{ role: 'user', content: text }],
      tools: [{ type: 'function', function: { name: 'Bash', parameters: { type: 'object' } } }],
    }),
  });
}

function waitForList() {
  return model.hold('list').reached({ timeoutMs: 20_000 }).catch((error: unknown) => error);
}

it('keeps a timed-out wait failed when its own request arrives during teardown', async () => {
  model.script(held('list', say(['Listing ', 'done']), 1));
  model.scriptFor('other', say('unrelated'));
  const wait = waitForList();
  await (await send('other')).text();
  await vi.advanceTimersByTimeAsync(20_000);
  const error = await wait;
  assert.instanceOf(error, WaitTimeoutError);
  expect(error).toMatchObject({ message: 'Timed out after 20000 ms waiting for a request to reach hold "list"' });
  expect(model.holdTimeout(new WaitTimeoutError(error.message))).toBeUndefined();
  expect(model.holdTimeout(error)).toEqual({
    name: 'list', beforeUnit: 1, waitStartedAt: 0, timeoutMs: 20_000, timedOutAt: 20_000,
  });
  await vi.advanceTimersByTimeAsync(1968);
  const response = await send('go');
  const request = await model.hold('list').reached();
  expect(request.index).toBe(1);
  expect(model.holdTimeout(error)).toMatchObject({ requestIndex: 1, reachedAt: 21_968 });
  expect(await wait).toBe(error);
  expect(model.hold('list').isSettled).toBe(false);
  model.hold('list').release();
  await response.text();
  model.verify();
});

it('identifies the late subagent request even after the main lane sends another request', async () => {
  model.script(say('started'), say('continued'));
  model.lane('subagent').script(held('list', say('42 files')));
  const wait = waitForList();
  await (await send('start')).text();
  await vi.advanceTimersByTimeAsync(20_001);
  const error = await wait;
  assert.instanceOf(error, WaitTimeoutError);

  const controller = new AbortController();
  const headers = { 'X-Msh-Client-Metadata': JSON.stringify({ agent_role: 'subagent' }) };
  const response = send('count', headers, controller.signal).catch((reason: unknown) => reason);
  await vi.advanceTimersByTimeAsync(1);
  const request = model.request(1);
  expect(request.state).toBe('held');
  await (await send('continue')).text();
  controller.abort();
  expect(await response).toBe(controller.signal.reason);
  await vi.advanceTimersByTimeAsync(1);

  expect(request.state).toBe('aborted');
  expect(model.requests().map(item => item.lane)).toEqual(['main', 'subagent', 'main']);
  expect(model.holdTimeout(error)).toMatchObject({ requestIndex: 1, beforeUnit: 0, timedOutAt: 20_000, reachedAt: 20_001 });
  model.verify();
});

it('separates a request received before timeout from the later stream pause', async () => {
  model.script(held('list', after(21_000, say(['Listing ', 'done'])), 1));
  const wait = waitForList();
  const response = send('go');
  await model.waitForRequest(0);
  await vi.advanceTimersByTimeAsync(20_000);
  const error = await wait;
  expect(model.holdTimeout(error)).toMatchObject({ requestIndex: 0, timedOutAt: 20_000 });
  expect(model.holdTimeout(error)?.reachedAt).toBeUndefined();
  expect(model.request(0).receivedAt).toBe(0);
  await vi.advanceTimersByTimeAsync(1000);
  expect(model.holdTimeout(error)?.reachedAt).toBe(21_000);
  model.hold('list').release();
  await (await response).text();
  model.verify();
});

it('does not mix concurrent waits, caught errors or cancellation with a timeout', async () => {
  const first = waitForList();
  await vi.advanceTimersByTimeAsync(1);
  const second = waitForList();
  await vi.advanceTimersByTimeAsync(20_000);
  const firstError = await first;
  const secondError = await second;
  expect(model.holdTimeout(firstError)?.timedOutAt).toBe(20_000);
  expect(model.holdTimeout(secondError)?.timedOutAt).toBe(20_001);
  const another = createFakeModel();
  expect(another.holdTimeout(firstError)).toBeUndefined();
  await another.close();
  const third = waitForList();
  await model.close();
  expect(await third).toBeInstanceOf(FakeModelClosedError);
  expect(model.holdTimeout(await third)).toBeUndefined();
  model.verify();
});
