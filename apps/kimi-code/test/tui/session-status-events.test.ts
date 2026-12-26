import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GoalCompletionMessageComponent } from '#/tui/components/messages/goal-panel';
import { appendGoalQueueItem } from '#/tui/goal-queue-store';
import { setLocale } from '#/tui/i18n';
import { openUrl } from '#/utils/open-url';

import { startLiveTui, type LiveTui } from '../helpers/live-tui';

vi.mock('#/utils/open-url', () => ({ openUrl: vi.fn() }));

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  setLocale('en');
});

function occurrences(live: LiveTui, text: string): number {
  return live.screen().split(text).length - 1;
}

describe('MCP server status', () => {
  function report(live: LiveTui, name: string, status: string, detail: Record<string, unknown> = {}): void {
    live.emit({ type: 'mcp.server.status', server: { name, transport: 'stdio', status, toolCount: 0, ...detail } });
  }

  it.each([
    ['connected', { toolCount: 1 }, 'MCP server "docs" connected · 1 tool (stdio)'],
    ['connected', { toolCount: 2, transport: 'http' }, 'MCP server "docs" connected · 2 tools (http)'],
    ['failed', { error: 'spawn ENOENT' }, 'MCP server "docs" failed: spawn ENOENT'],
    ['needs-auth', {}, 'MCP server "docs" needs OAuth — run /mcp-config login docs'],
    ['disabled', {}, 'MCP server "docs" disabled'],
    ['removed', {}, 'MCP server "docs" removed'],
  ])('replaces the connecting row with the outcome: %s %j', async (status, detail, shown) => {
    const live = await startLiveTui();
    report(live, 'docs', 'pending');
    live.emit({ type: 'warning', message: 'Printed after the row.' });
    expect(live.screen()).toMatch(/MCP server "docs" connecting…[^]*Printed after the row/);

    report(live, 'docs', status, detail);

    expect(live.screen()).not.toContain('connecting…');
    expect(live.screen().indexOf(shown)).toBeGreaterThanOrEqual(0);
    expect(live.screen().indexOf(shown)).toBeLessThan(live.screen().indexOf('Printed after the row'));
    expect(live.screen()).toMatch(new RegExp(`${shown.replaceAll(/[()/]/g, String.raw`\$&`)}$`, 'm'));
  });

  it('shows one connecting row per server and one line per change', async () => {
    const live = await startLiveTui();
    report(live, 'docs', 'pending');
    report(live, 'search', 'pending');
    report(live, 'docs', 'pending', { toolCount: 1 });
    expect(occurrences(live, 'connecting…')).toBe(2);

    report(live, 'docs', 'connected', { toolCount: 1 });
    report(live, 'docs', 'connected', { toolCount: 1 });
    expect(occurrences(live, 'MCP server "docs" connected')).toBe(1);
    expect(live.state.appState.mcpServersSummary).toBe('1 connecting, 1 connected');

    report(live, 'docs', 'failed', { error: 'closed' });
    expect(occurrences(live, 'MCP server "docs"')).toBe(2);
    expect(live.state.appState.mcpServersSummary).toBe('1 failed, 1 connecting');
  });

  it('shows servers that were already known when the session opened', async () => {
    const live = await startLiveTui({
      listMcpServers: async () => [
        { name: 'docs', transport: 'stdio', status: 'connected', toolCount: 2 },
        { name: 'search', transport: 'http', status: 'failed', toolCount: 0, error: 'refused' },
      ],
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(live.screen()).toContain('MCP server "search" failed: refused');
    expect(live.state.appState.mcpServersSummary).toBe('1 failed, 1 connected');
    const before = live.screen();

    report(live, 'docs', 'connected', { toolCount: 2 });
    expect(live.screen()).toBe(before);
  });

  it('translates the summary when the language changes', async () => {
    const live = await startLiveTui();
    report(live, 'docs', 'connected', { toolCount: 1 });
    report(live, 'search', 'failed', { error: 'refused' });

    live.tui.applyLanguage('zh');

    expect(live.state.appState.mcpServersSummary).toBe('失败 1 个，已连接 1 个');
  });

  it('says so when the servers cannot be listed', async () => {
    const live = await startLiveTui({
      listMcpServers: async () => { throw new Error('service unavailable'); },
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(live.screen()).toContain('Failed to sync MCP server status: service unavailable');
  });

  it('keeps a late list of the previous session out of the new one', async () => {
    const late = Promise.withResolvers<unknown[]>();
    const listMcpServers = vi.fn(async (): Promise<unknown[]> => []).mockReturnValueOnce(late.promise);
    const live = await startLiveTui({ listMcpServers });
    await live.tui.createNewSession();
    const before = live.screen();

    late.resolve([{ name: 'docs', transport: 'stdio', status: 'failed', toolCount: 0, error: 'refused' }]);
    await vi.advanceTimersByTimeAsync(0);

    expect(live.screen()).toBe(before);
    expect(live.state.appState.mcpServersSummary).toBeNull();
  });

  it('opens the browser once for each sign-in the model starts', async () => {
    const opened = vi.mocked(openUrl);
    opened.mockClear();
    const live = await startLiveTui();
    const signIn = (toolCallId: string) =>
      ({
        type: 'tool.updated', turnId: 1, toolCallId, status: 'running', detached: false,
        fields: { 'mcp.oauth.authorization_url': { serverName: 'docs', authorizationUrl: 'https://docs.example/authorize' } },
      }) as const;

    live.emit(signIn('m1'), signIn('m1'));
    expect(opened.mock.calls).toEqual([['https://docs.example/authorize']]);

    live.emit(signIn('m2'));
    expect(opened).toHaveBeenCalledTimes(2);
  });
});

describe('context and mode shown in the footer', () => {
  function status(live: LiveTui, patch: Record<string, unknown>): void {
    live.emit({ type: 'agent.status.updated', ...patch });
  }

  it('recomputes the context share from whichever number changed', async () => {
    const live = await startLiveTui();
    status(live, { contextTokens: 50, maxContextTokens: 200 });
    expect(live.state.appState.contextUsage).toBe(0.25);

    status(live, { contextTokens: 100 });
    expect(live.state.appState.contextUsage).toBe(0.5);

    status(live, { maxContextTokens: 400 });
    expect(live.state.appState.contextUsage).toBe(0.25);

    status(live, { contextTokens: 10, contextUsage: 0.9 });
    expect(live.state.appState.contextUsage).toBe(0.9);

    status(live, { maxContextTokens: 0 });
    expect(live.state.appState.contextUsage).toBe(0);
  });

  it('changes only what the engine reported', async () => {
    const live = await startLiveTui();
    status(live, {
      contextTokens: 50,
      maxContextTokens: 200,
      planMode: true,
      swarmMode: true,
      permission: 'auto',
      model: 'k3',
      thinkingEffort: 'high',
      usage: { total: { inputOther: 1, inputCacheRead: 2, inputCacheCreation: 3, output: 4 } },
    });
    const reported = {
      contextUsage: 0.25, planMode: true, swarmMode: true, permissionMode: 'auto', model: 'k3', thinkingEffort: 'high', cumulativeTokens: 10,
    };
    expect(live.state.appState).toMatchObject(reported);

    status(live, { contextTokens: 100 });
    expect(live.state.appState).toMatchObject({ ...reported, contextUsage: 0.5 });
    status(live, { contextTokens: 50 });

    status(live, { planMode: false });

    expect(live.state.appState).toMatchObject({ ...reported, planMode: false });
  });

  it('shows the usage of the answer that just ended, from the first turn of a new session on', async () => {
    let measured = { contextTokens: 0, maxContextTokens: 256_000, contextUsage: 0 };
    const live = await startLiveTui({
      getStatus: async () => ({ model: 'k2', thinkingEffort: 'off', permission: 'manual', planMode: false, ...measured }),
    });
    const turn = async (id: number, estimate: number, reported: number): Promise<void> => {
      live.emit({ type: 'turn.started', turnId: id, origin: { kind: 'user' } });
      status(live, { contextTokens: estimate, maxContextTokens: 256_000 });
      measured = { contextTokens: reported, maxContextTokens: 256_000, contextUsage: reported / 256_000 };
      live.emit({ type: 'turn.ended', turnId: id, reason: 'completed', continuation: 'none' });
      await vi.waitFor(() => expect(live.state.appState.contextTokens).toBe(reported));
      expect(live.state.appState.contextUsage).toBe(reported / 256_000);
    };

    await turn(1, 21_800, 14_151);
    await turn(2, 14_151, 60_001);
    await turn(3, 60_001, 120_002);
    expect(live.statusLine()).toContain('context: 47% (117k/250k)');
  });
});

describe('problems reported by the engine', () => {
  it('shows a warning without stopping the turn', async () => {
    const live = await startLiveTui();
    live.emit({ type: 'turn.started', turnId: 1, origin: { kind: 'user' } });

    live.emit({ type: 'warning', message: 'AGENTS.md is too long.' });

    expect(live.screen()).toContain('Warning: AGENTS.md is too long.');
    expect(live.state.appState.streamingPhase).toBe('waiting');
  });

  it('keeps what was streamed and tells the user how to report an error', async () => {
    const live = await startLiveTui();
    live.emit(
      { type: 'turn.started', turnId: 1, origin: { kind: 'user' } },
      { type: 'turn.step.started', turnId: 1, step: 1 },
      { type: 'assistant.delta', turnId: 1, delta: 'Half an answer' },
      { type: 'error', code: 'internal', message: 'Something broke.' },
    );

    expect(live.screen()).toMatch(/Half an answer[^]*Something broke\.[^]*\/export-debug-zip/);
  });

  it('asks the user to sign in instead of asking for a report', async () => {
    const live = await startLiveTui();

    live.emit({ type: 'error', code: 'auth.login_required', message: 'token expired' });

    expect(live.screen()).toContain('/login');
    expect(live.screen()).not.toContain('/export-debug-zip');
  });
});

describe('goal progress', () => {
  const goal = {
    goalId: 'g1',
    objective: 'Fix the parser',
    status: 'active',
    turnsUsed: 2,
    tokensUsed: 1500,
    wallClockMs: 65_000,
    budget: {
      tokenBudget: null, turnBudget: null, wallClockBudgetMs: null,
      remainingTokens: null, remainingTurns: null, remainingWallClockMs: null,
      tokenBudgetReached: false, turnBudgetReached: false, wallClockBudgetReached: false, overBudget: false,
    },
  };
  const update = (snapshot: Record<string, unknown> | null, change?: Record<string, unknown>) =>
    ({ type: 'goal.updated', snapshot, change }) as const;

  it('says who paused a goal and that it was resumed', async () => {
    const live = await startLiveTui();

    live.emit(update({ ...goal, status: 'paused' }, { kind: 'lifecycle', status: 'paused', actor: 'user' }));
    expect(live.screen()).toContain('Goal paused by the user.');
    expect(live.state.appState.goal).toMatchObject({ status: 'paused' });

    live.emit(update(goal, { kind: 'lifecycle', status: 'active', actor: 'user' }));
    expect(live.screen()).toMatch(/Goal paused by the user\.[^]*Goal resumed/);
    expect(live.state.appState.goal).toMatchObject({ status: 'active' });
  });

  it('sums up a completed goal once', async () => {
    const live = await startLiveTui();

    live.emit(
      update({ ...goal, status: 'complete' }, { kind: 'completion', status: 'complete' }),
      update(null),
    );

    expect(occurrences(live, 'Goal complete')).toBe(1);
    expect(live.screen()).toContain('Worked 2 turns over 1m05s');
    expect(live.state.appState.goal).toBeNull();
  });

  it('draws a completed goal as a completion card in Chinese', async () => {
    setLocale('zh');
    const live = await startLiveTui();

    live.emit(update({ ...goal, status: 'complete' }, { kind: 'completion', status: 'complete' }));

    expect(
      live.state.transcriptContainer.children.filter(
        (child) => child instanceof GoalCompletionMessageComponent,
      ),
    ).toHaveLength(1);
  });

  const blocked = update({ ...goal, status: 'blocked' }, { kind: 'lifecycle', status: 'blocked', actor: 'model', reason: 'Needs a license key' });
  const turn = [{ type: 'turn.started', turnId: 1, origin: { kind: 'user' } }, { type: 'turn.step.started', turnId: 1, step: 1 }] as const;

  it.each([
    ['the model did not explain it', [], 1],
    ['the model explained it itself', [{ type: 'assistant.delta', turnId: 1, delta: 'I need a license key.' }], 0],
    ['a hook explained it', [{ type: 'hook.result', turnId: 1, hookEvent: 'PostToolUse', content: 'No license key.' }], 0],
  ] as const)('shows once that a goal is stuck, after the turn: %s', async (_case, explained, markers) => {
    const live = await startLiveTui();

    live.emit(...turn, ...explained, blocked);
    expect(live.screen()).not.toContain('Goal blocked');

    live.emit({ type: 'turn.ended', turnId: 1, reason: 'completed', continuation: 'none' });
    expect(occurrences(live, 'Goal blocked')).toBe(markers);
  });

  it('forgets that a goal was stuck when it goes on before the turn ends', async () => {
    const live = await startLiveTui();

    live.emit(...turn, blocked, update(goal, { kind: 'lifecycle', status: 'active', actor: 'user' }), { type: 'turn.ended', turnId: 1, reason: 'completed', continuation: 'none' });

    expect(live.screen()).not.toContain('Goal blocked');
  });

  it('mentions the next queued goal only when there is one', async () => {
    vi.useRealTimers();
    const root = await mkdtemp(join(tmpdir(), 'kimi-goal-queue-'));
    try {
      const waiting = 'The next queued goal will start only after this goal is complete.';
      const alone = await startLiveTui({ summary: { title: null, sessionDir: join(root, 'alone') } });
      const queued = await startLiveTui({ summary: { title: null, sessionDir: join(root, 'queued') } });
      await appendGoalQueueItem(queued.session, { objective: 'Write the changelog' });

      alone.emit(blocked);
      queued.emit(blocked);

      await vi.waitFor(() => { expect(occurrences(queued, waiting)).toBe(1); });
      expect(alone.screen()).not.toContain(waiting);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('adds nothing to the conversation when only the numbers changed', async () => {
    const live = await startLiveTui();

    live.emit(update({ ...goal, turnsUsed: 3 }));

    expect(live.screen()).toBe('');
    expect(live.state.appState.goal).toMatchObject({ turnsUsed: 3 });
  });
});

describe('skills and plugin commands', () => {
  it('shows a skill the model started once', async () => {
    const live = await startLiveTui();
    const activation = { type: 'skill.activated', activationId: 'act-1', skillName: 'review', trigger: 'model-tool' } as const;

    live.emit(activation, activation);
    expect(occurrences(live, 'review')).toBe(1);

    live.emit({ ...activation, activationId: 'act-2' });
    expect(occurrences(live, 'review')).toBe(2);
  });

  it('does not repeat a skill the user typed', async () => {
    const live = await startLiveTui();

    live.emit({ type: 'skill.activated', activationId: 'act-1', skillName: 'review', trigger: 'user-slash' });

    expect(live.screen()).not.toContain('review');
  });

  it('shows a plugin command with its arguments once', async () => {
    const live = await startLiveTui();
    const activation = {
      type: 'plugin_command.activated', activationId: 'act-1', pluginId: 'demo', commandName: 'deploy', commandArgs: 'to staging', trigger: 'user-slash',
    } as const;

    live.emit(activation, activation);

    expect(occurrences(live, '/demo:deploy')).toBe(1);
    expect(live.screen()).toContain('to staging');
  });
});

describe('background tasks', () => {
  function task(kind: 'process' | 'question' | 'agent', taskId: string, status: string, detail: Record<string, unknown> = {}) {
    return { kind, taskId, status, description: `job ${taskId}`, startedAt: 0, endedAt: null, exitCode: null, ...detail };
  }

  it.each([
    ['process', 'completed', { exitCode: 0 }, 'bash task completed in background', 'job t1 · exit 0'],
    ['process', 'failed', { exitCode: 2 }, 'bash task failed in background', 'job t1 · exit 2'],
    ['process', 'timed_out', {}, 'bash task timed out', 'job t1 · timed out'],
    ['process', 'killed', { stopReason: 'no longer needed' }, 'bash task stopped', 'stopped — no longer needed'],
    ['process', 'lost', {}, 'bash task lost', 'session restarted before completion'],
    ['question', 'completed', {}, 'question task completed in background', 'job t1'],
  ] as const)('announces when a %s task is %s and stops counting it', async (kind, status, detail, headline, explanation) => {
    const live = await startLiveTui();
    live.emit({ type: 'background.task.started', info: task(kind, 't1', 'running') });
    expect(live.screen()).toContain('started in background');
    expect(live.statusLine()).toContain('[1 task running]');

    const ended = { type: 'background.task.terminated', info: task(kind, 't1', status, detail) } as const;
    live.emit(ended, ended);

    expect(occurrences(live, headline)).toBe(1);
    expect(live.screen()).toContain(explanation);
    expect(live.statusLine()).not.toContain('running]');
  });

  it('counts agents and commands separately and mounts no extra row for an agent', async () => {
    const live = await startLiveTui();

    live.emit(
      { type: 'background.task.started', info: task('process', 't1', 'running') },
      { type: 'background.task.started', info: task('process', 't2', 'running') },
      { type: 'background.task.started', info: task('agent', 't3', 'running', { agentId: 'a1' }) },
    );
    expect(live.statusLine()).toContain('[2 tasks running]');
    expect(live.statusLine()).toContain('[1 agent running]');
    expect(live.screen()).not.toContain('agent task');

    live.emit({ type: 'background.task.terminated', info: task('agent', 't3', 'failed', { agentId: 'a1' }) });
    expect(live.statusLine()).not.toContain('agent running');
    expect(live.statusLine()).toContain('[2 tasks running]');
    expect(live.screen()).not.toContain('agent task');
  });
});
