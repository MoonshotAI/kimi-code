import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppProjectMergePreview, KimiWebApi } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../src/client/api';
import { handleProjectPushEvent } from '../src/composables/projectEvents';
import { projectWorktreesStore } from '../src/stores/projectWorktrees';
import { createFakeKimiWebApi, createFakeProjects, PROJECT_FIXTURE_ID as ID } from '../src/testing';

const store = projectWorktreesStore();

function start(overrides: Partial<KimiWebApi> = {}) {
  const backend = createFakeProjects();
  backend.onEvent((event) => void handleProjectPushEvent(event));
  initClientApi(createFakeKimiWebApi(overrides, { projects: backend }));
  return backend;
}

beforeEach(() => {
  store.reset();
});

afterEach(() => {
  store.reset();
  resetClientApi();
});

describe('project worktrees store', () => {
  it('merges what is ready and refreshes the list, the preview and the space plan', async () => {
    start();
    await Promise.all([store.load(ID), store.loadMergePreview(ID), store.loadFreeSpace(ID)]);
    expect(store.inventoryById[ID]?.readyToMerge).toBe(4);
    const merge = store.merge(ID, ['d1', 'd2']);
    expect(store.busyById[ID]).toBe('merging');
    expect((await merge).map((result) => result.status)).toEqual(['merged', 'conflict']);
    expect(store.busyById[ID]).toBeUndefined();
    await vi.waitFor(() => {
      expect(store.inventoryById[ID]?.readyToMerge).toBe(3);
      expect(store.mergePreviewById[ID]?.items).toHaveLength(3);
      expect(store.freeSpaceById[ID]?.groups[0]?.worktreeIds).toHaveLength(6);
    });
  });

  it('removes only what the user allowed', async () => {
    start();
    await store.load(ID);
    const [kept] = await store.inspect(ID, ['wt-1223e4d2']);
    expect(kept?.uncommittedFiles).toHaveLength(5);
    const refused = await store.remove(ID, { worktreeIds: ['wt-1223e4d2'], allow: 'unmerged' });
    expect(refused).toMatchObject([{ removed: false }]);
    const removed = await store.remove(ID, { worktreeIds: ['wt-1223e4d2'], allow: 'files' });
    expect(removed[0]?.savedTo).toContain('1223-e4d2');
    await store.leaveOnBranch(ID, ['wt-12240f3c']);
    await vi.waitFor(() => {
      expect(store.inventoryById[ID]?.items.some((item) => item.id === 'wt-1223e4d2')).toBe(false);
      expect(store.inventoryById[ID]?.items.find((item) => item.id === 'wt-12240f3c')?.leftOnBranch).toBe(true);
    });
  });

  it('stops tracking only a broken or moved worktree that no thread holds', async () => {
    const backend = start();
    const items = backend.projects.get(ID)!.worktrees.items;
    const [held, broken, moved] = items;
    Object.assign(held!, { attention: 'broken' });
    Object.assign(broken!, { attention: 'broken', threadId: undefined });
    Object.assign(moved!, { attention: 'moved', threadId: undefined });
    const spare = items.at(-1)!;
    await store.load(ID);
    const results = await store.forget(ID, [held!.id, broken!.id, moved!.id, spare.id]);
    expect(results.map((result) => result.forgotten)).toEqual([false, true, true, false]);
    expect(results[1]?.path).toBe(broken!.path);
    expect(results[0]?.error).toBeTruthy();
    await vi.waitFor(() => {
      expect(store.inventoryById[ID]?.items).toHaveLength(31);
    });
    await expect(store.forget('gone', ['x'])).rejects.toMatchObject({ code: 40424 });
    expect(store.busyById['gone']).toBeUndefined();
  });

  it('rejects on failure and is not left busy', async () => {
    start({ mergeProjectThreads: async () => Promise.reject(new Error('git failed')) });
    await expect(store.merge(ID, ['d1'])).rejects.toThrow('git failed');
    expect(store.busyById[ID]).toBeUndefined();
    await expect(store.load('gone')).rejects.toMatchObject({ code: 40424 });
  });

  it('shows the new text when a script changed under review', async () => {
    const backend = start();
    const [setup] = await store.loadScripts(ID);
    const reviewed = setup?.sha256 ?? '';
    const script = backend.projects.get(ID)!.scripts[0]!;
    script.content = 'echo later';
    script.sha256 = 'later';
    await expect(store.approveScript(ID, 'setup', reviewed)).rejects.toMatchObject({ code: 40949 });
    await vi.waitFor(() => {
      expect(store.scriptsById[ID]?.[0]?.content).toBe('echo later');
    });
    expect((await store.approveScript(ID, 'setup', 'later')).status).toBe('approved');
    expect((await store.saveScript(ID, 'cleanup', '')).status).toBe('none');
    expect(store.scriptsById[ID]?.map((item) => item.status)).toEqual(['approved', 'none']);
  });

  it('shows the preview that was asked for last', async () => {
    const asked: PromiseWithResolvers<AppProjectMergePreview>[] = [];
    start({
      getProjectMergePreview: () => {
        const call = Promise.withResolvers<AppProjectMergePreview>();
        asked.push(call);
        return call.promise;
      },
    });
    const preview = (targetBranch: string) => ({ targetBranch, mainFolderDirtyFiles: [], items: [] });
    const all = store.loadMergePreview(ID);
    const one = store.loadMergePreview(ID, ['d1']);
    asked[0]?.resolve(preview('all'));
    await all;
    await vi.waitFor(() => {
      expect(asked).toHaveLength(2);
    });
    asked[1]?.resolve(preview('one'));
    await one;
    expect(store.mergePreviewById[ID]?.targetBranch).toBe('one');
  });

  it('forgets a deleted project, and a late answer does not bring it back', async () => {
    const backend = start();
    const answer = Promise.withResolvers<void>();
    await store.loadScripts(ID);
    const inventory = backend.projects.get(ID)!.worktrees;
    initClientApi(createFakeKimiWebApi({ getProjectWorktrees: async () => answer.promise.then(() => inventory) }));
    const load = store.load(ID);
    handleProjectPushEvent({ type: 'projectUpdated', projectId: ID, areas: ['deleted'] });
    answer.resolve();
    await load;
    expect(store.inventoryById).toEqual({});
    expect(store.scriptsById).toEqual({});
  });
});
