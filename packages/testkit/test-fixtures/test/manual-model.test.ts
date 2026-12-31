import { createFakeModel, say, startFakeModel } from '@moonshot-ai/testkit/model';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

it('closes an unverified server alongside a valid model', async () => {
  const server = await startFakeModel();
  server.script(say('unread server reply'));
  await server.close();
  expect(server.requests()).toEqual([]);
  const other = createFakeModel();
  other.verify();
  await other.close();
});

it('adds a reply after an early check', async ({ onTestFinished }) => {
  const model = createFakeModel();
  onTestFinished(() => model.close());
  model.verify();
  const lane = model.scriptFor('a late question', say('late reply'));
  expect(lane.pending).toBe(1);
});

beforeAll(() => {
  const model = createFakeModel();
  model.script(say('suite reply'));
  return () => model.close();
});

const shared = createFakeModel();
afterAll(() => shared.close());

it('scripts a model shared across tests', () => {
  shared.script(say('shared reply'));
  expect(shared.lane('main').pending).toBe(1);
});

it('preserves the original test failure', async () => {
  const model = createFakeModel();
  model.script(say('unreached'));
  try {
    expect.fail('original failure');
  } finally {
    await model.close();
  }
});

it('starts with a clean scope', async () => {
  const model = createFakeModel();
  expect(model.problems()).toEqual([]);
  await model.close();
});

it('lets the caller assert a verification error', async () => {
  const model = createFakeModel();
  model.script(say('deliberately unused'));
  expect(() => model.verify()).toThrow(/deliberately unused/);
  await model.close();
});

it('checks a freshly imported model after a module reset', async () => {
  vi.resetModules();
  const { createFakeModel: create } = await import('@moonshot-ai/testkit/model');
  const model = create();
  model.script(say('reply after reload'));
  await model.close();
  expect(model.requests()).toEqual([]);
});
