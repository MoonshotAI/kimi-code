import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setLocale } from '@/tui/i18n';

import { startLiveTui, type LiveTui } from '../helpers/live-tui';
import { subagentFixtureFor } from './subagent-fixture';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  setLocale('en');
});

const step = (number: number) => ({ type: 'turn.step.started', turnId: 1, step: number }) as const;
const call = (id: string, name: string, args: Record<string, unknown> = {}) =>
  ({ type: 'tool.call.started', turnId: 1, toolCallId: id, name, args }) as const;
const argsDelta = (id: string, argumentsPart: string, name?: string) =>
  ({ type: 'tool.call.delta', turnId: 1, toolCallId: id, name, argumentsPart }) as const;
const result = (id: string, output: string, isError = false) =>
  ({ type: 'tool.result', turnId: 1, toolCallId: id, output, isError }) as const;
const text = (delta: string) => ({ type: 'assistant.delta', turnId: 1, delta }) as const;
const think = (delta: string) => ({ type: 'thinking.delta', turnId: 1, delta }) as const;

async function startTurn(session: Record<string, unknown> = {}): Promise<LiveTui> {
  const live = await startLiveTui(session);
  live.emit({ type: 'turn.started', turnId: 1, origin: { kind: 'user' } }, step(1));
  return live;
}

async function settle(ms = 100): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

describe('files read together', () => {
  it('share one row that counts lines and failures', async () => {
    const live = await startTurn();
    live.emit(call('r1', 'Read', { path: 'a.ts' }));
    expect(live.screen()).toContain('Using Read (a.ts)');

    live.emit(call('r2', 'Read', { path: 'b.ts' }), call('r3', 'Read', { path: 'c.ts' }));
    expect(live.screen()).toBe(' ● Reading 3 files…');

    live.emit(result('r1', '1\tone'), result('r2', 'no such file', true), result('r3', '1\ttwo'));
    expect(live.screen()).toBe(' ● Read 3 files · 2 lines · 1 failed');
  });

  it.each([
    ['another tool ran in between', call('b1', 'Bash', { command: 'ls' }), 'Running a command'],
    ['the model wrote something in between', text('Now the second file.'), 'Now the second file.'],
    ['the model thought in between', think('Which file is next?'), 'Which file is next?'],
    ['they belong to different steps', step(2), ''],
  ])('stay apart when %s', async (_case, between, shown) => {
    const live = await startTurn();
    live.emit(call('r1', 'Read', { path: 'a.ts' }), between);
    await settle();
    live.emit(call('r2', 'Read', { path: 'b.ts' }));

    const screen = live.screen();
    expect(screen).toContain('Using Read (a.ts)');
    expect(screen).toContain('Using Read (b.ts)');
    expect(screen.indexOf(shown)).toBeGreaterThanOrEqual(0);
    expect(screen.lastIndexOf('b.ts')).toBeGreaterThan(screen.indexOf(shown));
  });
});

describe('agents started together', () => {
  const spawn = (live: LiveTui, id: string, callId: string, description: string) =>
    subagentFixtureFor(live, { type: 'subagent.spawned', subagentId: id, subagentName: 'coder', parentToolCallId: callId, description, runInBackground: false })[0]!;
  const agentTask = (type: 'background.task.started' | 'background.task.terminated', status: string) =>
    ({ type, info: { kind: 'agent', taskId: 't1', agentId: 'ag1', status, description: 'Review A', startedAt: 0, endedAt: null } }) as const;

  async function startTwoAgents(): Promise<LiveTui> {
    const live = await startTurn();
    live.emit(
      call('a1', 'Agent', { description: 'Review A', prompt: 'a', subagent_type: 'coder' }),
      call('a2', 'Agent', { description: 'Review B', prompt: 'b', subagent_type: 'coder' }),
      spawn(live, 'ag1', 'a1', 'Review A'),
      spawn(live, 'ag2', 'a2', 'Review B'),
    );
    return live;
  }

  it('share one card with a row each', async () => {
    const live = await startTwoAgents();
    expect(live.screen()).toMatch(/Running 2 agents[^]*coder · Review A[^]*coder · Review B/);
  });

  it('make room for more agents in the same card', async () => {
    const live = await startTwoAgents();
    live.emit(call('a3', 'Agent', { description: 'Review C', prompt: 'c', subagent_type: 'coder' }), spawn(live, 'ag3', 'a3', 'Review C'));
    expect(live.screen()).toMatch(/^ ● Running 3 agents[^]*Review A[^]*Review B[^]*Review C/);
  });

  it('get their own card in the next step', async () => {
    const live = await startTwoAgents();
    live.emit(
      step(2),
      call('a3', 'Agent', { description: 'Review C', prompt: 'c', subagent_type: 'coder' }),
      spawn(live, 'ag3', 'a3', 'Review C'),
    );
    expect(live.screen()).toContain('Running 2 agents');
    expect(live.screen()).not.toContain('Running 3 agents');
    expect(live.screen()).toContain('Review C');
  });

  it.each([
    ['completed', '✓ Completed'],
    ['failed', '✗ Failed'],
    ['timed_out', '✗ Failed'],
  ])('mark only the agent that was moved to the background and then %s', async (status, shown) => {
    const live = await startTwoAgents();

    live.emit(agentTask('background.task.started', 'running'));
    expect(live.screen()).toMatch(/Review A · .*backgrounded/);
    expect(live.screen()).toMatch(/Review B · .*Waiting/);

    live.emit(result('a1', 'task_id: t1\nstatus: running'), agentTask('background.task.terminated', status));
    expect(live.screen()).toMatch(new RegExp(`Review A · .*${shown}`));
    expect(live.screen()).toMatch(/Review B · .*Waiting/);
  });
});

describe('an agent working alone', () => {
  it.each([
    ['completed', 'Coder Agent Completed (Review A)'],
    ['failed', 'Coder Agent Failed (Review A)'],
    ['killed', 'Coder Agent Failed (Review A)'],
  ])('shows on its own card that it went to the background and then %s', async (status, shown) => {
    const live = await startTurn();
    const task = (type: 'background.task.started' | 'background.task.terminated', taskStatus: string) =>
      ({ type, info: { kind: 'agent', taskId: 't1', agentId: 'ag1', status: taskStatus, description: 'Review A', startedAt: 0, endedAt: null } }) as const;
    live.emit(
      call('a1', 'Agent', { description: 'Review A', prompt: 'a', subagent_type: 'coder' }),
      ...subagentFixtureFor(live, { type: 'subagent.spawned', subagentId: 'ag1', subagentName: 'coder', parentToolCallId: 'a1', description: 'Review A', runInBackground: false }),
    );

    live.emit(task('background.task.started', 'running'), result('a1', 'task_id: t1\nstatus: running'));
    expect(live.screen()).toContain('Coder Agent Backgrounded (Review A)');

    live.emit(task('background.task.terminated', status));
    expect(live.screen()).toContain(shown);
    expect(live.screen()).not.toContain('Backgrounded');
  });
});

describe('long output', () => {
  const lines = Array.from({ length: 30 }, (_, index) => `line ${String(index + 1)}`).join('\n');

  async function showLongOutput(expand: boolean): Promise<LiveTui> {
    const live = await startTurn();
    if (expand) live.tui.toggleToolOutputExpansion();
    live.emit(think(lines.replaceAll('line', 'thought')));
    await settle();
    live.emit(
      text('Counting.'),
      call('b1', 'Bash', { command: 'seq 30' }),
      result('b1', lines),
      { type: 'compaction.started', trigger: 'manual' },
      { type: 'compaction.completed', result: { summary: 'What happened so far.', compactedCount: 3, tokensBefore: 5000, tokensAfter: 1000 } },
    );
    await settle(3_000);
    return live;
  }

  it('is folded at first', async () => {
    const screen = (await showLongOutput(false)).screen();
    expect(screen).toContain('more lines');
    expect(screen).not.toContain('thought 15');
    expect(screen).not.toContain('line 15');
    expect(screen).not.toContain('What happened so far.');
  });

  it('is shown in full on every new card once the user expanded the output', async () => {
    const screen = (await showLongOutput(true)).screen();
    expect(screen).toContain('thought 15');
    expect(screen).toContain('line 15');
    expect(screen).toContain('What happened so far.');
  });
});

describe('a tool call being written', () => {
  it('shows the file as soon as its path arrives and keeps one card until the result', async () => {
    const live = await startTurn();
    live.emit(argsDelta('w1', '{"path":"no', 'Write'));
    await settle();
    live.emit(argsDelta('w1', 'tes.md","content":"hi'));
    await settle();
    expect(live.screen()).toContain('notes.md');

    live.emit(argsDelta('w1', '"}'), call('w1', 'Write', { path: 'notes.md', content: 'hi' }), result('w1', 'ok'));

    expect(live.screen().split('notes.md')).toHaveLength(2);
    expect(live.screen()).toContain('Used Write (notes.md)');
  });

  it('closes the reply and the thinking that came before it', async () => {
    const live = await startTurn();
    live.emit(think('Need a file.'), text('Writing it now.'), argsDelta('w1', '{"path":"notes.md"', 'Write'));
    await settle();

    expect(live.screen()).toMatch(/Need a file\.[^]*Writing it now\.[^]*notes\.md/);
    expect(live.tui.streamingUI.hasStreamingBlock()).toBe(false);
    expect(live.tui.streamingUI.hasActiveThinkingComponent()).toBe(false);
  });

  it('closes the thinking when the model goes straight to the tool', async () => {
    const live = await startTurn();
    live.emit(think('Need a file.'));
    await settle();
    expect(live.tui.streamingUI.hasActiveThinkingComponent()).toBe(true);

    live.emit(argsDelta('w1', '{"path":"notes.md"', 'Write'));
    await settle();

    expect(live.screen()).toMatch(/Need a file\.[^]*notes\.md/);
    expect(live.tui.streamingUI.hasActiveThinkingComponent()).toBe(false);
  });
});

describe('a turn of a model that thinks before every step', () => {
  /** k3.1-pro sends about 20 letters at a time and cuts arguments inside a value, as recorded on 2026-12-30. */
  const pieces = (whole: string): string[] => whole.match(/[^]{1,20}/g) ?? [];

  it('shows every thought, tool and reply once and in order', async () => {
    const live = await startTurn();
    const receive = async (events: readonly Record<string, unknown>[]): Promise<void> => {
      for (const event of events) {
        live.emit(event as Parameters<LiveTui['emit']>[0]);
        await settle(20);
      }
      await settle();
    };

    await receive(pieces('Both configs may set the port, so read them together.').map(think));
    await receive(pieces('I will read both configs first.').map(text));
    for (const [id, path] of [['r1', 'config/server.json'], ['r2', 'config/client.json']] as const) {
      await receive([argsDelta(id, '{', 'Read'), ...['"path": "', ...pieces(path), '"', '}'].map((part) => argsDelta(id, part))]);
    }
    await receive([call('r1', 'Read', { path: 'config/server.json' }), call('r2', 'Read', { path: 'config/client.json' })]);
    await receive([result('r1', '1\t{ "port": 8080 }'), result('r2', '1\t{ "port": 3000 }')]);
    await receive([step(2), ...pieces('The client still points at the old port.').map(think)]);
    await receive(pieces('The client uses port 3000, the server 8080.').map(text));

    const screen = live.screen();
    const shown = [
      'Both configs may set the port, so read them together.',
      'I will read both configs first.',
      'Read 2 files · 2 lines',
      'The client still points at the old port.',
      'The client uses port 3000, the server 8080.',
    ];
    expect(shown.map((part) => screen.split(part).length - 1), screen).toEqual(shown.map(() => 1));
    expect(shown.map((part) => screen.indexOf(part))).toEqual(shown.map((part) => screen.indexOf(part)).toSorted((a, b) => a - b));
  });
});

describe('a tool that reports its progress', () => {
  const progress = (status: string, statusReplace = false) =>
    ({ type: 'tool.updated', turnId: 1, toolCallId: 'd1', status: 'running', detached: false, fields: { status, statusReplace } }) as const;

  it('adds each new line once, and updates a counting line in place', async () => {
    const live = await startTurn();
    live.emit(call('d1', 'Deploy'), progress('Uploading files'), progress('Uploading files'), progress('Building'));
    live.emit(progress('Waiting 5s', true), progress('Waiting 10s', true));

    const shown = live.screen();
    expect(shown.split('Uploading files')).toHaveLength(2);
    expect(shown).toMatch(/Uploading files[^]*Building[^]*Waiting 10s/);
    expect(shown).not.toContain('Waiting 5s');
  });
});

describe('output of a hook', () => {
  it('is shown after the thinking and the reply it interrupts', async () => {
    const live = await startTurn();
    live.emit(think('Checking the rules.'));
    await settle();
    live.emit({ type: 'hook.result', turnId: 1, hookEvent: 'PostToolUse', content: 'Formatting fixed.' }, text('Now the tests.'));
    await settle();
    live.emit({ type: 'hook.result', turnId: 1, hookEvent: 'Stop', content: 'Run the tests first.', blocked: true });

    expect(live.screen()).toMatch(
      /Checking the rules\.[^]*PostToolUse hook[^]*Formatting fixed\.[^]*Now the tests\.[^]*Stop hook blocked[^]*Run the tests first\./,
    );
    expect(live.tui.streamingUI.hasActiveThinkingComponent()).toBe(false);
  });
});

describe('a wait for background tasks', () => {
  const waiting = (elapsedS: number) =>
    ({
      type: 'tool.updated', origin: 'loop', turnId: 1, toolCallId: 'w1', taskId: 'task-w1', status: 'running', detached: false,
      fields: {
        status: `Waiting ${String(elapsedS)}s / 10m · 2 background tasks still running`,
        statusReplace: true,
        wait: { elapsedS, timeoutS: 600, runningCount: 2 },
      },
    }) as const;

  it.each([
    ['en', 'Waiting 20s / 10m · 2 background tasks still running'],
    ['zh', '已等待 20s / 10m 00s · 2 个后台任务仍在运行'],
  ] as const)('shows in %s how long it has lasted so far', async (language, line) => {
    const live = await startTurn();
    live.tui.applyLanguage(language);
    live.emit(call('w1', 'WaitFor', { timeout: 600 }), waiting(10), waiting(20));

    expect(live.screen().split('\n').map((row) => row.trim())).toContain(line);
    expect(live.screen()).not.toContain('10s /');
  });
});

describe('commands the user can move to the background', () => {
  const hint = 'Press Ctrl+B to run in background';
  const progress = (id: string, detail: Record<string, unknown> = {}) =>
    ({
      type: 'tool.updated', origin: 'loop', turnId: 1, toolCallId: id, taskId: `task-${id}`, status: 'running', detached: false,
      fields: { task: { kind: 'process', description: 'job', command: 'job', pid: 1, exitCode: null } },
      ...detail,
    }) as const;

  async function startTwoCommands(): Promise<LiveTui> {
    const live = await startTurn();
    live.emit(
      call('b1', 'Bash', { command: 'sleep 30' }),
      call('b2', 'Bash', { command: 'sleep 60' }),
      progress('b1'),
      progress('b2'),
    );
    return live;
  }

  it('offer it only after they have been running for a while', async () => {
    const live = await startTwoCommands();
    await settle(9_000);
    expect(live.screen()).not.toContain(hint);

    await settle(1_500);
    expect(live.screen().split(hint)).toHaveLength(3);
  });

  it('stop offering it one by one, when a command ends or has been moved', async () => {
    const live = await startTwoCommands();
    await settle(11_000);

    live.emit(result('b1', 'done'));
    expect(live.screen()).toMatch(/sleep 30\n {3}done\n.*sleep 60\n {3}Press Ctrl\+B/);

    live.emit(progress('b2', { detached: true }));
    expect(live.screen()).not.toContain(hint);
  });

  it('offer it once for agents that run together', async () => {
    const live = await startTurn();
    for (const id of ['1', '2']) {
      live.emit(
        call(`a${id}`, 'Agent', { description: `Review ${id}`, prompt: 'x', subagent_type: 'coder' }),
        ...subagentFixtureFor(live, { type: 'subagent.spawned', subagentId: `ag${id}`, subagentName: 'coder', parentToolCallId: `a${id}`, description: `Review ${id}`, runInBackground: false }),
      );
    }
    await settle(11_000);
    expect(live.screen()).not.toContain(hint);

    live.emit(progress('a2', { fields: { task: { kind: 'agent', description: 'Review 2' } } }));
    await settle(11_000);
    expect(live.screen().split(hint)).toHaveLength(2);

    live.emit(progress('a2', { detached: true, fields: { task: { kind: 'agent', description: 'Review 2' } } }));
    await settle(1_000);
    expect(live.screen()).not.toContain(hint);
  });

  it('never offer it for a command that already started in the background', async () => {
    const live = await startTurn();
    live.emit(call('b1', 'Bash', { command: 'sleep 30', run_in_background: true }), progress('b1'));
    await settle(11_000);

    expect(live.screen()).toContain('sleep 30');
    expect(live.screen()).not.toContain(hint);
  });

  it.each([
    ['regular', ' ● Ran a command · $ sleep 30'],
    ['fullscreen', '   $ sleep 30'],
  ] as const)('leave a finished call behind in the %s layout, also when the command outlives the turn', async (layout, shown) => {
    const live = await startLiveTui({}, { toolCallDensity: 'compact', thinking: 'grouped' }, layout);
    live.emit({ type: 'turn.started', turnId: 1, origin: { kind: 'user' } }, step(1), call('b1', 'Bash', { command: 'sleep 30' }), progress('b1'));
    await settle();
    expect(live.screen()).toContain('Running');

    live.emit(progress('b1', { detached: true }));
    await settle(1_000);
    expect(live.screen()).not.toContain('Running');

    live.emit({ type: 'turn.ended', turnId: 1, reason: 'completed', continuation: 'none' });
    await settle(1_000);
    expect(live.screen()).toBe(shown);

    live.emit(result('b1', 'done'));
    await settle(1_000);
    expect(live.screen()).toBe(shown);
  });

  it('do not offer it any more once the turn was stopped', async () => {
    const live = await startTwoCommands();
    await settle(11_000);

    live.emit({ type: 'turn.ended', turnId: 1, reason: 'cancelled', continuation: 'none' });

    expect(live.screen()).not.toContain(hint);
  });
});

describe('questions and plans', () => {
  it('leaves a question to its dialog and records the answers afterwards', async () => {
    const live = await startTurn();
    live.emit(call('q1', 'AskUserQuestion', { questions: [{ question: 'Which one?', options: [{ label: 'A' }, { label: 'B' }] }] }));
    expect(live.screen()).toBe('');

    live.emit(result('q1', JSON.stringify({ answers: { 'Which one?': 'A' } })));
    expect(live.screen()).toMatch(/Collected your answers[^]*Which one\?[^]*A/);
  });

  it('shows the saved plan and its file when the model does not repeat it', async () => {
    const live = await startTurn({ getPlan: async () => ({ content: '# Plan\n\nStep one', path: '/tmp/plans/parser.md' }) });
    live.emit(call('p1', 'ExitPlanMode'));
    await settle();

    expect(live.screen()).toContain('parser.md');
    expect(live.screen()).toContain('Step one');
  });

  it.each([
    ['there is none', async () => null],
    ['it cannot be read', async () => { throw new Error('gone'); }],
  ])('still shows the plan card when %s', async (_case, getPlan) => {
    const live = await startTurn({ getPlan });
    live.emit(call('p1', 'ExitPlanMode'));
    await settle();

    expect(live.screen()).toBe(' Current plan');
  });

  it('shows the plan the model sent without reading the saved one', async () => {
    const getPlan = vi.fn(async () => ({ content: 'Saved plan', path: undefined }));
    const live = await startTurn({ getPlan });
    live.emit(call('p1', 'ExitPlanMode', { plan: 'Sent plan' }));
    await settle();

    expect(live.screen()).toContain('Sent plan');
    expect(getPlan).not.toHaveBeenCalled();
  });
});

describe('compaction', () => {
  const completed = { type: 'compaction.completed', result: { summary: 'The summary.', compactedCount: 3, tokensBefore: 5000, tokensAfter: 1000 } } as const;

  it('leaves one line with the saving and the instruction', async () => {
    const live = await startTurn();
    live.emit({ type: 'compaction.started', trigger: 'manual', instruction: 'keep names' });
    expect(live.state.appState.isCompacting).toBe(true);
    expect(live.screen()).toBe('');

    live.emit(completed);

    expect(live.state.appState.isCompacting).toBe(false);
    expect(live.screen()).toMatch(/^ ● Compaction complete \(5000 → 1000 tokens\).*\n {3}keep names$/);
  });

  it('says when it was cancelled and does not complete it later', async () => {
    const live = await startTurn();
    live.emit({ type: 'compaction.started', trigger: 'manual' }, { type: 'compaction.cancelled' });
    expect(live.screen()).toBe(' ● Compaction cancelled');
    expect(live.state.appState.isCompacting).toBe(false);

    live.emit({ type: 'compaction.cancelled' });
    expect(live.screen()).toBe(' ● Compaction cancelled');
  });
});
