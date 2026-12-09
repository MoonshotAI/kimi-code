import { afterEach, describe, expect, it, mock } from 'bun:test';

import { DaemonKimiWebApi } from '../src/api/daemon/client';

const identity = {
  clientId: 'web_t',
  clientName: 't',
  clientVersion: '0',
  clientUiMode: 'web',
};

const originalFetch = globalThis.fetch;

function makeApi(): DaemonKimiWebApi {
  return new DaemonKimiWebApi({ origin: 'http://test.local', identity });
}

function envelope(data: unknown): Response {
  return new Response(JSON.stringify({ code: 0, msg: '', data, request_id: 'req_t' }), {
    status: 200,
  });
}

function installFetch(data: unknown) {
  const response = envelope(data);
  const fetchMock = mock(
    (_input: RequestInfo | URL, _init?: RequestInit) => Promise.resolve(response),
  );
  globalThis.fetch = fetchMock as typeof fetch;
  return fetchMock;
}

const wireWorktree = {
  path: '/repo/wt',
  name: 'wt',
  head: 'abc',
  branch: 'feat',
  missing: false,
  managed: true,
};

const wireListing = {
  repo_root: '/repo',
  current_checkout_root: '/repo',
  bare: false,
  repo_branch: 'main',
  repo_head: 'def',
  worktrees: [wireWorktree],
};

const wireCheck = {
  path: '/repo/wt',
  missing: false,
  branch: 'feat',
  uncommitted_files: 2,
  unique_commits: 1,
  open_session_ids: ['s1'],
  closed_session_count: 3,
  has_submodules: true,
  locked: false,
};

const wireSession = {
  id: 'ses_1',
  title: '',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  activity: 'idle',
  pending_interaction: 'none',
  archived: false,
  cwd: '/repo/wt',
  workspace_id: 'ws_1',
  metadata: {},
};

describe('DaemonKimiWebApi worktrees', () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('lists worktrees and maps snake_case fields', async () => {
    const fetchMock = installFetch(wireListing);

    const listing = await makeApi().listWorktrees('ws_1');

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://test.local/api/v1/workspaces/ws_1/worktrees');
    expect(init?.method).toBe('GET');
    expect(listing).toMatchObject({
      repoRoot: '/repo',
      currentCheckoutRoot: '/repo',
      repoBranch: 'main',
      worktrees: [{ path: '/repo/wt', name: 'wt', branch: 'feat', managed: true }],
    });
  });

  it('creates a worktree with the optional name/base/branch body', async () => {
    const fetchMock = installFetch({
      worktree: wireWorktree,
      repo_root: '/repo',
      source_root: '/repo',
      cwd: '/repo/wt',
      cwd_fallback: false,
      copied_files: ['.env'],
      source_dirty: true,
    });

    const created = await makeApi().createWorktree('ws_1', {
      name: 'wt',
      base: 'main',
      branch: 'feat',
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://test.local/api/v1/workspaces/ws_1/worktrees');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({ name: 'wt', base: 'main', branch: 'feat' });
    expect(created).toMatchObject({
      cwd: '/repo/wt',
      cwdFallback: false,
      copiedFiles: ['.env'],
      sourceDirty: true,
      worktree: { path: '/repo/wt' },
    });
  });

  it('inspects a removal and maps the counts', async () => {
    const fetchMock = installFetch(wireCheck);

    const check = await makeApi().inspectWorktreeRemoval('ws_1', {
      path: '/repo/wt',
      deleteBranch: true,
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://test.local/api/v1/workspaces/ws_1/worktrees:inspect-removal');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({ path: '/repo/wt', delete_branch: true });
    expect(check).toMatchObject({
      uncommittedFiles: 2,
      uniqueCommits: 1,
      openSessionIds: ['s1'],
      closedSessionCount: 3,
      hasSubmodules: true,
      locked: false,
    });
  });

  it('removes a worktree with a count discard and force', async () => {
    const fetchMock = installFetch({ deleted: true });

    const result = await makeApi().removeWorktree('ws_1', {
      path: '/repo/wt',
      discard: { uncommittedFiles: 2, uniqueCommits: 1 },
      force: true,
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://test.local/api/v1/workspaces/ws_1/worktrees:remove');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({
      path: '/repo/wt',
      discard: { uncommitted_files: 2, unique_commits: 1 },
      force: true,
    });
    expect(result).toEqual({ deleted: true });
  });

  it('moves a session with the work_dir body', async () => {
    const fetchMock = installFetch(wireSession);

    const session = await makeApi().moveSession('ses_1', '/repo/wt');

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://test.local/api/v1/sessions/ses_1:move');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({ work_dir: '/repo/wt' });
    expect(session).toMatchObject({ id: 'ses_1', cwd: '/repo/wt', workspaceId: 'ws_1' });
  });
});
