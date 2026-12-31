import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { startLiveTui, type LiveTui } from '../helpers/live-tui';
import { subagentFixtureFor } from './subagent-fixture';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

async function settle(ms = 100): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

async function startTurn(): Promise<LiveTui> {
  const live = await startLiveTui();
  live.emit(
    { type: 'turn.started', turnId: 1, origin: { kind: 'user' } },
    { type: 'turn.step.started', turnId: 1, step: 1 },
  );
  return live;
}

describe('the card of a sub agent', () => {
  const lastRow = (live: LiveTui): string => live.screen().split('\n').at(-1) ?? '';

  async function startAgent(): Promise<LiveTui> {
    const live = await startTurn();
    live.emit(
      { type: 'tool.call.started', turnId: 1, toolCallId: 'a1', name: 'Agent', args: { description: 'Review A', prompt: 'a', subagent_type: 'coder' } },
      ...subagentFixtureFor(live, { type: 'subagent.spawned', subagentId: 'ag1', subagentName: 'coder', parentToolCallId: 'a1', description: 'Review A', runInBackground: false }),
    );
    expect(live.screen()).toContain('Coder Agent Queued (Review A)');
    live.emit(...subagentFixtureFor(live, { type: 'subagent.started', subagentId: 'ag1' }));
    expect(live.screen()).toContain('Coder Agent Running (Review A)');
    return live;
  }

  it('follows what the agent thinks, writes and runs', async () => {
    const live = await startAgent();
    const child = { agentId: 'ag1', turnId: 1 };

    live.emit({ ...child, type: 'thinking.delta', delta: 'Which file first?' });
    expect(live.screen()).toContain('Which file first?');

    live.emit({ ...child, type: 'assistant.delta', delta: 'Running the tests.' });
    expect(live.screen()).toContain('Running the tests.');
    expect(live.screen()).not.toContain('Which file first?');

    live.emit({ ...child, type: 'tool.call.delta', toolCallId: 'c1', name: 'Bash', argumentsPart: '{"command":"npm te' });
    expect(live.screen()).toMatch(/1 tool · Using Bash$/m);

    live.emit({ ...child, type: 'tool.call.started', toolCallId: 'c1', name: 'Bash', args: { command: 'npm test' } });
    expect(live.screen()).toMatch(/1 tool · Using Bash \(npm test\)$/m);

    live.emit({ ...child, type: 'tool.result', toolCallId: 'c1', output: '3 passed', isError: false });
    expect(live.screen()).toMatch(/1 tool · Used Bash \(npm test\) ✓$/m);

    live.emit(
      { ...child, type: 'tool.call.started', toolCallId: 'c2', name: 'Read', args: { path: 'missing.ts' } },
      { ...child, type: 'tool.result', toolCallId: 'c2', output: 'no such file', isError: true },
    );
    expect(live.screen()).toMatch(/2 tools · Used Read \(missing\.ts\) ✗$/m);

    live.emit({ ...child, type: 'hook.result', hookEvent: 'PostToolUse', content: 'Formatting fixed.' });
    expect(lastRow(live)).toContain('Formatting fixed.');
  });

  it('shows the live output of its running tool, and each progress line once', async () => {
    const live = await startAgent();
    const progress = (detail: Record<string, unknown>) =>
      ({ agentId: 'ag1', turnId: 1, type: 'tool.updated', toolCallId: 'c1', status: 'running', detached: false, fields: {}, ...detail }) as const;
    live.emit(
      { agentId: 'ag1', turnId: 1, type: 'tool.call.started', toolCallId: 'c1', name: 'Deploy', args: {} },
      progress({ output: { text: 'uploading\n' } }),
      progress({ output: { text: '' } }),
    );
    expect(live.screen()).toContain('uploading');

    live.emit(progress({ fields: { status: 'Building' } }), progress({ fields: { status: 'Building' } }));
    expect(live.screen().split('Building')).toHaveLength(2);
    expect(live.screen()).toMatch(/uploading[^]*Building/);

    live.emit(
      progress({ fields: { status: 'Waiting 5s', statusReplace: true } }),
      progress({ fields: { status: 'Waiting 10s', statusReplace: true } }),
    );
    expect(live.screen()).toContain('Waiting 10s');
    expect(live.screen()).not.toContain('Waiting 5s');

    live.emit(
      { agentId: 'ag1', turnId: 1, type: 'tool.result', toolCallId: 'c1', output: 'ok', isError: false },
      { agentId: 'ag1', turnId: 1, type: 'tool.call.started', toolCallId: 'c1', name: 'Deploy', args: {} },
      progress({ fields: { status: 'Waiting 10s', statusReplace: true } }),
    );
    expect(live.screen()).toContain('Waiting 10s');
  });

  it.each([
    ['completed', { resultSummary: 'All good.', contextTokens: 1500 }, 'Coder Agent Completed (Review A)', '1.5k tok'],
    ['failed', { error: 'Model overloaded' }, 'Coder Agent Failed (Review A)', 'Model overloaded'],
    ['cancelled', {}, 'Coder Agent Failed (Review A)', 'Aborted by the user'],
  ])('says how it ended when it %s, before the tool call itself returns', async (outcome, payload, title, detail) => {
    const live = await startAgent();
    live.emit(...subagentFixtureFor(live, { type: `subagent.${outcome as 'completed' | 'failed' | 'cancelled'}`, subagentId: 'ag1', ...payload }));

    expect(live.screen()).toContain(title);
    expect(live.screen()).toContain(detail);
    expect(live.screen()).not.toContain('Running');

    live.emit({ type: 'tool.result', turnId: 1, toolCallId: 'a1', output: 'agent_id: ag1', isError: outcome !== 'completed' });
    expect(live.screen().split('Coder Agent')).toHaveLength(2);
    expect(live.screen()).toContain(title);
    expect(live.screen()).toContain(detail);
  });
});

describe('the panel of agents that work through a list', () => {
  const call = { turnId: 1, toolCallId: 's1', name: 'AgentSwarm' };

  async function writeRequest(): Promise<LiveTui> {
    const live = await startTurn();
    live.emit(
      { type: 'agent.status.updated', swarmMode: true },
      { ...call, type: 'tool.call.delta', argumentsPart: '{"description":"Review files","items":["a.ts",' },
    );
    await settle();
    expect(live.screen()).toMatch(/Review files[^]*001 a\.ts/);
    return live;
  }

  async function runMembers(): Promise<LiveTui> {
    const live = await writeRequest();
    live.emit({ ...call, type: 'tool.call.started', args: { description: 'Review files', prompt_template: 'Review {{item}}', items: ['a.ts', 'b.ts'] } });
    for (const swarmIndex of [1, 2]) {
      const subagentId = `ag${String(swarmIndex)}`;
      live.emit(
        ...subagentFixtureFor(live, { type: 'subagent.spawned', subagentId, subagentName: 'coder', parentToolCallId: 's1', description: 'Review', swarmIndex, runInBackground: false }),
        ...subagentFixtureFor(live, { type: 'subagent.started', subagentId }),
      );
    }
    live.emit(...subagentFixtureFor(live, { type: 'subagent.completed', subagentId: 'ag1', resultSummary: 'Nothing wrong in a.' }));
    return live;
  }

  const interrupt = { type: 'turn.ended', turnId: 1, reason: 'cancelled', continuation: 'none' } as const;

  it('names the model and effort the members run with once they report it', async () => {
    const live = await runMembers();
    expect(live.screen()).not.toContain('K3.1 Pro');

    live.emit({ agentId: 'ag2', type: 'agent.status.updated', model: 'k2', thinkingEffort: 'high' });

    expect(live.screen()).toMatch(/Review files ─ K3\.1 Pro · high/);
  });

  it('marks only the unfinished members as stopped when the user stops the turn', async () => {
    const live = await runMembers();
    live.emit(interrupt);
    await settle(1_000);

    expect(live.screen()).toMatch(/001 .*✓ Nothing wrong in a\. +002 .*⊘ b\.ts/);
    expect(live.screen()).toContain('Aborted.');
  });

  it.each([
    ['the user stops the turn', interrupt],
    ['the call reports that the user stopped it', { ...call, type: 'tool.result', output: 'The user manually interrupted this subagent batch.', isError: true } as const],
  ])('goes away when nothing was started yet and %s', async (_case, event) => {
    const live = await writeRequest();
    live.emit(event);
    await settle(1_000);

    expect(live.screen()).not.toContain('Review files');
    expect(live.screen()).not.toContain('a.ts');
  });

  it.each([
    ['Rate limit reached', /001 .*✓ Nothing wrong in a\. +002 .*✗ Rate limit reached/],
    [
      '<agent_swarm_result><subagent index="1" outcome="completed">Nothing wrong in a.</subagent><subagent index="2" outcome="failed">Out of tokens</subagent></agent_swarm_result>',
      /001 .*✓ Nothing wrong in a\. +002 .*✗ Out of tokens/,
    ],
  ])('shows why the remaining members failed when the call fails with %s', async (output, shown) => {
    const live = await runMembers();
    live.emit({ ...call, type: 'tool.result', output, isError: true });
    await settle(1_000);

    expect(live.screen()).toMatch(shown);
    expect(live.screen()).not.toContain('Working…');
  });
});
