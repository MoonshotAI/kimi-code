import { scheduler } from 'node:timers/promises';
import { deferred } from '@moonshot-ai/testkit/fixtures';
import type { Page } from '@playwright/test';
import { expect, it, vi } from 'vitest';

import { draft, typeDraft } from './sampling';

it('keeps scheduling the draft when the first key reached the page but its acknowledgement is late', async () => {
  const ack = deferred();
  const wait = vi.spyOn(scheduler, 'wait').mockResolvedValue(undefined);
  let value = '';
  const page = {
    keyboard: {
      async press(key: string) {
        value += key === 'Space' ? ' ' : key;
        if (value.length === 1) await ack.promise;
      },
    },
    getByRole: () => ({ innerText: async () => value }),
  } as unknown as Page;
  const sending = typeDraft(page);
  try {
    await vi.waitFor(() => expect(value).toBe(draft));
  } finally {
    ack.resolve();
    wait.mockRestore();
  }
  const keys = await sending;
  expect(keys).toHaveLength(draft.length);
  expect(keys[0]!.done).toBeGreaterThanOrEqual(keys.at(-1)!.sent);
});

it('stops sending keys after a failed press and reports the original error', async () => {
  const failure = new Error('The page closed');
  const press = vi.fn<() => Promise<void>>().mockRejectedValueOnce(failure).mockResolvedValue(undefined);
  const wait = vi.spyOn(scheduler, 'wait');
  try {
    await expect(typeDraft({ keyboard: { press } } as unknown as Page)).rejects.toBe(failure);
    await Promise.allSettled(wait.mock.results.map(result => result.value));
    expect(press).toHaveBeenCalledTimes(1);
  } finally {
    wait.mockRestore();
  }
});
