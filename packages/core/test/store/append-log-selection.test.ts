import { expect, it } from 'vitest';

import { AppendLogStore } from '#/store/append-log';
import { InMemoryStorageService } from '#/store/backend/memory';

it('keeps a line break in a scope distinct from one in a log name when selecting writes', async () => {
  const storage = new InMemoryStorageService();
  const logs = new AppendLogStore(storage);
  const first = ['sessions/task\nolder', 'wire.jsonl'] as const;
  const second = ['sessions/task', 'older\nwire.jsonl'] as const;
  try {
    logs.append(...first, { n: 1 });
    logs.append(...second, { n: 2 });
    const selected: string[][] = [];
    await logs.flush((scope, key) => {
      selected.push([scope, key]);
      return scope === first[0];
    });
    expect(selected).toContainEqual(first);
    expect(selected).toContainEqual(second);
    await logs.close();
    expect(new TextDecoder().decode(await storage.read(...first))).toBe('{"n":1}\n');
    expect(new TextDecoder().decode(await storage.read(...second))).toBe('{"n":2}\n');
  } finally {
    logs.dispose();
  }
});
