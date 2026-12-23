import { deferred } from '@moonshot-ai/testkit/fixtures';
import { expect, it } from 'vitest';
import { RestoreQueue } from '#/wire/restoreQueue';

const large = 128 * 1024 ** 2 + 1;

it('allows a small restore beside a large one, aborts queued reads and returns failed slots', async () => {
  const queue = new RestoreQueue();
  const entered = deferred();
  const finish = deferred();
  const started: string[] = [];
  const slow = queue.run(large, true, undefined, async () => {
    started.push('first');
    entered.resolve();
    await finish.promise;
    throw new Error('disk read failed');
  });
  await entered.promise;
  const abort = new AbortController();
  const read = (id: string, size: number, signal?: AbortSignal) => queue.run(size, true, signal, async () => { started.push(id); });
  const cancelled = read('cancelled', large, abort.signal);
  const next = read('next', large);
  await read('small', large - 1);
  expect(started).toEqual(['first', 'small']);
  abort.abort();
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
  finish.resolve();
  await expect(slow).rejects.toThrow('disk read failed');
  await next;
  expect(started).toEqual(['first', 'small', 'next']);
});

it('limits three concurrent session reads to two and allows a child read after the parent releases', async () => {
  const queue = new RestoreQueue();
  const first = deferred();
  const second = deferred();
  const both = deferred();
  const started: string[] = [];
  const parent = queue.run(1, true, undefined, () => { started.push('first'); return first.promise; });
  const peer = queue.run(1, true, undefined, () => { started.push('second'); both.resolve(); return second.promise; });
  const third = queue.run(1, true, undefined, async () => { started.push('third'); });
  await both.promise;
  expect(started).toEqual(['first', 'second']);
  first.resolve();
  await parent;
  await third;
  await queue.run(1, false, undefined, async () => { started.push('child'); });
  second.resolve();
  await peer;
  expect(started).toEqual(['first', 'second', 'third', 'child']);
});

it('prioritizes interactive reads but promotes an older background request', async () => {
  let now = 0;
  const queue = new RestoreQueue(() => now);
  const finish = deferred();
  const starts: string[] = [];
  const held = queue.run(large, false, undefined, () => finish.promise);
  const read = (id: string, interactive: boolean) => queue.run(large, interactive, undefined, async () => { starts.push(id); });
  const old = read('old', false);
  now = 30_000;
  const bg = read('recent', false);
  const fg = read('interactive', true);
  finish.resolve();
  await Promise.all([held, old, bg, fg]);
  expect(starts).toEqual(['old', 'interactive', 'recent']);
});
