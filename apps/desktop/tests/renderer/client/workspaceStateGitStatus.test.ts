import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { filesStore } from '../../../src/renderer/client/stores/files';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { useWorkspaceFiles } from '../../../src/renderer/client/composables/useWorkspaceFiles';
import { DaemonApiError, FS_GIT_UNAVAILABLE_CODE, type AppSession } from '../../../src/renderer/core/api';

const { loadGitStatus } = useWorkspaceFiles();


interface GitStatusResult {
  branch: string;
  ahead: number;
  behind: number;
  entries: Record<string, string>;
  additions: number;
  deletions: number;
  pullRequest: { number: number; state: string; url: string } | null;
}

function gitStatus(pullRequest: GitStatusResult['pullRequest']): GitStatusResult {
  return {
    branch: 'main',
    ahead: 0,
    behind: 0,
    entries: {},
    additions: 0,
    deletions: 0,
    pullRequest,
  };
}

const OPEN_PR = { number: 12, state: 'open', url: 'https://github.com/o/r/pull/12' };

function seedSessions(sessions: Array<Pick<AppSession, 'id'> & Partial<AppSession>>) {
  sessionsStore().setSessions(sessions as AppSession[]);
}

describe('loadGitStatus — pullRequest mirror into the sessions pool', () => {
  beforeEach(() => {
    setKimiClientDeps({ t: (key) => key });
    sessionsStore().setSessions([]);
    filesStore().clearSessionGitStatus('s1');
    filesStore().clearSessionGitStatus('archived-away');
  });

  afterEach(() => {
    resetClientApi();
    resetKimiClientDeps();
  });

  it('mirrors a fresh PR onto the pooled session so the sidebar chip updates', async () => {
    initClientApi(createFakeKimiWebApi({ getGitStatus: vi.fn().mockResolvedValue(gitStatus(OPEN_PR)) } as never));
    seedSessions([{ id: 's1', pullRequest: null }]);

    await loadGitStatus('s1');

    expect(filesStore().gitStatusBySession['s1']?.pullRequest).toEqual(OPEN_PR);
    expect(sessionsStore().sessions[0]!.pullRequest).toEqual({
      number: 12,
      state: 'open',
      url: 'https://github.com/o/r/pull/12',
    });
  });

  it('clears the pooled PR when the branch no longer has one', async () => {
    initClientApi(createFakeKimiWebApi({ getGitStatus: vi.fn().mockResolvedValue(gitStatus(null)) } as never));
    seedSessions([
      { id: 's1', pullRequest: { number: 12, state: 'open', url: 'https://github.com/o/r/pull/12' } },
    ]);

    await loadGitStatus('s1');

    expect(sessionsStore().sessions[0]!.pullRequest).toBeNull();
  });

  it('keeps the session object identity when the PR is unchanged (no pool churn)', async () => {
    initClientApi(createFakeKimiWebApi({ getGitStatus: vi.fn().mockResolvedValue(gitStatus(OPEN_PR)) } as never));
    const pooled = {
      id: 's1',
      pullRequest: { number: 12, state: 'open', url: 'https://github.com/o/r/pull/12' } as const,
    };
    seedSessions([pooled]);

    const before = sessionsStore().sessions[0];
    await loadGitStatus('s1');

    expect(sessionsStore().sessions[0]).toBe(before);
  });

  it('narrows an unrecognized PR state to null instead of guessing', async () => {
    initClientApi(createFakeKimiWebApi({
      getGitStatus: vi.fn().mockResolvedValue(gitStatus({ number: 3, state: 'draft', url: 'https://github.com/o/r/pull/3' })),
    } as never));
    seedSessions([{ id: 's1', pullRequest: null }]);

    await loadGitStatus('s1');

    expect(sessionsStore().sessions[0]!.pullRequest).toBeNull();
  });

  it('leaves the pool untouched when the request fails', async () => {
    initClientApi(createFakeKimiWebApi({ getGitStatus: vi.fn().mockRejectedValue(new Error('404')) } as never));
    seedSessions([{ id: 's1', pullRequest: null }]);

    await loadGitStatus('s1');

    expect(filesStore().gitStatusBySession['s1']).toBeUndefined();
    expect(sessionsStore().sessions[0]!.pullRequest).toBeNull();
  });

  it('is a no-op for a session that is no longer pooled', async () => {
    initClientApi(createFakeKimiWebApi({ getGitStatus: vi.fn().mockResolvedValue(gitStatus(OPEN_PR)) } as never));
    seedSessions([{ id: 's1' }]);

    await loadGitStatus('archived-away');

    expect(sessionsStore().sessions).toHaveLength(1);
    expect(sessionsStore().sessions[0]!.id).toBe('s1');
  });
});

describe('loadGitStatus, what the Changes view can say', () => {
  const answered = gitStatus(null);

  beforeEach(() => {
    setKimiClientDeps({ t: (key) => key });
    seedSessions([{ id: 's1' }]);
    filesStore().clearSessionGitStatus('s1');
  });

  afterEach(() => {
    resetClientApi();
    resetKimiClientDeps();
  });

  it.each([
    { name: 'the session folder', root: undefined },
    { name: 'another folder', root: '/b' },
  ])('tells reading, failed and read apart for $name', async ({ root }) => {
    const options = root === undefined ? undefined : { root };
    const reading = () => filesStore().gitStatusReading('s1', root);
    const answer = Promise.withResolvers<GitStatusResult>();
    const getGitStatus = vi.fn().mockRejectedValueOnce(new Error('timed out')).mockReturnValueOnce(answer.promise);
    initClientApi(createFakeKimiWebApi({ getGitStatus } as never));
    expect(reading()).toBe('loading');

    await loadGitStatus('s1', options);
    expect(reading()).toBe('failed');

    const retried = loadGitStatus('s1', options);
    expect(reading()).toBe('loading');
    answer.resolve(answered);
    await retried;
    expect(reading()).toBe('ready');
  });

  it('reports a failed refresh and keeps the last result', async () => {
    initClientApi(createFakeKimiWebApi({ getGitStatus: vi.fn().mockResolvedValueOnce(answered).mockRejectedValueOnce(new Error('timed out')) } as never));
    await loadGitStatus('s1');
    await loadGitStatus('s1');
    expect(filesStore().gitStatusReading('s1')).toBe('failed');
    expect(filesStore().gitStatusBySession['s1']).toEqual(answered);
  });

  it('does not call a folder without git a failure', async () => {
    const error = new DaemonApiError({ code: FS_GIT_UNAVAILABLE_CODE, msg: 'not a git work tree', requestId: 'r1' });
    initClientApi(createFakeKimiWebApi({ getGitStatus: vi.fn().mockRejectedValue(error) } as never));
    await loadGitStatus('s1');
    expect(filesStore().gitStatusReading('s1')).toBe('unavailable');
  });

  it('calls it a failure when git cannot read the repository', async () => {
    const error = new DaemonApiError({ code: FS_GIT_UNAVAILABLE_CODE, msg: 'index file corrupt', requestId: 'r1', details: { reason: 'git_failed' } });
    initClientApi(createFakeKimiWebApi({ getGitStatus: vi.fn().mockRejectedValue(error) } as never));
    await loadGitStatus('s1');
    expect(filesStore().gitStatusReading('s1')).toBe('failed');
  });

  it('ignores the failure of a request a newer one replaced', async () => {
    const older = Promise.withResolvers<GitStatusResult>();
    initClientApi(createFakeKimiWebApi({ getGitStatus: vi.fn().mockReturnValueOnce(older.promise).mockResolvedValueOnce(answered) } as never));
    const first = loadGitStatus('s1');
    await loadGitStatus('s1');
    older.reject(new Error('timed out'));
    await first;
    expect(filesStore().gitStatusReading('s1')).toBe('ready');
  });
});
