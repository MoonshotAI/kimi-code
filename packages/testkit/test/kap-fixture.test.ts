import { expect, it } from 'vitest';

import type { KapRunningServer } from '#/kap/harness';
import { say } from '#/model/steps';
import { kapFixtures, type KapFixtures, modelFixtures, verifyModelOnce } from '#/vitest/index';

const test = it.extend<KapFixtures<KapRunningServer>>(kapFixtures({
  startServer: () => Promise.resolve({ host: '127.0.0.1', port: 9, close: () => Promise.resolve() }),
}));

test('releases the KAP harness and model from the Vitest task after teardown', ({ kap, model, task, onTestFinished }) => {
  expect(task.context).toHaveProperty('kap', kap);
  expect(task.context).toHaveProperty('model', model);
  onTestFinished(() => {
    expect(Object.hasOwn(task.context, 'kap')).toBe(false);
    expect(Object.hasOwn(task.context, 'model')).toBe(false);
  });
});

it('releases the model when verification fails', async (context) => {
  const run = modelFixtures().model(context, async (model) => {
    Object.assign(context, { model });
    model.script(say('unused reply'));
  });
  await expect(run).rejects.toThrow(/unused step/);
  expect(Object.hasOwn(context, 'model')).toBe(false);
});

it('checks a reply added after an earlier fixture check', async (context) => {
  const run = modelFixtures().model(context, async (model) => {
    verifyModelOnce(model);
    model.script(say('late fixture reply'));
  });
  await expect(run).rejects.toThrow(/unused step.*late fixture reply/);
});

test('closing a nested model leaves the outer fixture bound', async ({ model, task }) => {
  await modelFixtures().model(task.context, async (inner) => {
    expect(inner).not.toBe(model);
  });
  expect(task.context).toHaveProperty('model', model);
});

it('releases the harness and propagates a server shutdown error', async (context) => {
  const failure = new Error('shutdown failed');
  const fixtures = kapFixtures({
    startServer: () => Promise.resolve({ host: '127.0.0.1', port: 9, close: () => Promise.reject(failure) }),
  });
  const run = fixtures.model(context, async (model) => {
    await fixtures.kap({ ...context, model }, async (kap) => {
      Object.assign(context, { kap });
    });
  });
  await expect(run).rejects.toBe(failure);
  expect(Object.hasOwn(context, 'kap')).toBe(false);
});
