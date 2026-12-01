import { describe, expect, it } from 'bun:test';

import {
  dropFileHistorySession,
  touchFileHistorySession,
  touchQueues,
} from '#/features/fileHistory/fileHistoryRetention';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import type { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';

const docs = {
  get: async () => undefined,
  set: async () => {},
} as unknown as IAtomicDocumentStore;

const hostFs = {
  readdir: async () => [],
  remove: async () => {},
} as unknown as IHostFileSystem;

describe('file history retention touch queue', () => {
  it('releases the workspace queue key once the tail settles', async () => {
    await touchFileHistorySession({
      docs,
      hostFs,
      workspaceId: 'ws-queue',
      sessionDir: '/sessions/s1',
      sessionId: 's1',
    });
    await Promise.resolve();
    expect(touchQueues.has('ws-queue')).toBe(false);

    await dropFileHistorySession({ docs, workspaceId: 'ws-queue', sessionId: 's1' });
    await Promise.resolve();
    expect(touchQueues.has('ws-queue')).toBe(false);
  });

  it('keeps a newer queued run in place while an older run settles', async () => {
    const first = touchFileHistorySession({
      docs,
      hostFs,
      workspaceId: 'ws-serialized',
      sessionDir: '/sessions/s1',
      sessionId: 's1',
    });
    const second = touchFileHistorySession({
      docs,
      hostFs,
      workspaceId: 'ws-serialized',
      sessionDir: '/sessions/s2',
      sessionId: 's2',
    });
    expect(touchQueues.has('ws-serialized')).toBe(true);

    await Promise.all([first, second]);
    await Promise.resolve();
    expect(touchQueues.has('ws-serialized')).toBe(false);
  });
});
