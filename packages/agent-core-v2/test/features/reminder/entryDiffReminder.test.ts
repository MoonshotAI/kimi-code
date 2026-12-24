import { describe, expect, it } from 'vitest';

import { registerEntryDiffReminder, type EntryDiffState } from '#/features/reminder/entryDiffReminder';
import type { StateReminderCompute } from '#/features/reminder/types';

import { stubLog } from '../../_base/log/stubs';
import { createReminderStub } from './stubs';

const DISCLOSED: EntryDiffState = { fullHash: 'one', lastHash: 'one', entryHashes: {} };

function setup(read: () => Promise<string>) {
  let step: StateReminderCompute<EntryDiffState> | undefined;
  const control = registerEntryDiffReminder({
    reminder: createReminderStub({
      registerState: (_variant, _fold, compute) => {
        step = compute as unknown as StateReminderCompute<EntryDiffState>;
        return { dispose: () => {} };
      },
    }),
    variant: 'entries',
    log: stubLog(),
    label: 'entries',
    compute: async () => {
      const content = await read();
      return { content, disclosure: { hash: content, full: false, entryHashes: {} } };
    },
  });
  const run = async (signal = new AbortController().signal): Promise<unknown> => {
    const result = await step!(DISCLOSED, { signal });
    return typeof result === 'object' && result !== null && 'content' in result ? result.content : result;
  };
  return { control, run };
}

describe('registerEntryDiffReminder', () => {
  it('reads again after a change that arrives during a read', async () => {
    const contents = ['two', 'three'];
    const { control, run } = setup(async () => {
      const content = contents.shift()!;
      if (content === 'two') control.markDirty();
      return content;
    });

    expect(await run()).toBe('two');
    expect(await run()).toBe('three');
    expect(await run()).toBeUndefined();
  });

  it('reads again after an interrupted read', async () => {
    const interrupted = new AbortController();
    const { run } = setup(async () => {
      if (!interrupted.signal.aborted) {
        interrupted.abort();
        interrupted.signal.throwIfAborted();
      }
      return 'two';
    });

    await expect(run(interrupted.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(await run()).toBe('two');
    expect(await run()).toBeUndefined();
  });

  it('does not repeat a failed read until the next change', async () => {
    let reads = 0;
    const { control, run } = setup(async () => {
      reads += 1;
      if (reads === 1) throw new Error('unreadable');
      return 'two';
    });

    expect(await run()).toBeUndefined();
    expect(await run()).toBeUndefined();
    expect(reads).toBe(1);
    control.markDirty();
    expect(await run()).toBe('two');
  });
});
