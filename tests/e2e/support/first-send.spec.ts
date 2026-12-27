import { expect, test } from '@playwright/test';

import { firstSendOf, FirstSendObserver, SESSION_PATH, type SendEvents } from './first-send';

const text = 'Write a short summary';
const question = { index: 0, laneIndex: 0, lane: 'main', userTextsSinceReply: [text] };

test('preserves the order when the model already received the question before send returned', () => {
  const now = performance.now();
  const observer = new FirstSendObserver(text, now - 22_937);
  observer.returned();
  const result = observer.result({ ...question, receivedAt: now - 75, replyStartedAt: now - 69 });
  expect(result).toMatchObject({ state: 'received', receivedMs: 22_862, replyStartedMs: 22_868 });
  expect(result.returnedMs).toBeGreaterThanOrEqual(22_937);
  expect(JSON.stringify(result)).not.toContain(text);
});

test('stopping an observation cannot attribute another action with identical text to the first send', () => {
  const observer = new FirstSendObserver(text, performance.now());
  observer.close();
  observer.returned();
  expect(observer.result({ ...question, receivedAt: performance.now() })).toMatchObject({ state: 'no-request', returnedMs: undefined });
});

test('a request alone is insufficient when the lane, clock, text or position does not match', () => {
  const start = performance.now();
  for (const fields of [
    { receivedAt: start - 1 }, { index: 1 }, { laneIndex: 1 }, { lane: 'subagent' },
    { userTextsSinceReply: ['different'] }, { userTextsSinceReply: [text, text] },
  ]) {
    const observer = new FirstSendObserver(text, start);
    expect(observer.result({ ...question, receivedAt: start, ...fields })).toMatchObject({ state: 'unmatched' });
  }
});

test('keeps the last observed stage when send fails or a request never arrives', () => {
  const interrupted = new FirstSendObserver(text, performance.now());
  interrupted.readyToSend();
  const result = interrupted.result(undefined);
  expect(result.state).toBe('no-request');
  expect(result.returnedMs).toBeUndefined();
  expect(result.web?.inputReadyMs).toBeGreaterThanOrEqual(0);
  expect(result).not.toHaveProperty('receivedMs');
  const delivered = new FirstSendObserver(text, performance.now() - 500);
  expect(delivered.result({ ...question, receivedAt: performance.now() - 100 })).toMatchObject({ state: 'received', returnedMs: undefined });
});

class PageEvents {
  private readonly listeners: { [K in keyof SendEvents]: Set<(input: SendEvents[K]) => void> } = {
    request: new Set(), response: new Set(),
  };

  on<K extends keyof SendEvents>(name: K, listener: (input: SendEvents[K]) => void): void {
    this.listeners[name].add(listener);
  }

  off<K extends keyof SendEvents>(name: K, listener: (input: SendEvents[K]) => void): void {
    this.listeners[name].delete(listener);
  }

  get pending(): number {
    return Object.values(this.listeners).reduce((total, listeners) => total + listeners.size, 0);
  }

  mainFrame(): object {
    return this;
  }

  send(method: string, path: string, frame: object = this) {
    const request = { method: () => method, url: () => 'http://localhost' + SESSION_PATH + path, frame: () => frame };
    for (const listener of this.listeners.request) listener(request);
    return (status: number) => {
      for (const listener of this.listeners.response) listener({ request: () => request, status: () => status });
    };
  }
}

function tracked() {
  let clock = 100;
  const page = new PageEvents();
  const observer = new FirstSendObserver(text, 0, { now: () => clock, requireEnter: true });
  observer.readyToSend();
  clock = 250;
  observer.pressingEnter(page);
  clock = 260;
  return { page, observer, at: (ms: number) => { clock = ms; } };
}

test('keeps passive observations on the main frame in request order and stops at the next action', () => {
  const { page, observer, at } = tracked();
  page.send('POST', '', {})(500);
  const creation = page.send('POST', '');
  at(400);
  creation(201);
  page.send('POST', '/current/profile')(200);
  at(500);
  const response = page.send('PUT', '/current/prompts/first-id');
  observer.sawMessage();
  at(525);
  observer.returned();
  response(200);
  at(17_849);
  observer.close();
  at(18_000);
  response(404);
  observer.returned();
  observer.sawMessage();
  observer.pressingEnter(page);
  const result = observer.result({ ...question, metadata: { userInputId: 'first-id' }, receivedAt: 17_848, replyStartedAt: 17_854 });
  expect(result).toEqual({
    state: 'received', receivedMs: 17_848, returnedMs: 525,
    web: {
      inputReadyMs: 100, enterMs: 250, echoMs: 500, create: { startMs: 260, responseMs: 400, status: 201 },
      profile: { startMs: 400, responseMs: 400, status: 200 }, submit: { startMs: 500, responseMs: 525, status: 200 },
    },
  });
  expect(page.pending).toBe(0);
  expect(JSON.stringify(result)).not.toContain('first-id');
});

test('does not count a request before Enter or a conflicting session or submission', () => {
  for (const mode of ['early', 'wrong-session', 'duplicate', 'wrong-id']) {
    const { observer, page, at } = tracked();
    if (mode === 'wrong-session') page.send('POST', '/another/profile')(200);
    page.send('PUT', '/current/prompts/first')(200);
    if (mode === 'duplicate') page.send('PUT', '/current/prompts/second')(200);
    at(1000);
    const result = observer.result({
      ...question,
      receivedAt: mode === 'early' ? 99 : 900,
      metadata: mode === 'wrong-id' ? { userInputId: 'other' } : undefined,
    });
    expect(result.state, mode).toBe('unmatched');
    if (mode !== 'early') expect(result.web?.submit).toBeUndefined();
  }
});

test('a failed submit keeps its HTTP status without inventing a receipt', () => {
  const { observer, page } = tracked();
  page.send('PUT', '/current/prompts/failed')(503);
  const result = observer.result(undefined);
  expect(result.state).toBe('no-request');
  expect(result.web?.submit?.status).toBe(503);
  expect(result).not.toHaveProperty('receivedMs');
});

test('only known phases and numeric times cross the shard boundary', () => {
  const value = {
    state: 'received' as const, receivedMs: 25, returnedMs: 31, prompt: 'private prompt',
    web: { inputReadyMs: 10, submit: { startMs: 13, responseMs: 17, status: 200, path: 'private path' } },
  };
  expect(firstSendOf(value)).toEqual({
    state: 'received', receivedMs: 25, returnedMs: 31,
    web: { inputReadyMs: 10, submit: { startMs: 13, responseMs: 17, status: 200 } },
  });
  expect(firstSendOf({ ...value, returnedMs: NaN })).toBeUndefined();
  expect(firstSendOf({ ...value, web: { enterMs: 27 } })).toBeUndefined();
  expect(firstSendOf({ state: 'not-dispatched' })).toEqual({ state: 'not-dispatched' });
  expect(firstSendOf(null)).toBeNull();
  expect(firstSendOf(undefined)).toBeUndefined();
});

test('a later submission cannot remove the evidence from a stopped first prompt', () => {
  const { observer, page, at } = tracked();
  page.send('POST', '')(200);
  page.send('POST', '/current/profile')(200);
  const respond = page.send('PUT', '/current/prompts/stopped');
  at(270);
  respond(200);
  observer.returned();
  at(300);
  observer.close();
  const before = observer.result(undefined);
  const later = observer.result({ ...question, metadata: { userInputId: 'later' }, receivedAt: 350 });
  expect(before.web?.submit?.status).toBe(200);
  expect(later).toEqual(before);
  const prior = observer.result({ ...question, metadata: { userInputId: 'other' }, receivedAt: 99 });
  expect(prior.state).toBe('unmatched');
  expect(prior.web).toEqual(before.web);
});

test('does not attribute a receipt to a failed editor or throw during cleanup on an invalid id', () => {
  const web = new FirstSendObserver(text, 0, { now: () => 300, requireEnter: true });
  expect(web.result({ ...question, receivedAt: 180 }).state).toBe('unmatched');
  const { observer, page, at } = tracked();
  page.send('PUT', '/current/prompts/first')(200);
  at(480);
  expect(observer.result({ ...question, receivedAt: 470, metadata: { userInputId: String.fromCharCode(0xd800) } }).state).toBe('unmatched');
});
