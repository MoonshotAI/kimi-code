import { createFakeModel, say, startFakeModel } from '@moonshot-ai/testkit/model';
import { afterAll, expect, it } from 'vitest';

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
