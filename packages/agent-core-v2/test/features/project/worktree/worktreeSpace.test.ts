import { existsSync } from 'node:fs';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Error2 } from '#/errors';

import { commit, write } from './gitRepo';
import { PROJECT_ID, ServiceHarness, SESSION_ID } from './serviceHarness';

const GIB = 1024 ** 3;

describe('disk space for worktrees', () => {
  let h: ServiceHarness;

  beforeEach(() => {
    h = new ServiceHarness();
  });

  afterEach(() => h.dispose());

  const ask = (threadId: string) =>
    h.service.acquire({
      projectId: PROJECT_ID,
      sessionId: SESSION_ID,
      threadId,
      threadTitle: threadId,
      changesNothing: false,
    });

  it('groups what can be freed by what would be lost', async () => {
    const places = await Promise.all(['spare', 'commits', 'files', 'used'].map((id) => h.worktree(id)));
    const [spare, commits, files] = places;
    commit(commits!.path, 'a.txt', 'a\n');
    write(files!.path, 'big.bin', 'x'.repeat(1024 * 1024));
    for (const threadId of ['spare', 'commits', 'files']) await h.finish(threadId);
    await h.service.whenIdle();
    expect((await h.record(files!.worktreeId)).sizeBytes).toBeGreaterThan(1024 * 1024);

    vi.spyOn(h.service, 'readFreeBytes').mockResolvedValue(50 * GIB);
    const plan = await h.service.freeSpacePlan(PROJECT_ID);
    expect(plan).toMatchObject({
      freeBytes: 50 * GIB,
      low: false,
      groups: [
        { kind: 'nothing', worktreeIds: [spare!.worktreeId] },
        { kind: 'unmerged', worktreeIds: [commits!.worktreeId] },
        { kind: 'files', worktreeIds: [files!.worktreeId] },
      ],
    });
    expect(plan.groups[2]!.bytes).toBeGreaterThan(1024 * 1024);
    h.editRecords((record) => ({ ...record, sizeBytes: 26 * GIB }));
    expect((await h.service.freeSpacePlan(PROJECT_ID)).low).toBe(true);
  });

  it('removes spares, oldest first, only as far as needed', async () => {
    let now = 1_000;
    vi.spyOn(h.service, 'now').mockImplementation(() => (now += 1_000));
    const [a, b] = [await h.worktree('a'), await h.worktree('b')];
    await h.finish('b');
    await h.finish('a');
    await h.service.whenIdle();
    h.configure({ reuse: false });
    vi.spyOn(h.service, 'readFreeBytes').mockImplementation(async () => (existsSync(b.path) ? 1 : 3 * GIB));
    expect(await ask('c')).toMatchObject({ kind: 'ready', workspace: { kind: 'worktree' } });
    expect([existsSync(a.path), existsSync(b.path)]).toEqual([true, false]);
  });

  it('makes the thread wait when that is not enough, and never touches kept work', async () => {
    const [spare, kept] = [await h.worktree('spare'), await h.worktree('kept')];
    write(kept.path, 'draft.txt', 'mine\n');
    await h.finish('spare');
    await h.finish('kept');
    h.configure({ reuse: false });
    vi.spyOn(h.service, 'readFreeBytes').mockResolvedValue(1);
    expect(await ask('c')).toEqual({ kind: 'wait', reason: { kind: 'disk', neededBytes: 2 * GIB } });
    expect([existsSync(spare.path), existsSync(kept.path)]).toEqual([false, true]);

    await h.service.whenIdle();
    const changes: string[] = [];
    const listener = h.service.onDidChange(({ projectId }) => changes.push(projectId));
    expect(await ask('c')).toMatchObject({ kind: 'wait' });
    listener.dispose();
    expect(changes).toEqual([]);
  });

  it('waits without a trace when the disk fills up while a worktree is made', async () => {
    vi.spyOn(h.service.worktrees, 'create').mockRejectedValue(
      new Error2('worktree.git_failed', 'git worktree add failed', {
        details: { stderr: 'fatal: cannot create directory: No space left on device' },
      }),
    );
    expect(await ask('c')).toEqual({ kind: 'wait', reason: { kind: 'disk' } });
    expect(h.storedRecords()).toEqual([]);
  });
});
