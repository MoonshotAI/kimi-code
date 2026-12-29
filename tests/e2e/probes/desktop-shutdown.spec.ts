import { expect, test } from '@playwright/test';

import { ShutdownObserver } from '../support/desktop-shutdown';

test('process exit alone does not settle the Playwright close', async () => {
  const close = new ShutdownObserver(2, () => new Promise<void>(() => {}));
  close.exited(0, null);
  close.releasingPipes();
  close.processClosed();
  const { evidence, problem } = await close.finish(0);
  expect(problem).toBeUndefined();
  expect(evidence).toMatchObject({ launch: 2, exitCode: 0, context: 'pending', contextMs: null });
  expect(evidence.observedMs).toBeGreaterThanOrEqual(evidence.processCloseMs!);
  expect(evidence.pipesReleasedMs).toBeGreaterThanOrEqual(evidence.exitMs!);
});

test('a refusal after pipe release is still a shutdown failure', async () => {
  let refuse!: (error: Error) => void;
  const close = new ShutdownObserver(1, () => new Promise<void>((_, reject) => { refuse = reject; }));
  close.exited(0, null);
  close.releasingPipes();
  const finished = close.finish();
  refuse(new Error('late refusal'));
  const { evidence, problem } = await finished;
  expect(problem).toContain('late refusal');
  expect(evidence.context).toBe('rejected');
  expect(evidence.contextMs).toBeGreaterThanOrEqual(evidence.pipesReleasedMs!);
});

test('closing the context cannot turn a nonzero exit into success', async () => {
  const close = new ShutdownObserver(1, () => Promise.resolve());
  close.exited(19, null);
  close.processClosed();
  await Promise.resolve();
  const { evidence } = await close.finish();
  expect(evidence).toMatchObject({ exitCode: 19, context: 'fulfilled', pipesReleasedMs: null });
  expect(evidence.observedMs).toBeGreaterThanOrEqual(evidence.contextMs!);
});
