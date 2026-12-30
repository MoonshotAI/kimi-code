import { afterEach, beforeEach, describe, expect, it, vi, onTestFinished, test as base, type Mock } from 'vitest';

import type { Event } from '#/_base/event';
import type { PullRequestDetails, PullRequestDetailsLookup } from '#/app/git/git';
import { IGitService } from '#/app/git/git';
import { ISessionEventBus } from '#/app/event/eventBus';
import { ToolCallStarted, ToolResultEvent } from '#/agent/toolExecutor/toolExecutorEvents';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import type { ProjectThreadPullRequestLink, ProjectThreadRecord } from '#/features/project/projectTypes';
import { ThreadPullRequestTracker, extractPullRequestLinks } from '#/features/project/threadPullRequests';

import { projectEngineFixtures, type ProjectEngineFixtures } from './projectEngine';

type Handler = (event: never) => void;

class FakeToolBus {
  private readonly handlers = new Map<string, Set<Handler>>();

  readonly eventBus = {
    _serviceBrand: undefined as never,
    subscribe: (cls: { readonly type: string } | string, handler: Handler) => {
      const type = typeof cls === 'string' ? cls : cls.type;
      let set = this.handlers.get(type);
      if (set === undefined) {
        set = new Set();
        this.handlers.set(type, set);
      }
      set.add(handler);
      return { dispose: () => { set.delete(handler); } };
    },
  };

  emit(cls: typeof ToolCallStarted | typeof ToolResultEvent, payload: Record<string, unknown>): void {
    const event = new cls(payload as never);
    for (const handler of this.handlers.get(cls.type) ?? []) handler(event as never);
  }

  listenerCount(): number {
    let total = 0;
    for (const set of this.handlers.values()) total += set.size;
    return total;
  }
}

function threadRecord(id: string, overrides: Partial<ProjectThreadRecord> = {}): ProjectThreadRecord {
  return {
    id,
    title: id,
    brief: `Do ${id}`,
    status: 'working',
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function foundPr(number: number, state: PullRequestDetails['state'] = 'open', title = `PR ${number}`): PullRequestDetailsLookup {
  return {
    status: 'found',
    pullRequest: { number, url: `https://github.com/acme/repo/pull/${number}`, title, state },
  };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 20; index += 1) {
    await Promise.resolve();
  }
}

describe('extractPullRequestLinks', () => {
  it('extracts GitHub PR and GitLab MR URLs with normalization and excludes /pull/new and non-entities', () => {
    const links = extractPullRequestLinks([
      'Created https://github.com/acme/repo/pull/123.',
      'https://github.com/acme/repo/pull/new/feature',
      'https://ghe.corp.test/org/subrepo/pull/7?tab=files',
      'MR: https://gitlab.example.com/group/sub/proj/-/merge_requests/45/',
      'https://gitlab.example.com/group/sub/proj/-/merge_requests/45?foo=bar',
      'http://not-a-pr.test/foo/bar',
      'file:///tmp/x',
    ].join('\n'));
    expect(links).toEqual([
      { url: 'https://github.com/acme/repo/pull/123', kind: 'pr', number: 123 },
      { url: 'https://ghe.corp.test/org/subrepo/pull/7', kind: 'pr', number: 7 },
      { url: 'https://gitlab.example.com/group/sub/proj/-/merge_requests/45', kind: 'mr', number: 45 },
    ]);
  });
});

describe('ThreadPullRequestTracker', () => {
  let bus: FakeToolBus;
  let records: Map<string, ProjectThreadRecord>;
  let parents: Map<string, string>;
  let gitPr: Mock<(cwd: string, selector?: string) => Promise<PullRequestDetailsLookup>>;
  let gitMr: Mock<(cwd: string, url: string) => Promise<PullRequestDetailsLookup>>;
  let readText: Mock<(path: string) => Promise<string>>;
  let persistLinks: Mock<(threadId: string, links: readonly ProjectThreadPullRequestLink[]) => Promise<void>>;
  let onDidChange: Mock<() => void>;
  let trackers: ThreadPullRequestTracker[];
  let toolSeq: number;

  beforeEach(() => {
    vi.useFakeTimers();
    bus = new FakeToolBus();
    records = new Map([['t1', threadRecord('t1')], ['t2', threadRecord('t2', { updatedAt: 2000 })]]);
    parents = new Map();
    gitPr = vi.fn(async () => foundPr(77));
    gitMr = vi.fn(async (): Promise<PullRequestDetailsLookup> => ({ status: 'found', pullRequest: { number: 45, url: 'https://gitlab.com/g/p/-/merge_requests/45', state: 'open', title: 'MR' } }));
    readText = vi.fn(async () => '');
    persistLinks = vi.fn(async (threadId: string, links: readonly ProjectThreadPullRequestLink[]) => {
      const current = records.get(threadId);
      if (current !== undefined) records.set(threadId, { ...current, linkedPullRequests: links });
    });
    onDidChange = vi.fn();
    trackers = [];
    toolSeq = 0;
  });

  afterEach(() => {
    for (const tracker of trackers) tracker.dispose();
    vi.useRealTimers();
  });

  function makeTracker(): ThreadPullRequestTracker {
    const tracker = new ThreadPullRequestTracker({
      eventBus: bus.eventBus as never,
      git: { pullRequestDetails: gitPr, mergeRequestDetails: gitMr },
      fs: { readText },
      sessionCwd: '/repo',
      getThread: (id) => records.get(id),
      listThreads: () => [...records.values()],
      threadIdOf: (agentId) => {
        if (records.has(agentId)) return agentId;
        return parents.get(agentId);
      },
      persistLinks: persistLinks as never,
      onDidChange,
    });
    trackers.push(tracker);
    return tracker;
  }

  async function runBash(command: string, output: string, opts: { agentId?: string; isError?: boolean; cwd?: string } = {}): Promise<void> {
    const agentId = opts.agentId ?? 't1';
    const toolCallId = `tc-${++toolSeq}`;
    bus.emit(ToolCallStarted, {
      agentId,
      origin: 'loop',
      turnId: 1,
      toolCallId,
      name: 'Bash',
      args: { command, ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }) },
    });
    bus.emit(ToolResultEvent, {
      agentId,
      origin: 'loop',
      turnId: 1,
      toolCallId,
      output,
      ...(opts.isError === true ? { isError: true } : {}),
    });
    await vi.advanceTimersByTimeAsync(0);
    await flush();
  }

  it('binds PR URLs from successful gh pr commands and MR URLs from glab mr create, excluding errors and /pull/new', async () => {
    const tracker = makeTracker();
    await runBash('gh pr create --title x', 'https://github.com/acme/repo/pull/101\nhttps://github.com/acme/repo/pull/new/feat');
    await runBash('gh pr create --title y', 'https://github.com/acme/repo/pull/999', { isError: true });
    await runBash('gh pr merge 102 --squash', 'Merged: https://github.com/acme/repo/pull/102');
    await runBash('gh pr comment 103', 'https://github.com/acme/repo/pull/103#issuecomment-1');
    await runBash('glab mr create --fill', 'Created https://gitlab.com/group/sub/proj/-/merge_requests/55');

    expect(records.get('t1')?.linkedPullRequests?.map((link) => link.url)).toEqual([
      'https://github.com/acme/repo/pull/101',
      'https://github.com/acme/repo/pull/102',
      'https://github.com/acme/repo/pull/103',
      'https://gitlab.com/group/sub/proj/-/merge_requests/55',
    ]);
    await flush();
    expect(gitMr).toHaveBeenCalledWith(expect.any(String), 'https://gitlab.com/group/sub/proj/-/merge_requests/55');
  });

  it('attributes helper agent Bash calls to their owning thread and ignores coordinator main and non-thread agents', async () => {
    parents.set('helper-1', 't2');
    const tracker = makeTracker();
    await runBash('gh pr create', 'https://github.com/acme/repo/pull/11', { agentId: 'helper-1' });
    await runBash('gh pr create', 'https://github.com/acme/repo/pull/12', { agentId: MAIN_AGENT_ID });
    await runBash('gh pr create', 'https://github.com/acme/repo/pull/13', { agentId: 'other-agent' });

    expect(records.get('t2')?.linkedPullRequests).toEqual([
      { url: 'https://github.com/acme/repo/pull/11', kind: 'pr', number: 11 },
    ]);
    expect(records.get('t1')?.linkedPullRequests).toBeUndefined();
  });

  it('reads full persisted output from output_path when the event output was truncated and deduplicates URLs', async () => {
    const tracker = makeTracker();
    const fullUrl = 'https://github.com/acme/repo/pull/321';
    readText.mockResolvedValueOnce(`long log...\n${fullUrl}\n`);
    const persisted = `Tool output exceeded 50000 characters; the full output was saved to a file.\noutput_path: /tmp/spill-1.log\n`;
    await runBash('gh pr edit 321', persisted);
    await runBash('gh pr comment 321', `https://github.com/acme/repo/pull/321/\n${fullUrl}?utm=1`);

    expect(readText).toHaveBeenCalledWith('/tmp/spill-1.log');
    expect(records.get('t1')?.linkedPullRequests).toEqual([{ url: fullUrl, kind: 'pr', number: 321 }]);
  });

  it('caps linked pull requests per thread at 20', async () => {
    const existing = Array.from({ length: 20 }, (_, index) => ({
      url: `https://github.com/acme/repo/pull/${index + 1}`,
      kind: 'pr' as const,
      number: index + 1,
    }));
    records.set('t1', threadRecord('t1', { linkedPullRequests: existing }));
    makeTracker();
    await runBash('gh pr create', 'https://github.com/acme/repo/pull/500');
    expect(records.get('t1')?.linkedPullRequests).toHaveLength(20);
  });

  it('binds open PR after git push via current-branch lookup and retries up to 5 times only in the same cwd', async () => {
    makeTracker();
    const queuedBranchResponses: PullRequestDetailsLookup[] = [{ status: 'none', pullRequest: null }];
    gitPr.mockImplementation(async (_cwd: string, selector?: string) => {
      if (selector === undefined) {
        return queuedBranchResponses.shift() ?? { status: 'none', pullRequest: null };
      }
      const number = Number(selector.split('/').pop());
      return foundPr(number, 'open', `PR ${number}`);
    });
    const branchCalls = (): number => gitPr.mock.calls.filter((args) => args.length === 1).length;

    await runBash('git push -u origin HEAD', 'branch pushed', { cwd: '/repo/sub' });
    expect(branchCalls()).toBe(1);
    expect(records.get('t1')?.linkedPullRequests).toBeUndefined();

    await runBash('pnpm test', 'ok', { cwd: '/repo/sub' });
    await runBash('git status', 'clean', { cwd: '/repo/other' });
    expect(branchCalls()).toBe(1);

    queuedBranchResponses.push(foundPr(404));
    await runBash('git log -1', 'abc', { cwd: '/repo/sub' });
    expect(branchCalls()).toBe(2);
    expect(records.get('t1')?.linkedPullRequests).toEqual([
      { url: 'https://github.com/acme/repo/pull/404', kind: 'pr', number: 404 },
    ]);
    await runBash('git status', 'ok', { cwd: '/repo/sub' });
    expect(branchCalls()).toBe(2);

    queuedBranchResponses.push({ status: 'none', pullRequest: null });
    await runBash('git push', 'pushed again', { cwd: '/repo/sub' });
    const afterNewPush = branchCalls();
    for (let index = 0; index < 5; index += 1) {
      await runBash('curl -s https://example.test', 'ok', { cwd: '/repo/other' });
      await runBash('gh pr view --json url', 'none', { cwd: '/repo/sub' });
    }
    expect(branchCalls()).toBe(afterNewPush + 5);
    await runBash('git status', 'ok', { cwd: '/repo/sub' });
    expect(branchCalls()).toBe(afterNewPush + 5);
  });

  it('binds gh pr checkout number lookup and does not create pending retries when gh is unavailable on push', async () => {
    gitPr.mockImplementation(async (_cwd: string, selector?: string) =>
      selector === '42' ? foundPr(42, 'draft') : { status: 'unavailable', pullRequest: null });
    makeTracker();
    await runBash('gh pr checkout 42', 'Switched to branch');
    expect(gitPr).toHaveBeenCalledWith('/repo', '42');
    expect(records.get('t1')?.linkedPullRequests?.[0]?.url).toBe('https://github.com/acme/repo/pull/42');

    gitPr.mockClear();
    await runBash('git push', 'pushed');
    await runBash('git status', 'ok');
    expect(gitPr).toHaveBeenCalledTimes(1);
  });

  it('maps four states and starts with state null before the first lookup completes', async () => {
    let release!: (value: PullRequestDetailsLookup) => void;
    gitPr.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const tracker = makeTracker();
    records.set('t1', threadRecord('t1', {
      status: 'done',
      linkedPullRequests: [
        { url: 'https://github.com/acme/repo/pull/1', kind: 'pr', number: 1 },
      ],
    }));
    tracker.refreshDue();
    expect(tracker.summariesOf('t1')).toEqual([
      { url: 'https://github.com/acme/repo/pull/1', kind: 'pr', number: 1, state: null },
    ]);
    release({ status: 'found', pullRequest: { number: 1, url: 'https://github.com/acme/repo/pull/1', state: 'draft', title: 'Draft PR' } });
    await flush();
    expect(tracker.summariesOf('t1')).toEqual([
      { url: 'https://github.com/acme/repo/pull/1', kind: 'pr', number: 1, title: 'Draft PR', state: 'draft' },
    ]);
  });

  it('refreshes open/draft every 60s (even when thread is done), merged after 10min, and never writes state to disk', async () => {
    records.set('t1', threadRecord('t1', {
      status: 'done',
      linkedPullRequests: [
        { url: 'https://github.com/acme/repo/pull/1', kind: 'pr', number: 1 },
        { url: 'https://github.com/acme/repo/pull/2', kind: 'pr', number: 2 },
      ],
    }));
    gitPr.mockImplementation(async (_cwd: string, selector?: string) =>
      selector?.endsWith('/2') ? foundPr(2, 'merged', 'Merged PR') : foundPr(1, 'open', 'Open PR'));
    const tracker = makeTracker();
    tracker.refreshDue();
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    expect(gitPr).toHaveBeenCalledTimes(2);
    expect(persistLinks).not.toHaveBeenCalled();

    gitPr.mockClear();
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(gitPr.mock.calls.map((call) => call[1])).toEqual(['https://github.com/acme/repo/pull/1']);

    gitPr.mockClear();
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    await flush();
    expect(gitPr.mock.calls.map((call) => call[1])).toContain('https://github.com/acme/repo/pull/2');
  });

  it('keeps last-known snapshot on failure with backoff and cools down unavailable providers for 5 minutes', async () => {
    records.set('t1', threadRecord('t1', {
      linkedPullRequests: [
        { url: 'https://github.com/acme/repo/pull/1', kind: 'pr', number: 1 },
        { url: 'https://github.com/acme/repo/pull/2', kind: 'pr', number: 2 },
      ],
    }));
    let mode: 'ok' | 'fail' | 'unavailable' = 'ok';
    gitPr.mockImplementation(async () => {
      if (mode === 'ok') return foundPr(1, 'open', 'Known title');
      if (mode === 'unavailable') return { status: 'unavailable' as const, pullRequest: null };
      return { status: 'failed' as const, pullRequest: null, error: 'HTTP 502' };
    });
    const tracker = makeTracker();
    tracker.refreshDue();
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    expect(tracker.summariesOf('t1')?.[0]).toMatchObject({ state: 'open', title: 'Known title' });

    mode = 'fail';
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(tracker.summariesOf('t1')?.[0]).toMatchObject({ state: 'open', title: 'Known title' });
    const callsAfterFail = gitPr.mock.calls.length;
    tracker.refreshDue();
    await vi.advanceTimersByTimeAsync(59_000);
    await flush();
    expect(gitPr.mock.calls.length).toBe(callsAfterFail);

    mode = 'unavailable';
    await vi.advanceTimersByTimeAsync(1_000);
    await flush();
    const callsWhenUnavailable = gitPr.mock.calls.length;
    tracker.refreshDue();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    await flush();
    expect(gitPr.mock.calls.length).toBe(callsWhenUnavailable);
  });

  it('disposes subscriptions and timers so no refresh or binding happens after dispose', async () => {
    const tracker = makeTracker();
    expect(bus.listenerCount()).toBe(2);
    expect(vi.getTimerCount()).toBe(1);
    tracker.dispose();
    expect(bus.listenerCount()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    records.set('t1', threadRecord('t1', { linkedPullRequests: [{ url: 'https://github.com/acme/repo/pull/1', kind: 'pr', number: 1 }] }));
    tracker.refreshDue();
    await runBash('gh pr create', 'https://github.com/acme/repo/pull/9');
    await vi.advanceTimersByTimeAsync(120_000);
    await flush();
    expect(gitPr).not.toHaveBeenCalled();
    expect(persistLinks).not.toHaveBeenCalled();
  });
});

const engineTest = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

describe('SessionThreadsService pull request persistence', () => {
  engineTest('auto-binds via session tool events with keepTime, stores URLs only in threads.json, and survives restart', async ({ open }) => {
    const engine = await open();
    const t1 = await engine.create('PR worker', { autoStart: false });
    const t2 = await engine.create('Newer sibling', { autoStart: false });
    const orderBefore = (await engine.threads.list()).map((item) => item.id);
    const updatedBefore = engine.thread(t1.id).updatedAt;
    const updatedNewerBefore = engine.thread(t2.id).updatedAt;

    const git = engine.get(IGitService);
    const detailsSpy = vi.spyOn(git, 'pullRequestDetails').mockResolvedValue({
      status: 'found',
      pullRequest: { number: 88, url: 'https://github.com/acme/repo/pull/88', title: 'Auto linked PR', state: 'open' },
    });
    onTestFinished(() => detailsSpy.mockRestore());

    const bus = engine.session.accessor.get(ISessionEventBus);
    const ctx = { agentId: t1.id, generation: 1, space: {} as never };
    bus.activateAgent(ctx);
    const publishBash = (agentId: string, toolCallId: string, command: string, output: string, isError?: boolean) => {
      bus.publish(new ToolCallStarted({ agentId, origin: 'loop', turnId: 1, toolCallId, name: 'Bash', args: { command } }), ctx);
      bus.publish(new ToolResultEvent({ agentId, origin: 'loop', turnId: 1, toolCallId, output, ...(isError ? { isError: true } : {}) }), ctx);
    };

    publishBash(t1.id, 'call-ok', 'gh pr create --title test', 'https://github.com/acme/repo/pull/88');
    await vi.waitFor(async () => {
      const stored = (await engine.stored()).threads.find((item) => item.id === t1.id);
      expect(stored?.linkedPullRequests).toHaveLength(1);
    });
    const storedLink = (await engine.stored()).threads.find((item) => item.id === t1.id)!.linkedPullRequests![0]!;
    expect(storedLink).toEqual({ url: 'https://github.com/acme/repo/pull/88', kind: 'pr', number: 88 });
    expect(Object.keys(storedLink).toSorted()).toEqual(['kind', 'number', 'url']);

    expect(engine.thread(t1.id).updatedAt).toBe(updatedBefore);
    expect(engine.thread(t2.id).updatedAt).toBe(updatedNewerBefore);
    expect((await engine.threads.list()).map((item) => item.id)).toEqual(orderBefore);

    await vi.waitFor(() => {
      expect(engine.threads.pullRequestsOf(t1.id)).toEqual([
        { url: 'https://github.com/acme/repo/pull/88', kind: 'pr', number: 88, title: 'Auto linked PR', state: 'open' },
      ]);
    });

    let prChangeCount = 0;
    const sub = engine.threads.onDidChangePullRequests(() => { prChangeCount += 1; });
    detailsSpy.mockResolvedValue({
      status: 'found',
      pullRequest: { number: 88, url: 'https://github.com/acme/repo/pull/88', title: 'Merged now', state: 'merged' },
    });
    const internal = engine.threads as unknown as {
      pullRequestTracker: { refreshDue: () => void; statuses: Map<string, { nextAttemptAt: number }> };
    };
    internal.pullRequestTracker.statuses.get('https://github.com/acme/repo/pull/88')!.nextAttemptAt = 0;
    engine.threads.refreshPullRequests();
    await vi.waitFor(() => expect(engine.threads.pullRequestsOf(t1.id)?.[0]?.state).toBe('merged'));
    await vi.waitFor(() => expect(prChangeCount).toBeGreaterThan(0));
    sub.dispose();
    expect(prChangeCount).toBeGreaterThan(0);
    expect(engine.thread(t1.id).updatedAt).toBe(updatedBefore);

    bus.deactivateAgent(ctx);
    await engine.restart();
    await engine.threads.ready;
    expect(engine.threads.getSync(t1.id)?.linkedPullRequests).toEqual([
      { url: 'https://github.com/acme/repo/pull/88', kind: 'pr', number: 88 },
    ]);
  });
});
