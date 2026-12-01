import { afterEach, beforeEach, describe, expect, it } from 'bun:test';

import type { FetchLike } from '#/_base/utils/fetchLike';
import {
  SuperAgentConfigSchema,
  superAgentFromToml,
} from '#/features/superAgent/configSection';
import {
  GITHUB_DEFAULT_BASE_URL,
  GITHUB_DEFAULT_REQUEST_TIMEOUT_MS,
  GITHUB_REPLY_MARKER_PREFIX,
  githubSource,
  type GitHubCursor,
} from '#/features/superAgent/sources/github';
import {
  SourceConfigError,
  SourceSendError,
  type SourceContext,
  type SourceCursor,
} from '#/features/superAgent/sources/kind';

const REPO = 'acme/widgets';
const ME = 'kimi-agent';
const NOW = 1_700_000_000_000;

interface FetchCall {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | undefined;
}

interface FakeGitHub {
  readonly fetch: FetchLike;
  readonly calls: FetchCall[];
}

function fakeGitHub(handler: (call: FetchCall) => Response | Promise<Response>): FakeGitHub {
  const calls: FetchCall[] = [];
  const fetch: FetchLike = (input, init = {}) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers = (init.headers ?? {}) as Readonly<Record<string, string>>;
    const call: FetchCall = {
      url,
      method: init.method ?? 'GET',
      headers,
      body: typeof init.body === 'string' ? init.body : undefined,
    };
    calls.push(call);
    return Promise.resolve(handler(call));
  };
  return { fetch, calls };
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function hangingFetch(): { readonly fetch: FetchLike; readonly aborted: () => boolean } {
  let aborted = false;
  const fetch: FetchLike = (_input, init = {}) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init.signal;
      const fail = (): void => {
        aborted = true;
        reject(new Error('the request was aborted'));
      };
      if (signal?.aborted === true) {
        fail();
        return;
      }
      signal?.addEventListener('abort', fail, { once: true });
    });
  return { fetch, aborted: () => aborted };
}

interface ContextOptions {
  readonly config?: Readonly<Record<string, unknown>>;
  readonly cursor?: SourceCursor;
  readonly threads?: readonly string[];
  readonly now?: number;
  readonly fetch: FetchLike;
}

function context(options: ContextOptions): SourceContext {
  return {
    instanceId: 'gh',
    config: options.config ?? { repo: REPO, token: 'ghp_test', me: ME },
    now: options.now ?? NOW,
    fetch: options.fetch,
    ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
    ...(options.threads === undefined ? {} : { threads: options.threads }),
  };
}

function comment(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 1001,
    body: `hey @${ME} please fix this`,
    created_at: '2026-11-29T00:00:00Z',
    user: { login: 'alice', type: 'User' },
    issue_url: `https://api.github.com/repos/${REPO}/issues/42`,
    html_url: `https://github.com/${REPO}/issues/42#issuecomment-1001`,
    ...overrides,
  };
}

function issue(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    number: 7,
    title: 'Crash on start',
    body: '',
    created_at: '2026-11-29T00:00:00Z',
    user: { login: 'alice', type: 'User' },
    html_url: `https://github.com/${REPO}/issues/7`,
    ...overrides,
  };
}

function pullRequest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    number: 42,
    state: 'open',
    merged: false,
    head: { sha: 'abc123def456' },
    ...overrides,
  };
}

function reviewComment(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 9001,
    body: 'This branch is wrong',
    path: 'src/app.ts',
    line: 12,
    created_at: '2026-11-29T00:00:00Z',
    user: { login: 'alice', type: 'User' },
    html_url: `https://github.com/${REPO}/pull/42#discussion_r9001`,
    ...overrides,
  };
}

function review(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 9101,
    body: '',
    state: 'APPROVED',
    submitted_at: '2026-11-29T00:00:00Z',
    user: { login: 'alice', type: 'User' },
    html_url: `https://github.com/${REPO}/pull/42#pullrequestreview-9101`,
    ...overrides,
  };
}

function checkRun(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 501,
    name: 'build',
    status: 'completed',
    conclusion: 'failure',
    html_url: `https://github.com/${REPO}/runs/501`,
    ...overrides,
  };
}

interface PullRequestFixture {
  readonly pull?: Record<string, unknown>;
  readonly comments: readonly Record<string, unknown>[];
  readonly reviews: readonly Record<string, unknown>[];
  readonly checks: readonly Record<string, unknown>[];
}

function fakePullRequest(fixture: PullRequestFixture): FakeGitHub {
  return fakeGitHub((call) => {
    if (call.url.includes('/pulls/42/comments')) return jsonResponse(fixture.comments);
    if (call.url.includes('/pulls/42/reviews')) return jsonResponse(fixture.reviews);
    if (call.url.includes('/check-runs')) {
      return jsonResponse({ total_count: fixture.checks.length, check_runs: fixture.checks });
    }
    if (call.url.endsWith('/pulls/42')) return jsonResponse(fixture.pull ?? pullRequest());
    return jsonResponse([]);
  });
}

function pullRequestConfig(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    repo: REPO,
    token: 'ghp_test',
    me: ME,
    backfill: true,
    issues: false,
    ...overrides,
  };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the operation to reject, but it resolved');
}

let savedToken: string | undefined;
let savedAltToken: string | undefined;

beforeEach(() => {
  savedToken = process.env['GITHUB_TOKEN'];
  savedAltToken = process.env['GH_TOKEN'];
  delete process.env['GITHUB_TOKEN'];
  delete process.env['GH_TOKEN'];
});

afterEach(() => {
  delete process.env['GITHUB_TOKEN'];
  delete process.env['GH_TOKEN'];
  if (savedToken !== undefined) process.env['GITHUB_TOKEN'] = savedToken;
  if (savedAltToken !== undefined) process.env['GH_TOKEN'] = savedAltToken;
});

describe('github polling', () => {
  it('emits an addressed mention comment as a trigger', async () => {
    const { fetch, calls } = fakeGitHub((call) =>
      call.url.includes('/issues/comments') ? jsonResponse([comment()]) : jsonResponse([]),
    );

    const result = await githubSource.poll(
      context({ fetch, config: { repo: REPO, token: 'ghp_test', me: ME, backfill: true } }),
    );

    expect(result.triggers).toHaveLength(1);
    expect(result.triggers[0]).toMatchObject({
      id: 'gh:comment:1001',
      source: 'gh',
      externalId: 'comment:1001',
      threadKey: `${REPO}#42`,
      actor: { source: 'gh', id: 'alice', name: 'alice' },
      human: true,
      addressed: 'mention',
      body: `hey @${ME} please fix this`,
      meta: { kind: 'comment', issue: 42, bot: false },
    });
    expect(result.issues).toEqual([]);
    const commentCall = calls.find((call) => call.url.includes('/issues/comments'));
    expect(commentCall?.url.startsWith(GITHUB_DEFAULT_BASE_URL)).toBe(true);
    expect(commentCall?.url).toContain('direction=asc');
    expect(commentCall?.headers['Authorization']).toBe('Bearer ghp_test');
    expect(commentCall?.headers['X-GitHub-Api-Version']).toBe('2022-11-28');
  });

  it('filters self comments and keeps bots, subscribed threads and mentions', async () => {
    const payload = [
      comment({ id: 1, user: { login: ME, type: 'User' } }),
      comment({
        id: 2,
        body: 'unrelated chatter',
        issue_url: 'https://api.github.com/x/issues/43',
      }),
      comment({ id: 3, body: 'chatter', issue_url: 'https://api.github.com/x/issues/44' }),
      comment({ id: 4, body: `ping @${ME}`, user: { login: 'renovate[bot]', type: 'Bot' } }),
    ];
    const { fetch } = fakeGitHub((call) =>
      call.url.includes('/issues/comments') ? jsonResponse(payload) : jsonResponse([]),
    );

    const result = await githubSource.poll(
      context({
        fetch,
        config: { repo: REPO, token: 'ghp_test', me: ME, backfill: true },
        threads: [`${REPO}#44`],
      }),
    );

    expect(result.triggers.map((trigger) => trigger.externalId)).toEqual([
      'comment:3',
      'comment:4',
    ]);
    expect(result.triggers[0]).toMatchObject({ addressed: false, human: true });
    expect(result.triggers[1]).toMatchObject({
      addressed: 'mention',
      human: false,
      meta: { bot: true },
    });
  });

  it('ignores the agent reply marker even when "me" is unset', async () => {
    const payload = [
      comment({
        id: 11,
        body: `Fixed by #99\n\n${GITHUB_REPLY_MARKER_PREFIX}ticket-1:reply:1 -->`,
        user: { login: 'some-bot-account', type: 'User' },
        issue_url: 'https://api.github.com/x/issues/43',
      }),
      comment({ id: 12, body: 'a real follow-up', issue_url: 'https://api.github.com/x/issues/43' }),
    ];
    const { fetch } = fakeGitHub((call) =>
      call.url.includes('/issues/comments') ? jsonResponse(payload) : jsonResponse([]),
    );

    const result = await githubSource.poll(
      context({
        fetch,
        config: { repo: REPO, token: 'ghp_test', backfill: true },
        threads: [`${REPO}#43`],
      }),
    );

    expect(result.triggers.map((trigger) => trigger.externalId)).toEqual(['comment:12']);
  });

  it('does not treat a longer login as a mention of the agent', async () => {
    const { fetch } = fakeGitHub((call) =>
      call.url.includes('/issues/comments')
        ? jsonResponse([comment({ body: `@${ME}-extra please look` })])
        : jsonResponse([]),
    );

    const result = await githubSource.poll(
      context({ fetch, config: { repo: REPO, token: 'ghp_test', me: ME, backfill: true } }),
    );

    expect(result.triggers).toEqual([]);
  });

  it('never emits an unaddressed comment under commentsOn=mention', async () => {
    const { fetch } = fakeGitHub((call) =>
      call.url.includes('/issues/comments')
        ? jsonResponse([comment({ body: 'hello' })])
        : jsonResponse([]),
    );

    const result = await githubSource.poll(
      context({
        fetch,
        config: { repo: REPO, token: 'ghp_test', me: ME, backfill: true, commentsOn: 'mention' },
        threads: [`${REPO}#42`],
      }),
    );

    expect(result.triggers).toEqual([]);
  });

  it('advances the cursor and dedupes comments across polls', async () => {
    const { fetch, calls } = fakeGitHub((call) =>
      call.url.includes('/issues/comments') ? jsonResponse([comment()]) : jsonResponse([]),
    );
    const config = {
      repo: REPO,
      token: 'ghp_test',
      me: ME,
      backfill: true,
      issues: false,
      pullRequests: false,
    };

    const first = await githubSource.poll(context({ fetch, config }));
    expect(first.triggers).toHaveLength(1);
    const cursor = first.cursor as GitHubCursor;
    expect(typeof cursor.commentsSince).toBe('string');

    const second = await githubSource.poll(context({ fetch, config, cursor }));
    expect(second.triggers).toEqual([]);
    expect(second.issues).toEqual([]);
    const since = cursor.commentsSince;
    if (since === undefined) throw new Error('missing commentsSince');
    expect(calls[1]?.url).toContain(`since=${encodeURIComponent(since)}`);
  });

  it('baselines the first poll without backfill and emits only newer comments', async () => {
    const comments = [comment({ id: 1, created_at: '2020-01-01T00:00:00Z' })];
    const { fetch } = fakeGitHub((call) =>
      call.url.includes('/issues/comments') ? jsonResponse(comments) : jsonResponse([]),
    );
    const config = { repo: REPO, token: 'ghp_test', me: ME, issues: false, pullRequests: false };

    const first = await githubSource.poll(context({ fetch, config }));
    expect(first.triggers).toEqual([]);
    const cursor = first.cursor as GitHubCursor;
    expect(cursor.commentsSince).toBe(new Date(NOW - 5_000).toISOString());

    comments.push(comment({ id: 2, created_at: new Date(NOW).toISOString() }));
    const second = await githubSource.poll(context({ fetch, config, cursor }));

    expect(second.triggers.map((trigger) => trigger.externalId)).toEqual(['comment:2']);
    expect(second.triggers[0]?.addressed).toBe('mention');
  });

  it('emits new issues and pull requests with stable external ids', async () => {
    const payload = [
      issue(),
      issue({
        number: 8,
        title: 'Add parser',
        body: `please @${ME}`,
        user: { login: 'renovate[bot]', type: 'Bot' },
        pull_request: { url: 'https://api.github.com/x/pulls/8' },
        html_url: `https://github.com/${REPO}/pull/8`,
      }),
    ];
    const { fetch } = fakeGitHub((call) =>
      call.url.includes('/issues/comments') ? jsonResponse([]) : jsonResponse(payload),
    );

    const result = await githubSource.poll(
      context({
        fetch,
        config: { repo: REPO, token: 'ghp_test', me: ME, backfill: true, comments: false },
      }),
    );

    expect(result.triggers.map((trigger) => trigger.externalId)).toEqual([
      'issue:7:opened',
      'pr:8:opened',
    ]);
    expect(result.triggers[0]).toMatchObject({
      addressed: false,
      human: true,
      body: 'Crash on start',
      threadKey: `${REPO}#7`,
      meta: { kind: 'issue', number: 7 },
    });
    expect(result.triggers[1]).toMatchObject({
      addressed: 'mention',
      human: false,
      body: `Add parser\n\nplease @${ME}`,
      threadKey: `${REPO}#8`,
      meta: { kind: 'pull_request', number: 8 },
    });
  });

  it('treats an issue or pull request assigned to the agent as addressed', async () => {
    const payload = [
      issue({ assignees: [{ login: ME }] }),
      issue({ number: 8, title: 'Someone else', assignees: [{ login: 'bob' }] }),
      issue({
        number: 9,
        title: 'Assigned pull request',
        assignees: [{ login: ME }],
        pull_request: { url: 'https://api.github.com/x/pulls/9' },
      }),
    ];
    const { fetch } = fakeGitHub((call) =>
      call.url.includes('/issues/comments') ? jsonResponse([]) : jsonResponse(payload),
    );

    const result = await githubSource.poll(
      context({
        fetch,
        config: {
          repo: REPO,
          token: 'ghp_test',
          me: ME,
          backfill: true,
          comments: false,
        },
      }),
    );

    expect(result.triggers.map((trigger) => trigger.externalId)).toEqual([
      'issue:7:opened',
      'issue:8:opened',
      'pr:9:opened',
    ]);
    expect(result.triggers[0]).toMatchObject({ addressed: 'direct', meta: { assigned: true } });
    expect(result.triggers[1]).toMatchObject({ addressed: false });
    expect(result.triggers[1]?.meta?.['assigned']).toBeUndefined();
    expect(result.triggers[2]).toMatchObject({
      threadKey: `${REPO}#9`,
      addressed: 'direct',
      meta: { kind: 'pull_request', assigned: true },
    });
  });

  it('does not match assignees when "me" is unset', async () => {
    const { fetch } = fakeGitHub((call) =>
      call.url.includes('/issues/comments')
        ? jsonResponse([])
        : jsonResponse([issue({ assignees: [{ login: ME }] })]),
    );

    const result = await githubSource.poll(
      context({
        fetch,
        config: {
          repo: REPO,
          token: 'ghp_test',
          backfill: true,
          comments: false,
          pullRequests: false,
        },
      }),
    );

    expect(result.triggers).toHaveLength(1);
    expect(result.triggers[0]?.addressed).toBe(false);
    expect(result.triggers[0]?.meta?.['assigned']).toBeUndefined();
  });

  it('honours the issue and pull request switches', async () => {
    const payload = [issue(), issue({ number: 8, title: 'PR only', pull_request: { url: 'x' } })];
    const pullOnly = fakeGitHub((call) =>
      call.url.includes('/issues/comments') ? jsonResponse([]) : jsonResponse(payload),
    );

    const result = await githubSource.poll(
      context({
        fetch: pullOnly.fetch,
        config: {
          repo: REPO,
          token: 'ghp_test',
          me: ME,
          backfill: true,
          comments: false,
          issues: false,
        },
      }),
    );
    expect(result.triggers.map((trigger) => trigger.externalId)).toEqual(['pr:8:opened']);

    const disabled = fakeGitHub(() => jsonResponse([]));
    const empty = await githubSource.poll(
      context({
        fetch: disabled.fetch,
        config: {
          repo: REPO,
          token: 'ghp_test',
          me: ME,
          comments: false,
          issues: false,
          pullRequests: false,
        },
      }),
    );
    expect(empty.triggers).toEqual([]);
    expect(disabled.calls).toEqual([]);
  });

  it('records 429 backoff metadata and stops polling during the backoff', async () => {
    const { fetch, calls } = fakeGitHub(() =>
      jsonResponse({ message: 'slow down' }, 429, { 'retry-after': '60' }),
    );
    const config = { repo: REPO, token: 'ghp_test', me: ME };

    const first = await githubSource.poll(context({ fetch, config }));
    expect(first.triggers).toEqual([]);
    expect(first.backoffUntil).toBe(NOW + 60_000);
    expect(first.cursor['backoffUntil']).toBe(NOW + 60_000);
    expect(first.issues[0]?.key).toBe('github:rate-limit');
    expect(calls).toHaveLength(1);

    const second = await githubSource.poll(
      context({ fetch, config, cursor: first.cursor, now: NOW + 1_000 }),
    );
    expect(second.triggers).toEqual([]);
    expect(second.backoffUntil).toBe(NOW + 60_000);
    expect(calls).toHaveLength(1);
  });

  it('reads the reset header of a secondary rate limit', async () => {
    const resetSeconds = Math.floor(NOW / 1000) + 120;
    const { fetch } = fakeGitHub(() =>
      jsonResponse({ message: 'rate limit' }, 403, {
        'x-ratelimit-reset': String(resetSeconds),
        'x-ratelimit-remaining': '0',
      }),
    );

    const result = await githubSource.poll(
      context({ fetch, config: { repo: REPO, token: 'ghp_test', me: ME } }),
    );

    expect(result.backoffUntil).toBe(resetSeconds * 1_000);
  });

  it('reports HTTP failures as health issues without throwing', async () => {
    const { fetch } = fakeGitHub((call) =>
      call.url.includes('/issues/comments')
        ? jsonResponse({ message: 'boom' }, 500)
        : jsonResponse([]),
    );

    const result = await githubSource.poll(
      context({ fetch, config: { repo: REPO, token: 'ghp_test', me: ME } }),
    );

    expect(result.triggers).toEqual([]);
    expect(result.issues.map((entry) => entry.key)).toEqual(['github:comments']);
    expect(result.issues[0]?.detail).toContain('500');
  });

  it('reports a missing token without calling GitHub', async () => {
    const { fetch, calls } = fakeGitHub(() => jsonResponse([]));

    const result = await githubSource.poll(context({ fetch, config: { repo: REPO } }));

    expect(calls).toEqual([]);
    expect(result.triggers).toEqual([]);
    expect(result.issues[0]?.key).toBe('github:token');
  });

  it('reads the token from the environment when the config has none', async () => {
    process.env['GITHUB_TOKEN'] = 'env-token';
    const { fetch, calls } = fakeGitHub((call) =>
      call.url.includes('/issues/comments') ? jsonResponse([]) : jsonResponse([]),
    );

    await githubSource.poll(context({ fetch, config: { repo: REPO, backfill: true } }));

    expect(calls.length).toBeGreaterThan(0);
    expect(calls[0]?.headers['Authorization']).toBe('Bearer env-token');
  });

  it('aborts a hung poll request after the configured timeout', async () => {
    const hung = hangingFetch();
    const started = Date.now();

    const result = await githubSource.poll(
      context({
        fetch: hung.fetch,
        config: { repo: REPO, token: 'ghp_test', me: ME, timeoutMs: 25, backfill: true },
      }),
    );

    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result.triggers).toEqual([]);
    expect(result.issues.map((entry) => entry.key)).toEqual([
      'github:comments',
      'github:issues',
    ]);
    expect(result.issues[0]?.detail).toContain('timed out after 25 ms');
    expect(hung.aborted()).toBe(true);
  });

  it('aborts a stalled response body after the configured timeout', async () => {
    const fetch: FetchLike = () =>
      Promise.resolve(
        new Response(new ReadableStream({ start() {} }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );

    const result = await githubSource.poll(
      context({
        fetch,
        config: { repo: REPO, token: 'ghp_test', me: ME, timeoutMs: 25, backfill: true },
      }),
    );

    expect(result.triggers).toEqual([]);
    expect(result.issues[0]?.key).toBe('github:comments');
    expect(result.issues[0]?.detail).toContain('timed out after 25 ms');
  });
});

describe('github pull request state polling', () => {
  const config = {
    repo: REPO,
    token: 'ghp_test',
    me: ME,
    comments: false,
    issues: false,
  };

  it('reports a merged pull request for a tracked thread', async () => {
    const { fetch, calls } = fakeGitHub((call) =>
      call.url.endsWith('/pulls/42')
        ? jsonResponse({
            number: 42,
            state: 'closed',
            merged: true,
            merged_at: '2026-11-29T00:00:00Z',
          })
        : jsonResponse([]),
    );

    const result = await githubSource.poll(
      context({ fetch, config, threads: [`${REPO}#42`] }),
    );

    expect(result.pullRequests).toEqual([{ threadKey: `${REPO}#42`, state: 'merged' }]);
    expect(calls.map((call) => call.url)).toContain(
      `${GITHUB_DEFAULT_BASE_URL}/repos/${REPO}/pulls/42`,
    );
  });

  it('reports a closed pull request once and keeps it in the cursor', async () => {
    const { fetch, calls } = fakeGitHub((call) =>
      call.url.endsWith('/pulls/42')
        ? jsonResponse({ number: 42, state: 'closed', merged: false })
        : jsonResponse([]),
    );

    const first = await githubSource.poll(context({ fetch, config, threads: [`${REPO}#42`] }));
    expect(first.pullRequests).toEqual([{ threadKey: `${REPO}#42`, state: 'closed' }]);
    expect(first.cursor['pullRequests']).toEqual({ [`${REPO}#42`]: 'closed' });

    const second = await githubSource.poll(
      context({ fetch, config, threads: [`${REPO}#42`], cursor: first.cursor }),
    );

    expect(second.pullRequests ?? []).toEqual([]);
    expect(second.cursor['pullRequests']).toEqual({ [`${REPO}#42`]: 'closed' });
    expect(calls.filter((call) => call.url.includes('/pulls/'))).toHaveLength(2);
  });

  it('ignores an open pull request and threads outside the repository', async () => {
    const { fetch, calls } = fakeGitHub((call) =>
      call.url.endsWith('/pulls/42')
        ? jsonResponse({ number: 42, state: 'open', merged: false })
        : jsonResponse([]),
    );

    const result = await githubSource.poll(
      context({
        fetch,
        config,
        threads: [`${REPO}#42`, 'other/repo#7', `${REPO}#not-a-number`],
      }),
    );

    expect(result.pullRequests ?? []).toEqual([]);
    expect(calls.filter((call) => call.url.includes('/pulls/'))).toHaveLength(1);
  });

  it('treats a missing pull request as an issue thread without an issue', async () => {
    const { fetch } = fakeGitHub((call) =>
      call.url.endsWith('/pulls/7') ? jsonResponse({ message: 'Not Found' }, 404) : jsonResponse([]),
    );

    const result = await githubSource.poll(
      context({ fetch, config, threads: [`${REPO}#7`] }),
    );

    expect(result.pullRequests ?? []).toEqual([]);
    expect(result.issues).toEqual([]);
  });

  it('does not poll pull request state when pull requests are disabled', async () => {
    const { fetch, calls } = fakeGitHub(() => jsonResponse([]));

    const result = await githubSource.poll(
      context({
        fetch,
        config: { repo: REPO, token: 'ghp_test', me: ME, comments: false, issues: false, pullRequests: false },
        threads: [`${REPO}#42`],
      }),
    );

    expect(result.pullRequests ?? []).toEqual([]);
    expect(calls).toEqual([]);
  });
});

describe('github pull request reviews', () => {
  const threads = [`${REPO}#42`];

  it('emits review thread comments on the tracked pull request', async () => {
    const { fetch } = fakePullRequest({
      comments: [
        reviewComment(),
        reviewComment({ id: 9002, body: `@${ME} please re-check`, path: 'src/b.ts', line: 3 }),
      ],
      reviews: [],
      checks: [],
    });

    const result = await githubSource.poll(
      context({ fetch, config: pullRequestConfig(), threads }),
    );

    expect(result.triggers.map((trigger) => trigger.externalId)).toEqual([
      'review-comment:9001',
      'review-comment:9002',
    ]);
    expect(result.triggers[0]).toMatchObject({
      id: 'gh:review-comment:9001',
      source: 'gh',
      externalId: 'review-comment:9001',
      threadKey: `${REPO}#42`,
      actor: { source: 'gh', id: 'alice', name: 'alice' },
      human: true,
      addressed: false,
      body: 'This branch is wrong',
      meta: { kind: 'review_comment', issue: 42, path: 'src/app.ts', line: 12, bot: false },
    });
    expect(result.triggers[1]).toMatchObject({ addressed: 'mention', human: true });
    expect(result.issues).toEqual([]);
  });

  it('summarises review approvals and change requests', async () => {
    const { fetch } = fakePullRequest({
      comments: [],
      reviews: [
        review(),
        review({
          id: 9102,
          state: 'CHANGES_REQUESTED',
          body: 'Please fix the parse error',
          user: { login: 'bob', type: 'User' },
        }),
        review({ id: 9103, state: 'PENDING', body: 'still drafting' }),
      ],
      checks: [],
    });

    const result = await githubSource.poll(
      context({ fetch, config: pullRequestConfig(), threads }),
    );

    expect(result.triggers.map((trigger) => trigger.externalId)).toEqual([
      'review:9101',
      'review:9102',
    ]);
    expect(result.triggers[0]).toMatchObject({
      threadKey: `${REPO}#42`,
      human: true,
      addressed: false,
      body: 'Approved the pull request',
      meta: { kind: 'review', state: 'approved', issue: 42, bot: false },
    });
    expect(result.triggers[1]?.body).toBe('Requested changes:\n\nPlease fix the parse error');
    expect(result.triggers[1]?.meta?.['state']).toBe('changes_requested');
  });

  it('marks bot reviews as non-human candidates', async () => {
    const { fetch } = fakePullRequest({
      comments: [],
      reviews: [
        review({
          id: 9104,
          state: 'COMMENTED',
          body: 'Looks fine overall',
          user: { login: 'coderabbit[bot]', type: 'Bot' },
        }),
      ],
      checks: [],
    });

    const result = await githubSource.poll(
      context({ fetch, config: pullRequestConfig(), threads }),
    );

    expect(result.triggers).toHaveLength(1);
    expect(result.triggers[0]).toMatchObject({
      externalId: 'review:9104',
      actor: { source: 'gh', id: 'coderabbit[bot]', name: 'coderabbit[bot]' },
      human: false,
      addressed: false,
      meta: { kind: 'review', state: 'commented', bot: true },
    });
  });

  it('dedupes review comments and reviews across polls', async () => {
    const { fetch } = fakePullRequest({
      comments: [reviewComment()],
      reviews: [review()],
      checks: [],
    });
    const config = pullRequestConfig();

    const first = await githubSource.poll(context({ fetch, config, threads }));
    expect(first.triggers.map((trigger) => trigger.externalId)).toEqual([
      'review-comment:9001',
      'review:9101',
    ]);
    const cursor = first.cursor as GitHubCursor;
    expect(typeof cursor.reviewCommentsSince).toBe('string');
    expect(typeof cursor.reviewsSince).toBe('string');

    const second = await githubSource.poll(context({ fetch, config, cursor, threads }));
    expect(second.triggers).toEqual([]);
    expect(second.issues).toEqual([]);
  });
});

describe('github check runs', () => {
  const threads = [`${REPO}#42`];

  it('reports a failing head commit once and records the aggregate', async () => {
    const fixture = {
      comments: [],
      reviews: [],
      checks: [
        checkRun(),
        checkRun({ id: 502, name: 'lint', conclusion: 'success' }),
        checkRun({ id: 503, name: 'e2e', conclusion: 'cancelled' }),
      ],
    };
    const { fetch, calls } = fakePullRequest(fixture);
    const config = pullRequestConfig({ comments: false });

    const first = await githubSource.poll(context({ fetch, config, threads }));

    expect(first.triggers).toHaveLength(1);
    expect(first.triggers[0]).toMatchObject({
      id: 'gh:checks:abc123def456:failure:501,503',
      externalId: 'checks:abc123def456:failure:501,503',
      threadKey: `${REPO}#42`,
      actor: { source: 'gh', id: 'github-actions', name: 'GitHub Actions' },
      human: false,
      addressed: false,
      meta: { kind: 'check_run', sha: 'abc123def456', conclusion: 'failure', failed: ['build', 'e2e'] },
    });
    expect(first.triggers[0]?.body).toContain('build (failure)');
    expect(first.triggers[0]?.body).toContain('e2e (cancelled)');
    expect(first.cursor['checks']).toEqual({
      [`${REPO}#42`]: { sha: 'abc123def456', conclusion: 'failure', checks: ['501', '503'] },
    });
    expect(
      calls.some((call) => call.url.includes('/commits/abc123def456/check-runs')),
    ).toBe(true);

    const second = await githubSource.poll(
      context({ fetch, config, cursor: first.cursor, threads }),
    );

    expect(second.triggers).toEqual([]);
    expect(second.issues).toEqual([]);
    expect(second.cursor['checks']).toEqual(first.cursor['checks']);
  });

  it('reports a passing rerun after a failure once', async () => {
    const checks = [checkRun(), checkRun({ id: 502, name: 'lint', conclusion: 'success' })];
    const { fetch } = fakePullRequest({ comments: [], reviews: [], checks });
    const config = pullRequestConfig({ comments: false });

    const failing = await githubSource.poll(context({ fetch, config, threads }));
    expect(failing.triggers).toHaveLength(1);

    checks[0] = checkRun({ conclusion: 'success' });
    const passed = await githubSource.poll(
      context({ fetch, config, cursor: failing.cursor, threads }),
    );

    expect(passed.triggers).toHaveLength(1);
    expect(passed.triggers[0]).toMatchObject({
      externalId: 'checks:abc123def456:success:',
      human: false,
      meta: { kind: 'check_run', conclusion: 'success', failed: [] },
    });
    expect(passed.triggers[0]?.body).toContain('checks passed');
    expect(passed.cursor['checks']).toEqual({
      [`${REPO}#42`]: { sha: 'abc123def456', conclusion: 'success', checks: [] },
    });

    const again = await githubSource.poll(
      context({ fetch, config, cursor: passed.cursor, threads }),
    );
    expect(again.triggers).toEqual([]);
  });

  it('maps a cancelled or timed-out aggregate to the thread', async () => {
    const { fetch } = fakePullRequest({
      comments: [],
      reviews: [],
      checks: [checkRun({ id: 601, name: 'deploy', conclusion: 'timed_out' })],
    });

    const result = await githubSource.poll(
      context({ fetch, config: pullRequestConfig({ comments: false }), threads }),
    );

    expect(result.triggers).toHaveLength(1);
    expect(result.triggers[0]).toMatchObject({
      externalId: 'checks:abc123def456:timed_out:601',
      threadKey: `${REPO}#42`,
      meta: { kind: 'check_run', conclusion: 'timed_out' },
    });
    expect(result.triggers[0]?.body).toContain('deploy (timed_out)');
  });

  it('does not announce a success it never saw fail', async () => {
    const { fetch } = fakePullRequest({
      comments: [],
      reviews: [],
      checks: [checkRun({ conclusion: 'success' })],
    });
    const config = pullRequestConfig({ comments: false });

    const first = await githubSource.poll(context({ fetch, config, threads }));
    expect(first.triggers).toEqual([]);

    const second = await githubSource.poll(
      context({ fetch, config, cursor: first.cursor, threads }),
    );
    expect(second.triggers).toEqual([]);
  });
});

describe('github replies', () => {
  it('posts a reply with an idempotency marker and treats the rerun as a duplicate', async () => {
    const posted: string[] = [];
    const existing: Record<string, unknown>[] = [];
    const { fetch, calls } = fakeGitHub((call) => {
      if (call.method === 'POST') {
        const body = JSON.parse(call.body ?? '{}') as { body: string };
        posted.push(body.body);
        const created = comment({ id: 5001, body: body.body, user: { login: ME, type: 'User' } });
        existing.push(created);
        return jsonResponse(created, 201);
      }
      if (call.url.includes('/issues/42/comments')) return jsonResponse(existing);
      return jsonResponse([]);
    });
    const send = githubSource.send;
    if (send === undefined) throw new Error('github source must support replies');
    const message = {
      threadKey: `${REPO}#42`,
      body: 'Fixed by #99',
      idempotencyKey: 'ticket-1:reply:1',
    };

    const first = await send(context({ fetch }), message);

    expect(first).toEqual({ externalId: 'comment:5001', duplicate: false, at: NOW });
    expect(posted).toEqual([`Fixed by #99\n\n${GITHUB_REPLY_MARKER_PREFIX}ticket-1:reply:1 -->`]);

    const second = await send(context({ fetch }), message);

    expect(second).toEqual({ externalId: 'comment:5001', duplicate: true, at: NOW });
    expect(posted).toHaveLength(1);
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
  });

  it('does not treat a marker from another user as an existing reply', async () => {
    const marker = `${GITHUB_REPLY_MARKER_PREFIX}spoofed-key -->`;
    const existing = [
      comment({
        id: 6001,
        body: `a pre-seeded marker\n\n${marker}`,
        user: { login: 'mallory', type: 'User' },
      }),
    ];
    const posted: string[] = [];
    const { fetch } = fakeGitHub((call) => {
      if (call.method === 'POST') {
        const body = JSON.parse(call.body ?? '{}') as { body: string };
        posted.push(body.body);
        return jsonResponse(
          comment({ id: 6002, body: body.body, user: { login: ME, type: 'User' } }),
          201,
        );
      }
      return jsonResponse(existing);
    });
    const send = githubSource.send;
    if (send === undefined) throw new Error('github source must support replies');

    const result = await send(context({ fetch }), {
      threadKey: `${REPO}#42`,
      body: 'the real reply',
      idempotencyKey: 'spoofed-key',
    });

    expect(result.duplicate).toBe(false);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toContain('the real reply');
  });

  it('does not dedupe a user marker when "me" is unset', async () => {
    const marker = `${GITHUB_REPLY_MARKER_PREFIX}k -->`;
    const existing = [
      comment({ id: 6101, body: marker, user: { login: 'mallory', type: 'User' } }),
    ];
    const posted: string[] = [];
    const { fetch } = fakeGitHub((call) => {
      if (call.method === 'POST') {
        const body = JSON.parse(call.body ?? '{}') as { body: string };
        posted.push(body.body);
        return jsonResponse(comment({ id: 6102, body: body.body }), 201);
      }
      return jsonResponse(existing);
    });
    const send = githubSource.send;
    if (send === undefined) throw new Error('github source must support replies');

    const result = await send(
      context({ fetch, config: { repo: REPO, token: 'ghp_test' } }),
      { threadKey: `${REPO}#42`, body: 'reply without me', idempotencyKey: 'k' },
    );

    expect(result.duplicate).toBe(false);
    expect(posted).toHaveLength(1);
  });

  it('treats a marker authored by the agent account as the existing reply', async () => {
    const marker = `${GITHUB_REPLY_MARKER_PREFIX}k -->`;
    const existing = [
      comment({ id: 6301, body: marker, user: { login: ME, type: 'User' } }),
    ];
    const { fetch, calls } = fakeGitHub(() => jsonResponse(existing));
    const send = githubSource.send;
    if (send === undefined) throw new Error('github source must support replies');

    const result = await send(context({ fetch }), {
      threadKey: `${REPO}#42`,
      body: 'body',
      idempotencyKey: 'k',
    });

    expect(result).toEqual({ externalId: 'comment:6301', duplicate: true, at: NOW });
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
  });

  it('treats a marker from a configured bot as the existing reply', async () => {
    const marker = `${GITHUB_REPLY_MARKER_PREFIX}k -->`;
    const existing = [
      comment({ id: 6201, body: marker, user: { login: 'release-bot', type: 'User' } }),
    ];
    const { fetch, calls } = fakeGitHub(() => jsonResponse(existing));
    const send = githubSource.send;
    if (send === undefined) throw new Error('github source must support replies');

    const result = await send(
      context({
        fetch,
        config: { repo: REPO, token: 'ghp_test', me: ME, bots: ['release-bot'] },
      }),
      { threadKey: `${REPO}#42`, body: 'body', idempotencyKey: 'k' },
    );

    expect(result.duplicate).toBe(true);
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
  });

  it('rejects a thread key that carries no issue number', async () => {
    const { fetch, calls } = fakeGitHub(() => jsonResponse([]));
    const send = githubSource.send;
    if (send === undefined) throw new Error('github source must support replies');

    const error = await rejection(
      send(context({ fetch }), { threadKey: 'not-a-thread', body: 'x', idempotencyKey: 'k' }),
    );

    expect(error).toBeInstanceOf(SourceSendError);
    expect((error as SourceSendError).retryable).toBe(false);
    expect(calls).toEqual([]);
  });

  it('surfaces a rate-limited reply as retryable with a delay', async () => {
    const { fetch } = fakeGitHub((call) => {
      if (call.method === 'POST') {
        return jsonResponse({ message: 'slow down' }, 429, { 'retry-after': '30' });
      }
      return jsonResponse([]);
    });
    const send = githubSource.send;
    if (send === undefined) throw new Error('github source must support replies');

    const error = await rejection(
      send(context({ fetch }), {
        threadKey: `${REPO}#42`,
        body: 'x',
        idempotencyKey: 'k',
      }),
    );

    expect(error).toBeInstanceOf(SourceSendError);
    expect((error as SourceSendError).retryable).toBe(true);
    expect((error as SourceSendError).retryAfterMs).toBe(30_000);
  });

  it('surfaces a hung reply as a retryable timeout', async () => {
    const hung = hangingFetch();
    const send = githubSource.send;
    if (send === undefined) throw new Error('github source must support replies');

    const error = await rejection(
      send(
        context({
          fetch: hung.fetch,
          config: { repo: REPO, token: 'ghp_test', me: ME, timeoutMs: 25 },
        }),
        { threadKey: `${REPO}#42`, body: 'x', idempotencyKey: 'k' },
      ),
    );

    expect(error).toBeInstanceOf(SourceSendError);
    expect((error as SourceSendError).retryable).toBe(true);
    expect((error as SourceSendError).message).toContain('timed out after 25 ms');
    expect(hung.aborted()).toBe(true);
  });
});

describe('github config', () => {
  it('normalises the mention handle and defaults', () => {
    expect(githubSource.parseConfig({ repo: REPO, me: ME })).toMatchObject({
      repo: REPO,
      baseUrl: GITHUB_DEFAULT_BASE_URL,
      mention: `@${ME}`,
      comments: true,
      commentsOn: 'thread',
      issues: true,
      pullRequests: true,
      perPage: 50,
      backfill: false,
    });
    expect(githubSource.parseConfig({ repo: REPO, mention: 'builder' })).toMatchObject({
      mention: '@builder',
    });
  });

  it('rejects an invalid repo, commentsOn or perPage', () => {
    expect(() => githubSource.parseConfig({})).toThrow(SourceConfigError);
    expect(() => githubSource.parseConfig({ repo: 'not-a-repo' })).toThrow(SourceConfigError);
    expect(() => githubSource.parseConfig({ repo: REPO, commentsOn: 'everything' })).toThrow(
      SourceConfigError,
    );
    expect(() => githubSource.parseConfig({ repo: REPO, perPage: 500 })).toThrow(SourceConfigError);
  });

  it('defaults the request timeout and rejects a non-positive one', () => {
    expect(githubSource.parseConfig({ repo: REPO })).toMatchObject({
      timeoutMs: GITHUB_DEFAULT_REQUEST_TIMEOUT_MS,
    });
    expect(githubSource.parseConfig({ repo: REPO, timeoutMs: 1_500 })).toMatchObject({
      timeoutMs: 1_500,
    });
    expect(() => githubSource.parseConfig({ repo: REPO, timeoutMs: 0 })).toThrow(SourceConfigError);
  });

  it('accepts timeout_ms in the superagent github section', () => {
    const raw = superAgentFromToml({ github: { repo: REPO, timeout_ms: 1_500 } });
    const parsed = SuperAgentConfigSchema.parse(raw);

    expect(parsed.github?.timeoutMs).toBe(1_500);
    expect(
      SuperAgentConfigSchema.safeParse({ github: { repo: REPO, timeoutMs: 0 } }).success,
    ).toBe(false);
    expect(
      SuperAgentConfigSchema.safeParse({ github: { repo: REPO, timeoutMs: 1.5 } }).success,
    ).toBe(false);
  });
});
