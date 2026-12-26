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
