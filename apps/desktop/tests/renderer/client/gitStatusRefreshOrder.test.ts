import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { AppSession, GitStatusEntry } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { useWorkspaceFiles } from '../../../src/renderer/client/composables/useWorkspaceFiles';
import { filesStore } from '../../../src/renderer/client/stores/files';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';

const first = 'project-session';
const second = 'other-session';
const root = '/workspace/checkout';
const { loadGitStatus } = useWorkspaceFiles();
const previous: GitStatusEntry = {
  branch: 'main', ahead: 0, behind: 0, additions: 1, deletions: 0,
  entries: { 'README.md': 'modified' }, pullRequest: null,
};
const current: GitStatusEntry = {
  ...previous,
  additions: 2,
  entries: { ...previous.entries, 'notes.txt': 'added' },
  pullRequest: { number: 7, state: 'open', url: 'https://example.com/review/7' },
};

beforeEach(() => {
  setKimiClientDeps({ t: (key) => key });
  sessionsStore().setSessions([{ id: first }, { id: second }] as AppSession[]);
});

afterEach(() => {
  for (const id of [first, second]) filesStore().clearSessionGitStatus(id);
  sessionsStore().setSessions([]);
  resetClientApi();
  resetKimiClientDeps();
});

function twoRefreshes() {
  const older = Promise.withResolvers<GitStatusEntry>();
  const newer = Promise.withResolvers<GitStatusEntry>();
  const getGitStatus = vi.fn().mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
  initClientApi(createFakeKimiWebApi({ getGitStatus }));
  return { older, newer };
}

for (const options of [undefined, { root }]) {
  const label = options === undefined ? 'default' : 'explicit';
  const status = () => options ? filesStore().gitStatusForRoot(first, root) : filesStore().gitStatusBySession[first];

  it(`keeps the new files and PR state when an older ${label} root request returns last`, async () => {
    const { older, newer } = twoRefreshes();
    const a = loadGitStatus(first, options);
    const b = loadGitStatus(first, options);
    newer.resolve(current);
    await b;
    expect(status()).toEqual(current);
    older.resolve(previous);
    await a;
    expect(status()).toEqual(current);
    expect(sessionsStore().sessions.find((s) => s.id === first)?.pullRequest).toEqual(options ? undefined : current.pullRequest);
  });

  it(`never restores a cleared ${label} checkout while the next refresh is pending`, async () => {
    const { older, newer } = twoRefreshes();
    const a = loadGitStatus(first, options);
    filesStore().clearSessionGitStatus(first);
    const b = loadGitStatus(first, options);
    older.resolve(previous);
    await a;
    expect(status()).toBeUndefined();
    newer.resolve(current);
    await b;
    expect(status()).toEqual(current);
  });
}

it('keeps default and explicitly selected checkout refreshes independent', async () => {
  const { older, newer } = twoRefreshes();
  const a = loadGitStatus(first);
  const b = loadGitStatus(first, { root });
  newer.resolve(previous);
  await b;
  older.resolve(current);
  await a;
  expect(filesStore().gitStatusBySession[first]).toEqual(current);
  expect(filesStore().gitStatusForRoot(first, root)).toEqual(previous);
});

it('clearing one session invalidates its pending refresh without affecting another session', async () => {
  const { older, newer } = twoRefreshes();
  const a = loadGitStatus(first);
  const b = loadGitStatus(second);
  filesStore().clearSessionGitStatus(first);
  older.resolve(current);
  newer.resolve(previous);
  await Promise.all([a, b]);
  expect(filesStore().gitStatusBySession[first]).toBeUndefined();
  expect(sessionsStore().sessions.find((s) => s.id === first)?.pullRequest).toBeUndefined();
  expect(filesStore().gitStatusBySession[second]).toEqual(previous);
});

for (const ending of ['aborted', 'failed']) {
  it(`keeps the last known status when the newer request is ${ending} and a stale result arrives`, async () => {
    filesStore().setSessionGitStatus(first, current);
    const { older, newer } = twoRefreshes();
    const controller = new AbortController();
    const a = loadGitStatus(first);
    const b = loadGitStatus(first, { signal: controller.signal });
    if (ending === 'aborted') {
      controller.abort();
      newer.resolve(previous);
    } else {
      newer.reject(new Error('offline'));
    }
    await b;
    older.resolve(previous);
    await a;
    expect(filesStore().gitStatusBySession[first]).toEqual(current);
  });
}
