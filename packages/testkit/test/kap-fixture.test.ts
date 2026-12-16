import { expect, it } from 'vitest';

import type { KapRunningServer } from '#/kap/harness';
import { kapFixtures, type KapFixtures } from '#/vitest/index';

const test = it.extend<KapFixtures<KapRunningServer>>(kapFixtures({
  startServer: () => Promise.resolve({ host: '127.0.0.1', port: 9, close: () => Promise.resolve() }),
}));

test('releases the KAP harness from the Vitest task after teardown', ({ kap, task, onTestFinished }) => {
  expect(task.context).toHaveProperty('kap', kap);
  onTestFinished(() => {
    expect(Object.hasOwn(task.context, 'kap')).toBe(false);
  });
});
