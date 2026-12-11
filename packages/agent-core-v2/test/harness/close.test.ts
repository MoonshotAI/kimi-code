import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { deferred } from '@moonshot-ai/testkit/fixtures';
import { say } from '@moonshot-ai/testkit/model';
import { expect, it, onTestFinished, vi } from 'vitest';

import { ISessionIndexMirror } from '#/app/sessionIndex/sessionIndex';

import { homeDirServices, openTestAgent } from './agent';
import { useTestkitModel } from './testkit';

const mirrorQueue = vi.hoisted(() => ({ awaited: (): void => {} }));

vi.mock('#/app/sessionIndex/sessionIndexMirrorService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#/app/sessionIndex/sessionIndexMirrorService')>();
  return {
    ...actual,
    drainSessionIndexMirror: () => {
      mirrorQueue.awaited();
      return actual.drainSessionIndexMirror();
    },
  };
});

const model = useTestkitModel();

it('closes only after the session index mirror has finished its last writes into the home', async () => {
  const home = await mkdtemp(join(tmpdir(), 'kimi-harness-close-'));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  const ctx = await openTestAgent(homeDirServices(home), { model: model() });
  model().script(say('Done.'));
  await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Write the summary' }] });
  await ctx.untilTurnEnd();
  const mirror = ctx.get(ISessionIndexMirror);
  const drain = mirror.drain.bind(mirror);
  const slowWrite = deferred();
  let lastWritesDone = false;
  vi.spyOn(mirror, 'drain').mockImplementation(async () => {
    await slowWrite.promise;
    await drain();
    lastWritesDone = true;
  });
  mirrorQueue.awaited = () => slowWrite.resolve();
  onTestFinished(() => slowWrite.resolve());

  await ctx.dispose();

  expect(lastWritesDone).toBe(true);
});
