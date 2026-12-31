import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DaemonApiError, FS_DIRECTORY_NOT_FOUND_CODE, type AppSession } from '../../../src/renderer/core/api';
import { sessionWorktreeBlocksSend, sessionWorktreeCard } from '../../../src/renderer/core/lib';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { useWorkspaceFiles } from '../../../src/renderer/client/composables/useWorkspaceFiles';
import { filesStore } from '../../../src/renderer/client/stores/files';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { appSession, sessionWorktree } from '../../../src/renderer/client/testing/worktreeFixtures';

const { loadGitStatus } = useWorkspaceFiles();
const cwd = '/worktrees/orchard';
const checkout = sessionWorktree('ready', { path: cwd, branch: 'kimi/fruit' });
const session = appSession({ cwd, worktree: checkout });
const removed = { ...session, worktree: { ...checkout, missing: true } };
const missing = new DaemonApiError({ code: FS_DIRECTORY_NOT_FOUND_CODE, msg: 'directory not found', requestId: 'git' });
const getSession = vi.fn();
const getGitStatus = vi.fn();
const current = () => sessionsStore().sessions[0]!;

beforeEach(() => {
  setKimiClientDeps({ t: (key) => key });
  sessionsStore().setSessions([session]);
  getGitStatus.mockReset().mockRejectedValue(missing);
  getSession.mockReset().mockResolvedValue(removed);
  initClientApi(createFakeKimiWebApi({ getGitStatus, getSession }));
});

afterEach(() => {
  filesStore().clearSessionGitStatus(session.id);
  sessionsStore().setSessions([]);
  resetClientApi();
  resetKimiClientDeps();
});

for (const branchMissing of [false, true]) {
  it(`shows recovery without the info panel when the branch is ${branchMissing ? 'gone' : 'kept'}`, async () => {
    getSession.mockResolvedValue({ ...removed, worktree: { ...removed.worktree, branchMissing } });
    sessionsStore().updateSession(session.id, (s) => ({ ...s, title: 'Newer title' }));
    await loadGitStatus(session.id);
    expect(sessionWorktreeCard(current().worktree)).toBe(branchMissing ? 'missingBranchGone' : 'missing');
    expect(sessionWorktreeBlocksSend(current())).toBe(true);
    expect(current().title).toBe('Newer title');
  });
}

it('clears stale recovery state once the checkout is available again', async () => {
  sessionsStore().setSessions([{ ...removed, worktree: { ...removed.worktree, branchMissing: true } }]);
  getGitStatus.mockResolvedValue({ branch: checkout.branch, entries: {}, pullRequest: null });
  await loadGitStatus(session.id);
  expect(sessionWorktreeCard(current().worktree)).toBeNull();
  expect(sessionWorktreeBlocksSend(current())).toBe(false);
  expect(current().worktree?.branchMissing).not.toBe(true);
  expect(getSession).not.toHaveBeenCalled();
});

it('does not infer a missing checkout from other folders, other errors or a local session', async () => {
  await loadGitStatus(session.id, { root: '/another' });
  getGitStatus.mockRejectedValueOnce(new Error('offline'));
  await loadGitStatus(session.id);
  expect(sessionWorktreeBlocksSend(current())).toBe(false);
  sessionsStore().setSessions([appSession({ id: session.id })]);
  await loadGitStatus(session.id);
  expect(getSession).not.toHaveBeenCalled();
  expect(current().worktree).toBeUndefined();
});

it('requires confirmation for the same checkout before blocking a conversation', async () => {
  getSession.mockResolvedValueOnce(session)
    .mockResolvedValueOnce({ ...removed, worktree: { ...removed.worktree, path: '/other' } })
    .mockRejectedValueOnce(new Error('offline'));
  for (let i = 0; i < 3; i++) {
    await loadGitStatus(session.id);
    expect(sessionWorktreeBlocksSend(current())).toBe(false);
  }
});

for (const change of ['abort', 'refresh', 'clear', 'recreate']) {
  it(`ignores a late directory check after ${change}`, async () => {
    const controller = new AbortController();
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<AppSession>();
    getSession.mockImplementation(() => {
      started.resolve();
      return pending.promise;
    });
    const loading = loadGitStatus(session.id, { signal: controller.signal });
    await Promise.race([started.promise, loading]);
    expect(getSession).toHaveBeenCalledOnce();
    if (change === 'abort') controller.abort();
    if (change === 'clear') filesStore().clearSessionGitStatus(session.id);
    if (change === 'refresh') {
      getGitStatus.mockResolvedValueOnce({ branch: checkout.branch, entries: {}, pullRequest: null });
      await loadGitStatus(session.id);
    }
    if (change === 'recreate') {
      sessionsStore().setSessions([{ ...session, worktree: sessionWorktree('ready', checkout, { purpose: 'recreate' }) }]);
    }
    pending.resolve(removed);
    await loading;
    expect(sessionWorktreeBlocksSend(current())).toBe(false);
  });
}
