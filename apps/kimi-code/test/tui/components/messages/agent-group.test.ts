import type { TUI } from '@moonshot-ai/pi-tui';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentGroupComponent } from '#/tui/components/messages/agent-group';
import { ToolCallComponent } from '#/tui/components/messages/tool-call';

import { openMessage, SURFACES } from './message-surfaces';

const ESC = String.fromCodePoint(0x1b);
const BEL = String.fromCodePoint(0x07);

function strip(text: string): string {
  return text
    .replaceAll(/\u001B\[[0-9;]*m/g, '')
    .replaceAll(new RegExp(`${ESC}\\]8;;[^${BEL}]*${BEL}`, 'g'), '');
}

function stubTui(): TUI {
  return {
    terminal: { rows: 40 },
    requestRender: vi.fn(),
  } as unknown as TUI;
}

function renderText(component: AgentGroupComponent, width = 120): string {
  return strip(component.render(width).join('\n'));
}

function createAgent(
  id: string,
  description: string,
  agentName: string,
  ui: TUI,
): ToolCallComponent {
  const component = new ToolCallComponent(
    {
      id,
      name: 'Agent',
      args: { description },
    },
    undefined,
    ui,
  );
  component.onSubagentSpawned({
    agentId: `sub_${id}`,
    agentName,
    runInBackground: false,
  });
  return component;
}

function startAgent(component: ToolCallComponent, id: string, agentName: string): void {
  component.onSubagentStarted({
    agentId: `sub_${id}`,
    agentName,
    runInBackground: false,
  });
  component.markForegroundTaskRunning();
}

describe('AgentGroupComponent', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows explicit active breakdown, row state, and waiting fallback', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const ui = stubTui();
    const group = new AgentGroupComponent(ui);
    const running = createAgent('call_agent_1', 'inspect project', 'explore', ui);
    const waiting = createAgent('call_agent_2', 'write tests', 'coder', ui);

    startAgent(running, 'call_agent_1', 'explore');
    running.appendSubToolCall({
      id: 'sub_call_agent_1:read',
      name: 'Read',
      args: { path: 'src/a.ts' },
    });

    group.attach('call_agent_1', running);
    group.attach('call_agent_2', waiting);

    const output = renderText(group);
    expect(output).toContain('Running 2 agents (1 running, 1 waiting) · 0s');
    expect(output).toContain('explore · inspect project · 0 tools · 0s · Running');
    expect(output).toContain('Using Read (src/a.ts)');
    expect(output).toContain('coder · write tests · 0 tools · 0s · Waiting');
    expect(output).toContain('Waiting to start…');
    expect(output).not.toContain('Initializing…');

    group.dispose();
    running.dispose();
    waiting.dispose();
  });

  it('shows the bound model in the row stats once reported', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const ui = stubTui();
    const group = new AgentGroupComponent(ui);
    const running = createAgent('call_agent_1', 'inspect project', 'explore', ui);
    startAgent(running, 'call_agent_1', 'explore');

    group.attach('call_agent_1', running);
    expect(renderText(group)).toContain('explore · inspect project · 0 tools');

    running.updateSubagentMetrics({ modelDisplay: 'Kimi K2.5' });
    vi.runOnlyPendingTimers();
    expect(renderText(group)).toContain('explore · inspect project · Kimi K2.5 · 0 tools');

    group.dispose();
    running.dispose();
  });

  it('shows the Ctrl+B hint while foreground agents are running and hides it once all are backgrounded', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const ui = stubTui();
    const group = new AgentGroupComponent(ui);
    const a = createAgent('call_agent_1', 'inspect project', 'explore', ui);
    const b = createAgent('call_agent_2', 'write tests', 'coder', ui);
    group.attach('call_agent_1', a);
    group.attach('call_agent_2', b);
    expect(renderText(group)).not.toContain('Press Ctrl+B to run in background');

    startAgent(a, 'call_agent_1', 'explore');
    startAgent(b, 'call_agent_2', 'coder');

    expect(renderText(group)).toContain('Press Ctrl+B to run in background');

    a.markBackgrounded();
    expect(renderText(group)).toContain('Press Ctrl+B to run in background');

    b.markBackgrounded();
    expect(renderText(group)).not.toContain('Press Ctrl+B to run in background');

    group.dispose();
    a.dispose();
    b.dispose();
  });

  it('waits for the foreground agent task before showing the group hint', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const ui = stubTui();
    const group = new AgentGroupComponent(ui);
    const agent = createAgent('call_agent_1', 'inspect project', 'explore', ui);
    group.attach('call_agent_1', agent);

    agent.onSubagentStarted({
      agentId: 'sub_call_agent_1',
      agentName: 'explore',
      runInBackground: false,
    });
    expect(renderText(group)).not.toContain('Press Ctrl+B to run in background');

    agent.markForegroundTaskRunning();
    vi.advanceTimersByTime(200);
    expect(renderText(group)).toContain('Press Ctrl+B to run in background');
    expect(agent.getSubagentSnapshot().foregroundTaskRunning).toBe(true);

    group.dispose();
    agent.dispose();
  });

  it('uses still-working fallback for running agents without recent activity', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const ui = stubTui();
    const group = new AgentGroupComponent(ui);
    const running = createAgent('call_agent_1', 'inspect project', 'explore', ui);
    const waiting = createAgent('call_agent_2', 'write tests', 'coder', ui);

    startAgent(running, 'call_agent_1', 'explore');
    group.attach('call_agent_1', running);
    group.attach('call_agent_2', waiting);

    const output = renderText(group);
    expect(output).toContain('Still working…');
    expect(output).toContain('Waiting to start…');
    expect(output).not.toContain('Initializing…');

    group.dispose();
    running.dispose();
    waiting.dispose();
  });

  it('refreshes grouped elapsed time from child subagent timers', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const ui = stubTui();
    const group = new AgentGroupComponent(ui);
    const running = createAgent('call_agent_1', 'inspect project', 'explore', ui);
    const waiting = createAgent('call_agent_2', 'write tests', 'coder', ui);

    startAgent(running, 'call_agent_1', 'explore');
    group.attach('call_agent_1', running);
    group.attach('call_agent_2', waiting);

    expect(renderText(group)).toContain('Running 2 agents (1 running, 1 waiting) · 0s');
    vi.mocked(ui.requestRender).mockClear();

    vi.advanceTimersByTime(1_200);

    expect(ui.requestRender).toHaveBeenCalled();
    expect(renderText(group)).toContain('Running 2 agents (1 running, 1 waiting) · 1s');
    expect(renderText(group)).toContain('explore · inspect project · 0 tools · 1s · Running');

    group.dispose();
    running.dispose();
    waiting.dispose();
  });

  it('keeps terminal rows explicit while mixed agents are still running', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const ui = stubTui();
    const group = new AgentGroupComponent(ui);
    const done = createAgent('call_agent_1', 'inspect project', 'explore', ui);
    const running = createAgent('call_agent_2', 'write tests', 'coder', ui);

    startAgent(done, 'call_agent_1', 'explore');
    startAgent(running, 'call_agent_2', 'coder');
    group.attach('call_agent_1', done);
    group.attach('call_agent_2', running);

    vi.setSystemTime(12_000);
    done.onSubagentCompleted({ resultSummary: 'done' });

    const mixed = renderText(group);
    expect(mixed).toContain('Running 2 agents (1 done, 1 running) · 12s');
    expect(mixed).toContain('explore · inspect project · 0 tools · 12s · ✓ Completed');
    expect(mixed).toContain('coder · write tests · 0 tools · 12s · Running');

    vi.setSystemTime(15_000);
    running.onSubagentFailed({ error: 'review failed' });

    const terminal = renderText(group);
    expect(terminal).toContain('2 agents finished · 15s');
    expect(terminal).toContain('✗ Failed');
    expect(terminal).toContain('Error: review failed');
    expect(terminal).not.toContain('Still working…');

    group.dispose();
    done.dispose();
    running.dispose();
  });

  it('renders a detached foreground subagent as backgrounded in the group, even after its ToolResult lands', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const ui = stubTui();
    const group = new AgentGroupComponent(ui);
    const a = createAgent('call_agent_1', 'inspect project', 'explore', ui);
    const b = createAgent('call_agent_2', 'write tests', 'coder', ui);
    startAgent(a, 'call_agent_1', 'explore');
    startAgent(b, 'call_agent_2', 'coder');
    group.attach('call_agent_1', a);
    group.attach('call_agent_2', b);

    a.markBackgrounded();
    a.setResult({
      tool_call_id: 'call_agent_1',
      output: 'agent_id: sub_call_agent_1\nactual_subagent_type: explore\n',
      is_error: false,
    }, { known: false });

    const out = renderText(group);
    expect(out).toContain('◐ backgrounded');
    expect(out).not.toContain('✓ Completed');
    expect(out).toContain('Running');

    group.dispose();
    a.dispose();
    b.dispose();
  });
});

describe.each(SURFACES)('a group of sub agents on the %s screen', (surface) => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('follows every sub agent from waiting to its end and then adds up what they used', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const ui = stubTui();
    const group = new AgentGroupComponent(ui);
    const starting = new ToolCallComponent(
      { id: 'c', name: 'Agent', args: { description: 'write docs' } },
      undefined,
      ui,
    );
    const first = createAgent('a', 'inspect', 'explore', ui);
    const second = createAgent('b', 'write tests', 'coder', ui);
    group.attach('a', first);
    group.attach('b', second);
    group.attach('c', starting);
    const lines = openMessage(group, surface);

    expect(lines()).toEqual([
      '● Running 3 agents (2 waiting, 1 starting) · 0s',
      '  ├─ explore · inspect · 0 tools · 0s · Waiting',
      '  │      Waiting to start…',
      '  ├─ coder · write tests · 0 tools · 0s · Waiting',
      '  │      Waiting to start…',
      '  └─ agent · write docs · 0 tools · Starting',
      '         Starting…',
    ]);

    startAgent(first, 'a', 'explore');
    first.appendSubToolCall({ id: 'a:read', name: 'Read', args: { path: 'src/a.ts' } });
    first.finishSubToolCall({ tool_call_id: 'a:read', output: 'text' });
    vi.setSystemTime(Date.now() + 65_000);
    first.onSubagentCompleted({ contextTokens: 3072, resultSummary: 'Inspected.' });
    startAgent(second, 'b', 'coder');
    second.onSubagentFailed({ error: 'Model overloaded\nretry later' });
    starting.setSubagentMeta('sub_c', 'coder');
    starting.markBackgrounded();

    expect(lines()).toEqual([
      '● 3 agents finished · 1 tool · 3k tok · 1m 5s',
      '  ├─ explore · inspect · 1 tool · 1m 5s · 3k tok · ✓ Completed',
      '  ├─ coder · write tests · 0 tools · 1m 5s · ✗ Failed',
      '  │      Error: Model overloaded',
      '  └─ coder · write docs · 0 tools · ◐ backgrounded',
    ]);
    group.dispose();
  });
});
