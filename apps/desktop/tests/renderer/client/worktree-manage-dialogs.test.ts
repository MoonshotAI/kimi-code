import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import type { AppWorktree, RemoveWorktreeResult, WorktreeInspection } from '../../../src/renderer/core/api';
import { createKimiI18n } from '../../../src/renderer/i18n';
import type { ToastOptions } from '../../../src/renderer/ui';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { onToast } from '../../../src/renderer/client/client/toast';
import { useConfirmDialog } from '../../../src/renderer/client/composables/useConfirmDialog';
import {
  WORKTREE_RESULT_TOAST_MS,
  registerWorktreeSettingsOpener,
  resetWorktreeManageDialogs,
  useWorktreeManageDialogs,
} from '../../../src/renderer/client/composables/useWorktreeManageDialogs';
import { worktreesStore } from '../../../src/renderer/client/stores/worktrees';
import { noopProductTracker, setProductTracker } from '../../../src/renderer/client/contracts';
import { appWorktree, memoryStorage, worktreeRemoveFailed, worktreeRisk } from '../../../src/renderer/client/testing/worktreeFixtures';
import { sessionRef, whenRemovalsSettled, worktreeManageApi } from '../../../src/renderer/client/testing/worktreeManageFixtures';

const i18n = createKimiI18n({ locale: 'en' });

const api = worktreeManageApi();

const MB = 1024 * 1024;

function item(name: string, overrides: Partial<AppWorktree> = {}): AppWorktree {
  return appWorktree(name, { sizeBytes: 60 * MB, ...overrides });
}

function confirmTargets() {
  const state = dialogs.deleteDialog.value;
  return state?.kind === 'worktrees' && state.phase === 'confirm' ? state.targets : undefined;
}

function waitFor(check: () => void): Promise<void> {
  return vi.waitFor(check, { interval: 1 });
}

const dialogs = useWorktreeManageDialogs();
let toasts: ToastOptions[];
let offToast: () => void;
const trackMock = vi.fn();

async function loadStore(items: AppWorktree[]) {
  api.listWorktrees.mockResolvedValue({ items, totalSizeBytes: items.length * 60 * MB });
  const store = worktreesStore();
  await store.load();
  return store;
}

const settled = () => whenRemovalsSettled(worktreesStore());

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  for (const mock of Object.values(api)) mock.mockReset();
  api.inspectWorktrees.mockImplementation(async (paths) => ({
    items: paths.map((path) => worktreeRisk(path.split('/').at(-1)!)),
    errors: {},
  }));
  api.removeWorktree.mockResolvedValue({ removed: true, branchDeleted: false });
  initClientApi(createFakeKimiWebApi(api as never));
  setKimiClientDeps({
    t: (key, params) => (params === undefined ? i18n.global.t(key) : i18n.global.t(key, params)),
  });
  worktreesStore().reset();
  resetWorktreeManageDialogs();
  trackMock.mockReset();
  setProductTracker({ track: trackMock });
  toasts = [];
  offToast = onToast((event) => {
    if (event.type === 'show' && event.options !== undefined) toasts.push(event.options);
  });
});

afterEach(() => {
  offToast();
  resetWorktreeManageDialogs();
  worktreesStore().reset();
  registerWorktreeSettingsOpener(() => undefined);
  resetClientApi();
  resetKimiClientDeps();
  setProductTracker(noopProductTracker);
});

describe('worktree deletion from the management page', () => {
  it('refreshes the status silently before opening the confirmation', async () => {
    await loadStore([item('a', { sessions: [sessionRef('s1', 'One')] }), item('b')]);
    const inspection = Promise.withResolvers<WorktreeInspection>();
    api.inspectWorktrees.mockReturnValueOnce(inspection.promise);

    const opening = dialogs.requestWorktreeDeletion(['/wt/a']);
    expect(dialogs.deleteDialog.value).toBeNull();
    expect(dialogs.deleteRequestPending.value).toBe(true);
    inspection.resolve({
      items: [
        worktreeRisk('a', {
          uncommittedFiles: 3,
          unpushedCommits: 2,
          sessions: [sessionRef('s1', 'One'), sessionRef('s2', 'Two', { archived: true })],
        }),
      ],
      errors: {},
    });

    expect(await opening).toBe(true);
    expect(api.inspectWorktrees).toHaveBeenCalledWith(['/wt/a']);
    expect(dialogs.deleteRequestPending.value).toBe(false);
    expect(dialogs.deleteDialog.value).toEqual({
      kind: 'worktrees',
      phase: 'confirm',
      deleteBranch: false,
      targets: [
        {
          path: '/wt/a',
          name: 'a',
          branch: 'kimi/a',
          projectName: 'Repo',
          sessionCount: 2,
          risk: { uncommittedFiles: 3, unpushedCommits: 2, detached: false },
        },
      ],
    });
    expect(useConfirmDialog().isConfirmOpen.value).toBe(true);
  });

  it('passes batch_count on confirmed batch deletion and records cancelled dialogs without server calls', async () => {
    await loadStore([item('a'), item('b')]);
    vi.useFakeTimers({ toFake: ['Date'], now: 0 });
    onTestFinished(() => {
      vi.useRealTimers();
    });

    await dialogs.requestWorktreeDeletion(['/wt/a', '/wt/b']);
    vi.setSystemTime(5_000);
    dialogs.closeDeleteDialog();

    expect(api.removeWorktree).not.toHaveBeenCalled();
    expect(trackMock).toHaveBeenCalledWith('worktree_remove_finished', {
      trigger: 'manage_panel',
      outcome: 'cancelled',
      batch_count: 2,
      delete_branch: false,
      duration_ms: 0,
    });

    await dialogs.requestWorktreeDeletion(['/wt/a', '/wt/b']);
    dialogs.confirmDeletion();
    await settled();

    expect(api.removeWorktree).toHaveBeenCalledWith({ path: '/wt/a', deleteBranch: false, batchCount: 2 });
    expect(api.removeWorktree).toHaveBeenCalledWith({ path: '/wt/b', deleteBranch: false, batchCount: 2 });
    expect(trackMock).toHaveBeenCalledTimes(1);
  });

  it('marks the risk unknown when the status cannot be refreshed', async () => {
    await loadStore([item('a')]);
    api.inspectWorktrees.mockRejectedValueOnce(new Error('offline'));

    await dialogs.requestWorktreeDeletion(['/wt/a']);

    expect(confirmTargets()?.[0]?.risk).toBeNull();
  });

  it('reloads the list instead of asking when the directory is already gone', async () => {
    await loadStore([item('a')]);
    api.inspectWorktrees.mockResolvedValueOnce({ items: [], errors: { '/wt/a': { code: 40423, msg: 'not found' } } });
    api.listWorktrees.mockClear();

    expect(await dialogs.requestWorktreeDeletion(['/wt/a'])).toBe(false);

    expect(dialogs.deleteDialog.value).toBeNull();
    expect(api.listWorktrees).toHaveBeenCalledOnce();
  });

  it('turns into a progress view, then closes with a receipt when everything is deleted', async () => {
    await loadStore([item('a'), item('b')]);
    const first = Promise.withResolvers<RemoveWorktreeResult>();
    api.removeWorktree.mockReturnValueOnce(first.promise);
    await dialogs.requestWorktreeDeletion(['/wt/a', '/wt/b']);
    dialogs.setDeleteBranch(true);

    dialogs.confirmDeletion();

    expect(dialogs.deleteDialog.value).toMatchObject({ kind: 'worktrees', phase: 'progress' });
    expect(dialogs.deleteProgress.value).toMatchObject({ total: 2, completed: 0, running: true });
    expect(dialogs.deleteProgress.value?.items.map((entry) => [entry.name, entry.state])).toEqual([
      ['kimi/a', 'deleting'],
      ['kimi/b', 'waiting'],
    ]);
    expect(api.removeWorktree).toHaveBeenCalledWith({ path: '/wt/a', deleteBranch: true, batchCount: 2 });

    first.resolve({ removed: true, branchDeleted: true });
    api.removeWorktree.mockResolvedValueOnce({ removed: true, branchDeleted: true });
    await settled();

    expect(dialogs.deleteDialog.value).toBeNull();
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({
      layout: 'bar',
      title: '2 Worktrees and local branches deleted',
      duration: WORKTREE_RESULT_TOAST_MS,
    });
    expect(toasts[0]?.actions).toBeUndefined();
    expect(worktreesStore().removals).toEqual([]);
    expect(useConfirmDialog().isConfirmOpen.value).toBe(false);
  });

  it('never asks to delete a branch the worktree does not have', async () => {
    await loadStore([item('a', { branch: undefined })]);
    api.inspectWorktrees.mockResolvedValueOnce({ items: [worktreeRisk('a', { branch: undefined })], errors: {} });
    await dialogs.requestWorktreeDeletion(['/wt/a']);
    dialogs.setDeleteBranch(true);

    dialogs.confirmDeletion();
    await settled();

    expect(api.removeWorktree).toHaveBeenCalledWith({ path: '/wt/a', deleteBranch: false, batchCount: 1 });
    expect(toasts[0]?.title).toBe('Worktree a deleted; branch retained');
  });

  it('names no branch when the checkout became detached after the list was loaded', async () => {
    await loadStore([item('a')]);
    api.inspectWorktrees.mockResolvedValueOnce({ items: [worktreeRisk('a', { branch: undefined })], errors: {} });
    await dialogs.requestWorktreeDeletion(['/wt/a']);
    dialogs.setDeleteBranch(true);

    expect(confirmTargets()?.[0]).not.toHaveProperty('branch');
    dialogs.confirmDeletion();
    await settled();

    expect(api.removeWorktree).toHaveBeenCalledWith({ path: '/wt/a', deleteBranch: false, batchCount: 1 });
  });

  it('reports the result in a toast when the dialog was closed while deleting', async () => {
    const opener = vi.fn();
    registerWorktreeSettingsOpener(opener);
    await loadStore([item('a'), item('b'), item('c')]);
    const first = Promise.withResolvers<RemoveWorktreeResult>();
    api.removeWorktree
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce({ removed: true, branchDeleted: false })
      .mockRejectedValueOnce(worktreeRemoveFailed('in_use', 'Directory not empty'));
    await dialogs.requestWorktreeDeletion(['/wt/a', '/wt/b', '/wt/c']);
    dialogs.confirmDeletion();

    dialogs.closeDeleteDialog();
    expect(dialogs.deleteDialog.value).toBeNull();
    expect(worktreesStore().removalFor('/wt/a')?.state).toBe('deleting');
    expect(worktreesStore().removalFor('/wt/b')?.state).toBe('waiting');

    first.resolve({ removed: true, branchDeleted: false });
    await settled();

    expect(dialogs.deleteDialog.value).toBeNull();
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({
      title: '2 Worktrees deleted; 1 deletion failed',
      duration: WORKTREE_RESULT_TOAST_MS,
    });
    const dismiss = vi.fn();
    void toasts[0]?.actions?.[0]?.onClick({ dismiss });
    expect(toasts[0]?.actions?.[0]?.label).toBe('Manage');
    expect(dismiss).toHaveBeenCalledOnce();
    expect(opener).toHaveBeenCalledOnce();
    expect(worktreesStore().removalFor('/wt/c')?.state).toBe('failed');
  });

  it('drops a superseded request', async () => {
    await loadStore([item('a'), item('b')]);
    const slow = Promise.withResolvers<WorktreeInspection>();
    api.inspectWorktrees.mockReturnValueOnce(slow.promise);

    const stale = dialogs.requestWorktreeDeletion(['/wt/a']);
    const fresh = dialogs.requestWorktreeDeletion(['/wt/b']);
    slow.resolve({ items: [worktreeRisk('a')], errors: {} });

    expect(await stale).toBe(false);
    expect(await fresh).toBe(true);
    expect(confirmTargets()?.map((target) => target.path)).toEqual(['/wt/b']);
  });
});

describe('worktree session deletion', () => {
  it('counts the other sessions and never deletes the branch while they use the directory', async () => {
    api.inspectWorktrees.mockResolvedValueOnce({
      items: [worktreeRisk('a', { sessions: [sessionRef('s1', 'One'), sessionRef('s2', 'Two'), sessionRef('s3', 'Three', { archived: true })] })],
      errors: {},
    });
    const run = vi.fn(async (options: { deleteBranch: boolean }) => options);

    const pending = dialogs.requestSessionDeletion(
      { sessionId: 's1', title: 'One', path: '/wt/a', branch: 'kimi/a' },
      run,
    );
    await waitFor(() => expect(dialogs.deleteDialog.value).not.toBeNull());
    expect(dialogs.deleteDialog.value).toMatchObject({ otherSessions: 2 });

    dialogs.setDeleteBranch(true);
    dialogs.confirmDeletion();

    await expect(pending).resolves.toEqual({ confirmed: true, value: { deleteBranch: false } });
  });

  it('names the branch the checkout is on now instead of the one the session last recorded', async () => {
    api.inspectWorktrees.mockResolvedValueOnce({ items: [worktreeRisk('a', { branch: 'kimi/renamed' })], errors: {} });

    void dialogs.requestSessionDeletion({ sessionId: 's1', title: 'One', path: '/wt/a', branch: 'kimi/a' }, vi.fn());
    await waitFor(() => expect(dialogs.deleteDialog.value).not.toBeNull());

    expect(dialogs.deleteDialog.value).toMatchObject({ kind: 'session', branch: 'kimi/renamed' });
    dialogs.closeDeleteDialog();
  });

  it('records a cancelled session deletion without counting the time the dialog stayed open', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 0 });
    onTestFinished(() => {
      vi.useRealTimers();
    });

    void dialogs.requestSessionDeletion({ sessionId: 's1', title: 'One', path: '/wt/a', branch: 'kimi/a' }, vi.fn());
    await waitFor(() => expect(dialogs.deleteDialog.value).not.toBeNull());
    vi.setSystemTime(5_000);
    dialogs.closeDeleteDialog();

    expect(trackMock).toHaveBeenCalledExactlyOnceWith('worktree_remove_finished', {
      trigger: 'delete_session',
      outcome: 'cancelled',
      batch_count: 1,
      delete_branch: false,
      duration_ms: 0,
      worktree_origin: 'product',
    });
  });

  it('names no branch when the checkout is detached, even if the session recorded one', async () => {
    api.inspectWorktrees.mockResolvedValueOnce({ items: [worktreeRisk('a', { branch: undefined })], errors: {} });

    void dialogs.requestSessionDeletion({ sessionId: 's1', title: 'One', path: '/wt/a', branch: 'kimi/a' }, vi.fn());
    await waitFor(() => expect(dialogs.deleteDialog.value).not.toBeNull());

    expect(dialogs.deleteDialog.value).not.toHaveProperty('branch');
    dialogs.closeDeleteDialog();
  });

  it('cannot be closed while the deletion is running', async () => {
    const running = Promise.withResolvers<boolean>();
    const pending = dialogs.requestSessionDeletion({ sessionId: 's1', title: 'One', path: '/wt/a' }, () => running.promise);
    await waitFor(() => expect(dialogs.deleteDialog.value).not.toBeNull());
    dialogs.confirmDeletion();

    dialogs.closeDeleteDialog();
    expect(dialogs.deleteDialog.value).toMatchObject({ kind: 'session', busy: true });

    running.resolve(true);
    await expect(pending).resolves.toEqual({ confirmed: true, value: true });
  });
});

describe('existing project prompt', () => {
  it('dismisses an unanswered prompt when another one replaces it', async () => {
    const first = dialogs.askExistingWorktreeProject({ project: 'One', sessionCount: 0 });
    const second = dialogs.askExistingWorktreeProject({ project: 'Two', sessionCount: 0 });

    await expect(first).resolves.toBe('dismiss');
    expect(dialogs.projectPrompt.value).toMatchObject({ project: 'Two' });
    dialogs.answerExistingWorktreeProject('create');
    await expect(second).resolves.toBe('create');
  });
});
