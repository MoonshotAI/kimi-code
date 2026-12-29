import { stripVTControlCharacters } from 'node:util';

import { TuiAltScreen, type Terminal } from '@moonshot-ai/pi-tui';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import type { BackgroundTaskInfo } from '@moonshot-ai/kimi-code-sdk';
import { describe, expect, it, vi } from 'vitest';

import { AgentActivityViewer, formatSubagentActivityPreview } from '#/tui/components/dialogs/agent-activity-viewer';
import type { SubagentActivityRecord } from '#/tui/controllers/subagent-activity-store';

const ANSI_SGR = /\[[0-9;]*m/g;
function strip(text: string): string {
  return text.replaceAll(ANSI_SGR, '');
}

const CTRL_O = '\u001B[111;5u';

function fakeTerminal(rows: number, columns = 120): Terminal {
  return {
    start: () => {},
    stop: () => {},
    drainInput: () => Promise.resolve(),
    write: () => {},
    get columns() {
      return columns;
    },
    get rows() {
      return rows;
    },
    get kittyProtocolActive() {
      return false;
    },
    moveBy: () => {},
    hideCursor: () => {},
    showCursor: () => {},
    clearLine: () => {},
    clearFromCursor: () => {},
    clearScreen: () => {},
    setTitle: () => {},
    setProgress: () => {},
    setProgramStatus: () => {},
  };
}

function agentTask(overrides: Record<string, unknown> = {}): BackgroundTaskInfo {
  return {
    taskId: 'agent-task-1',
    kind: 'agent',
    agentId: 'agent-1',
    description: 'find things',
    status: 'running',
    startedAt: Date.now() - 60_000,
    endedAt: null,
    ...overrides,
  } as BackgroundTaskInfo;
}

function record(overrides: Partial<SubagentActivityRecord> = {}): SubagentActivityRecord {
  return {
    agentId: 'agent-1',
    agentName: 'explore',
    description: 'find things',
    parentToolCallId: 'tc-1',
    steps: [],
    totalSteps: 0,
    status: 'running',
    version: 1,
    ...overrides,
  };
}

function makeViewer(
  props: Partial<Parameters<typeof AgentActivityViewer.prototype.setProps>[0]> & {
    record?: SubagentActivityRecord;
  } = {},
  rows = 20,
  columns = 80,
): AgentActivityViewer {
  return new AgentActivityViewer(
    {
      taskId: 'agent-task-1',
      info: agentTask(),
      record: props.record,
      onClose: vi.fn(),
      ...props,
    },
    fakeTerminal(rows, columns),
  );
}

function renderPlain(viewer: AgentActivityViewer, width = 80): string {
  return strip(viewer.render(width).join('\n'));
}

describe('AgentActivityViewer', () => {
  it('fills exactly terminal.rows lines', () => {
    const viewer = makeViewer({}, 20);
    expect(viewer.render(80).length).toBe(20);
  });

  it('shows agent label, status and step range in the header', () => {
    const viewer = makeViewer({
      record: record({
        steps: [
          { step: 8, textTail: '', toolCalls: [] },
          { step: 9, textTail: '', toolCalls: [] },
        ],
        totalSteps: 12,
      }),
    });
    const text = renderPlain(viewer, 120);
    expect(text).toContain('Agent activity');
    expect(text).toContain('explore › find things');
    expect(text).toContain('running');
    expect(text).toContain('step 8–9 / 12');
    expect(text).toContain('earlier steps discarded');
  });

  it('renders steps with tool call headers and result renderer output', () => {
    const viewer = makeViewer({
      record: record({
        steps: [
          {
            step: 0,
            textTail: 'Looking for the event bus definition.',
            toolCalls: [
              {
                id: 't1',
                name: 'Grep',
                args: { pattern: 'IEventBus', output_mode: 'content' },
                status: 'done',
                startedAt: 0,
                result: {
                  tool_call_id: 't1',
                  output: 'src/a.ts:1:IEventBus\nsrc/b.ts:2:IEventBus',
                  is_error: false,
                },
              },
            ],
          },
        ],
        totalSteps: 1,
      }),
    });
    const text = renderPlain(viewer);
    expect(text).toContain('── step 0 ──');
    expect(text).toContain('Looking for the event bus definition.');
    expect(text).toContain('Used Grep (IEventBus) · 2 matches across 2 files');
    expect(text).toContain('src/a.ts:1, src/b.ts:2');
    viewer.handleInput(CTRL_O);
    expect(renderPlain(viewer)).toContain('src/a.ts:1, src/b.ts:2');
  });

  it('hides successful output by default and reveals it with ctrl+o', () => {
    const longOutput = Array.from({ length: 10 }, (_, i) => `line ${String(i + 1)}`).join('\n');
    const makeRecord = (): SubagentActivityRecord =>
      record({
        steps: [
          {
            step: 0,
            textTail: '',
            toolCalls: [
              {
                id: 't1',
                name: 'Bash',
                args: { command: 'ls' },
                status: 'done',
                startedAt: 0,
                result: { tool_call_id: 't1', output: longOutput, is_error: false },
              },
            ],
          },
        ],
        totalSteps: 1,
      });

    const collapsed = makeViewer({ record: makeRecord() });
    const collapsedText = renderPlain(collapsed);
    expect(collapsedText).toContain('Bash');
    expect(collapsedText).toContain('line 10');
    expect(collapsedText).not.toContain('line 9');

    collapsed.handleInput(CTRL_O);
    const expandedText = renderPlain(collapsed);
    expect(expandedText).toContain('line 10');
  });

  it('opens pinned to the latest activity and keeps scroll position when the user scrolled up', () => {
    const steps = Array.from({ length: 8 }, (_, i) => ({
      step: i,
      textTail: `step ${String(i)} text`,
      toolCalls: [],
    }));
    const rec = record({ steps, totalSteps: 8 });
    const viewer = makeViewer({ record: rec }, 12);

    expect(renderPlain(viewer)).toContain('step 7 text');

    viewer.handleInput('g');
    expect(renderPlain(viewer)).toContain('step 0 text');
    rec.steps.push({ step: 8, textTail: 'step 8 text', toolCalls: [] });
    rec.version += 1;
    viewer.setProps({ taskId: 'agent-task-1', info: agentTask(), record: rec, onClose: vi.fn() });
    const after = renderPlain(viewer);
    expect(after).toContain('step 0 text');
    expect(after).not.toContain('step 8 text');
  });

  it('shows an explicit empty state when no record exists', () => {
    const viewer = makeViewer({ record: undefined });
    expect(renderPlain(viewer)).toContain('[no activity recorded]');
  });

  it('renders the terminal result summary section', () => {
    const viewer = makeViewer({
      info: agentTask({ status: 'completed' }),
      record: record({ status: 'completed', resultSummary: 'Found 3 call sites.' }),
    });
    const text = renderPlain(viewer);
    expect(text).toContain('completed');
    expect(text).toContain('Result');
    expect(text).toContain('Found 3 call sites.');
  });

  it('shows what a running agent is doing and why it waits', () => {
    const call = (id: string, name: string, args: Record<string, unknown>) => ({ id, name, args, startedAt: 0 });
    const viewer = makeViewer({
      record: record({
        steps: [
          { step: 1, textTail: '', toolCalls: [], retrying: 'retrying · attempt 2/3 (APIStatusError)' },
          {
            step: 2,
            textTail: '',
            toolCalls: [
              {
                ...call('t1', 'Read', { path: 'gone.ts' }),
                status: 'error',
                result: { tool_call_id: 't1', output: 'no such file', is_error: true },
              },
              {
                ...call('t2', 'ReadMediaFile', { path: 'shot.png' }),
                status: 'done',
                result: {
                  tool_call_id: 't2',
                  output: JSON.stringify([{ type: 'image_url', imageUrl: { url: 'data:image/png;base64,QUJD' } }]),
                  is_error: false,
                },
              },
              { ...call('t3', 'Bash', { command: 'npm test' }), status: 'running', liveOutputTail: '12 passed' },
              { ...call('t4', 'Bash', { command: 'npm run lint' }), status: 'running' },
            ],
          },
        ],
        totalSteps: 2,
      }),
    });

    const body = viewer
      .render(80)
      .slice(2, -2)
      .map((line) => stripVTControlCharacters(line).replaceAll('│ ', '|').replaceAll('│', '').trim())
      .filter((line) => line !== '|' && line !== '');
    expect(body).toEqual([
      '|── step 1 ──',
      '|  ↻ retrying · attempt 2/3 (APIStatusError)',
      '|── step 2 ──',
      expect.stringMatching(/^\|✗ Used Read \(gone\.ts\)/),
      '|  no such file',
      '|● Used ReadMediaFile (shot.png) · image (image/png, 3 B)',
      '|  [media output omitted]',
      '|● Using Bash (npm test)',
      '|  |12 passed',
      '|● Using Bash (npm run lint)',
    ]);
  });

  it('shows why an agent failed instead of a result', () => {
    const viewer = makeViewer({
      info: agentTask({ status: 'failed' }),
      record: record({ status: 'failed', error: 'Model overloaded', resultSummary: 'half done' }),
    });
    const text = renderPlain(viewer);
    expect(text).toMatch(/Failed\s[\s\S]*Model overloaded/);
    expect(text).not.toContain('Result');
    expect(text).not.toContain('half done');
  });

  it('says that a cancelled agent was cancelled and that a new one has not started yet', () => {
    const cancelled = makeViewer({ info: undefined, record: record({ status: 'cancelled' }) });
    expect(renderPlain(cancelled).split('\n')[0]).toContain('cancelled');
    expect(renderPlain(cancelled)).not.toContain('Waiting for activity…');

    expect(renderPlain(makeViewer({ record: record() }))).toContain('Waiting for activity…');
  });

  it('closes on q and escape', () => {
    const onClose = vi.fn();
    const viewer = makeViewer({ record: record(), onClose });
    viewer.handleInput('q');
    expect(onClose).toHaveBeenCalledTimes(1);
    viewer.handleInput('\u001B');
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('supports fullscreen mouse wheel, footer expand/collapse click, and cancel click', async () => {
    const onClose = vi.fn();
    const vt = new VirtualTerminal(100, 12);
    const ui = new TuiAltScreen(vt);
    const longOutput = Array.from({ length: 12 }, (_, i) => `out-${String(i + 1)}`).join('\n');
    const viewer = new AgentActivityViewer(
      {
        taskId: 'agent-task-1',
        info: agentTask(),
        record: record({
          steps: [
            {
              step: 1,
              textTail: '',
              toolCalls: [
                {
                  id: 't1',
                  name: 'Bash',
                  args: { command: 'ls' },
                  status: 'done',
                  startedAt: 0,
                  result: { tool_call_id: 't1', output: longOutput, is_error: false },
                },
              ],
            },
          ],
          totalSteps: 1,
        }),
        onClose,
        requestRender: () => {
          ui.requestRender();
        },
      },
      vt,
    );
    ui.setLayoutRoot(viewer);
    ui.start();
    ui.setFocus(viewer);
    await vt.waitForRender();
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 500);
    try {
      let screen = vt.getViewport().map(strip);
      expect(screen.join('\n')).not.toContain('out-2');
      const expandCol = screen.at(-1)!.indexOf('expand') + 2;
      vt.sendInput(`\u001B[<0;${String(expandCol)};12M`);
      vt.sendInput(`\u001B[<0;${String(expandCol)};12m`);
      await vt.waitForRender();
      screen = vt.getViewport().map(strip);
      expect(screen.at(-1)).toContain('collapse');

      vt.sendInput('\u001B[<64;10;5M');
      vt.sendInput('\u001B[<64;10;5M');
      await vt.waitForRender();
      screen = vt.getViewport().map(strip);
      expect(screen.join('\n')).toContain('out-');

      const cancelCol = screen.at(-1)!.indexOf('cancel') + 2;
      vt.sendInput(`\u001B[<0;${String(cancelCol)};12M`);
      vt.sendInput(`\u001B[<0;${String(cancelCol)};12m`);
      await vt.waitForRender();
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      nowSpy.mockRestore();
      ui.stop();
    }
  });
});

describe('formatSubagentActivityPreview', () => {
  it('renders steps, tool calls and the terminal result as plain text', () => {
    const text = formatSubagentActivityPreview(
      record({
        status: 'completed',
        resultSummary: 'Found 3 call sites.',
        totalSteps: 1,
        steps: [
          {
            step: 0,
            textTail: 'Looking around.',
            toolCalls: [
              {
                id: 't1',
                name: 'Grep',
                args: { pattern: 'IEventBus', output_mode: 'content' },
                status: 'done',
                startedAt: 0,
                result: {
                  tool_call_id: 't1',
                  output: 'src/a.ts:1:IEventBus\nsrc/b.ts:2:IEventBus',
                  is_error: false,
                },
              },
              {
                id: 't2',
                name: 'Read',
                args: { path: '/repo/src/a.ts' },
                status: 'running',
                startedAt: 0,
                liveOutputTail: 'reading…',
              },
            ],
          },
        ],
      }),
    );
    expect(text).toContain('── step 0 ──');
    expect(text).toContain('Looking around.');
    expect(text).toContain('✓ Used Grep (IEventBus) · 2 matches across 2 files');
    expect(text).toContain('● Using Read (/repo/src/a.ts)');
    expect(text).toContain('│ reading…');
    expect(text).toContain('Result:');
    expect(text).toContain('Found 3 call sites.');
    expect(text).not.toMatch(/\[[0-9;]*m/);
  });

  it('ends with the error of a failed agent instead of its result', () => {
    expect(
      formatSubagentActivityPreview(
        record({ status: 'failed', error: 'Model overloaded\nTry again later\n', resultSummary: 'half done' }),
      ),
    ).toBe('Failed:\nModel overloaded\nTry again later');
  });

  it('shows the live output tail for a running call', () => {
    const text = formatSubagentActivityPreview(
      record({
        totalSteps: 1,
        steps: [
          {
            step: 0,
            textTail: '',
            toolCalls: [
              {
                id: 't1',
                name: 'Bash',
                args: { command: 'pnpm test' },
                status: 'running',
                startedAt: 0,
                liveOutputTail: '42 passing',
              },
            ],
          },
        ],
      }),
    );
    expect(text).toContain('● Using Bash (pnpm test)');
    expect(text).toContain('│ 42 passing');
  });

  it('returns a waiting placeholder for a fresh running record', () => {
    expect(formatSubagentActivityPreview(record())).toBe('Waiting for activity…');
  });

  it('returns an empty string for a terminal record without any activity', () => {
    expect(formatSubagentActivityPreview(record({ status: 'failed' }))).toBe('');
  });
});
