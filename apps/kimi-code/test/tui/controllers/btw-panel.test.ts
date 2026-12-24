import { join } from 'node:path';

import type { Event, KimiHarness, Session } from '@moonshot-ai/kimi-code-sdk';
import { Container } from '@moonshot-ai/pi-tui';
import { describe, expect, it, vi } from 'vitest';

import { BtwPanelComponent } from '#/tui/components/panes/btw-panel';
import { BtwPanelController, type BtwPanelHost } from '#/tui/controllers/btw-panel';
import { StagingLeaseTracker } from '#/tui/controllers/staging-leases';
import { ImageAttachmentStore } from '#/tui/utils/image-attachment-store';

function strip(text: string): string {
  return text.replaceAll(/\u001B\[[0-9;]*m/g, '');
}

function makeHarness(terminalRows = 24) {
  const btwPanelContainer = new Container();
  const requestRender = vi.fn();
  let editorText = '';
  const editor = {
    connectedAbove: false,
    getText: () => editorText,
    setText: (value: string) => {
      editorText = value;
    },
  };
  const prompt = vi.fn(() => Promise.resolve({} as never));
  const cancel = vi.fn(() => Promise.resolve());
  const session = {
    prompt,
    cancel,
  } as unknown as Session;
  const harness = {
    withInteractiveAgent: vi.fn((_agentId: string, fn: () => Promise<unknown>) => fn()),
  } as unknown as KimiHarness;

  const host: BtwPanelHost = {
    state: {
      appState: {
        workDir: '/workspace/project',
      },
      btwPanelContainer,
      dockContainer: undefined,
      editor,
      terminal: { rows: terminalRows, columns: 80 },
      ui: {
        requestRender,
        setFocus: vi.fn(),
      },
    } as unknown as BtwPanelHost['state'],
    session,
    harness,
    showError: vi.fn(),
    validateMediaCapabilities: () => true,
    prepareSkillActivations: () => ({
      skills: [],
      mediaAttachmentIds: [],
      stagingPaths: [],
      cachedVideos: [],
    }),
    releaseSkillArgumentMedia: vi.fn(),
  };

  const staging = new StagingLeaseTracker({
    takeFileIds: () => [],
    releaseRetains: () => {},
    deleteFiles: () => Promise.resolve(),
    warn: () => {},
  });
  const controller = new BtwPanelController(host, new ImageAttachmentStore(), staging);

  const mountedPanel = (): BtwPanelComponent => {
    const found = btwPanelContainer.children.find(
      (child): child is BtwPanelComponent => child instanceof BtwPanelComponent,
    );
    if (found === undefined) {
      throw new Error('Expected BtwPanelComponent to be mounted');
    }
    return found;
  };

  const renderLines = (width = 80): string[] => mountedPanel().render(width).map(strip);

  return {
    controller,
    host,
    prompt,
    cancel,
    requestRender,
    mountedPanel,
    renderLines,
  };
}

function makeEvent(agentId: string, payload: Record<string, unknown>): Event {
  return {
    sessionId: 'session-1',
    agentId,
    turnId: 1,
    ...payload,
  } as unknown as Event;
}

describe('BtwPanelController read-only tool call progress', () => {
  it('renders live Read, Grep, and Glob progress instead of static Waiting for answer…', () => {
    const { controller, renderLines } = makeHarness(24);
    controller.open('btw-1', 'how does routeEvent work?');

    expect(renderLines().join('\n')).toContain('Waiting for answer…');

    controller.routeEvent(
      makeEvent('btw-1', {
        type: 'tool.call.delta',
        toolCallId: 'tc-read',
        name: 'Read',
        argumentsPart: '{"path":"/workspace/project/src/tui/controllers/btw-panel.ts"',
      }),
    );
    let snapshot = renderLines().join('\n');
    expect(snapshot).not.toContain('Waiting for answer…');
    expect(snapshot).toContain(`● Read ${join('src', 'tui', 'controllers', 'btw-panel.ts')}…`);

    controller.routeEvent(
      makeEvent('btw-1', {
        type: 'tool.call.started',
        toolCallId: 'tc-read',
        name: 'Read',
        args: { path: '/workspace/project/src/tui/controllers/btw-panel.ts' },
      }),
    );
    controller.routeEvent(
      makeEvent('btw-1', {
        type: 'tool.result',
        toolCallId: 'tc-read',
        output: 'line 1\nline 2\nline 3',
        isError: false,
      }),
    );

    controller.routeEvent(
      makeEvent('btw-1', {
        type: 'tool.call.started',
        toolCallId: 'tc-grep',
        name: 'Grep',
        args: { pattern: 'routeEvent', path: '/workspace/project/src/tui' },
      }),
    );
    controller.routeEvent(
      makeEvent('btw-1', {
        type: 'tool.result',
        toolCallId: 'tc-grep',
        output: 'src/tui/controllers/btw-panel.ts\nsrc/tui/controllers/subagent-event-handler.ts',
        isError: false,
      }),
    );

    controller.routeEvent(
      makeEvent('btw-1', {
        type: 'tool.call.started',
        toolCallId: 'tc-glob',
        name: 'Glob',
        args: { pattern: '**/*.test.ts', path: 'test/tui' },
      }),
    );

    snapshot = renderLines().join('\n');
    expect(snapshot).not.toContain('Waiting for answer…');
    expect(snapshot).toContain(`✓ Read ${join('src', 'tui', 'controllers', 'btw-panel.ts')} · 3 lines`);
    expect(snapshot).toContain(`✓ Grep "routeEvent" in ${join('src', 'tui')} · 2 files`);
    expect(snapshot).toContain('● Glob "**/*.test.ts" in test/tui…');
    expect(controller.getToolCalls('btw-1')).toEqual([
      {
        toolCallId: 'tc-read',
        toolName: 'Read',
        summary: join('src', 'tui', 'controllers', 'btw-panel.ts'),
        summaryKeep: 'tail',
        chip: '3 lines',
        status: 'done',
      },
      {
        toolCallId: 'tc-grep',
        toolName: 'Grep',
        summary: `"routeEvent" in ${join('src', 'tui')}`,
        summaryKeep: 'head',
        chip: '2 files',
        status: 'done',
      },
      {
        toolCallId: 'tc-glob',
        toolName: 'Glob',
        summary: '"**/*.test.ts" in test/tui',
        summaryKeep: 'head',
        chip: undefined,
        status: 'running',
      },
    ]);
  });

  it('updates tool status on rejected or failed tool.result and transitions cleanly to streaming answer', () => {
    const { controller, renderLines } = makeHarness(24);
    controller.open('btw-1', 'check files and status');

    controller.routeEvent(
      makeEvent('btw-1', {
        type: 'tool.call.started',
        toolCallId: 'tc-1',
        name: 'Read',
        args: { path: '/workspace/project/src/btw.ts' },
      }),
    );
    controller.routeEvent(
      makeEvent('btw-1', {
        type: 'tool.result',
        toolCallId: 'tc-1',
        output: 'export const BTW_READONLY_TOOLS = new Set(["Read", "Grep", "Glob"]);',
        isError: false,
      }),
    );
    controller.routeEvent(
      makeEvent('btw-1', {
        type: 'tool.call.started',
        toolCallId: 'tc-2',
        name: 'Bash',
        args: { command: 'git status --short' },
      }),
    );
    controller.routeEvent(
      makeEvent('btw-1', {
        type: 'tool.result',
        toolCallId: 'tc-2',
        output:
          'Only the read-only tools Read, Grep, and Glob are available for side questions. Other tool calls are disabled.',
        isError: true,
      }),
    );

    const beforeAnswer = renderLines(80).join('\n');
    expect(beforeAnswer).toContain(`✓ Read ${join('src', 'btw.ts')} · 1 line`);
    expect(beforeAnswer).toContain('✗ Bash git status --short · tool disabled');

    controller.routeEvent(
      makeEvent('btw-1', {
        type: 'assistant.delta',
        delta: 'Only `Read`, `Grep`, and `Glob` are enabled in `/btw`.',
      }),
    );
    controller.routeEvent(
      makeEvent('btw-1', {
        type: 'turn.ended',
        reason: 'completed',
      }),
    );

    const afterAnswerLines = renderLines(80);
    expect(afterAnswerLines.length).toBeLessThanOrEqual(8);
    const afterAnswer = afterAnswerLines.join('\n');
    expect(afterAnswer).toContain(`✓ Read ${join('src', 'btw.ts')} · ✗ Bash git status --short (tool disabled)`);
    expect(afterAnswer).toContain('Only Read, Grep, and Glob are enabled in /btw.');
  });

  it('settles still-running tool calls when turn.ended arrives early', () => {
    const { controller, renderLines } = makeHarness(24);
    controller.open('btw-1', 'read large file');

    controller.routeEvent(
      makeEvent('btw-1', {
        type: 'tool.call.started',
        toolCallId: 'tc-1',
        name: 'Read',
        args: { path: '/workspace/project/src/large.ts' },
      }),
    );
    controller.routeEvent(
      makeEvent('btw-1', {
        type: 'turn.ended',
        reason: 'cancelled',
      }),
    );

    expect(controller.getToolCalls('btw-1')[0]?.status).toBe('error');
    const rendered = renderLines(80).join('\n');
    expect(rendered).toContain(`✗ Read ${join('src', 'large.ts')}`);
    expect(rendered).toContain('Interrupted by user');
  });

  it('preserves exact layout without extra lines for plain /btw turns that make no tool calls', () => {
    const { controller, renderLines } = makeHarness(24);
    controller.open('btw-1', 'what is 2 + 2?');

    expect(renderLines(60)).toEqual([
      expect.stringMatching(/^╭ BTW ─ Esc close ─+╮$/),
      '│ Q: what is 2 + 2?                                        │',
      '│ Waiting for answer…                                      │',
    ]);

    controller.routeEvent(makeEvent('btw-1', { type: 'assistant.delta', delta: 'It is 4.' }));
    controller.routeEvent(makeEvent('btw-1', { type: 'turn.ended', reason: 'completed' }));

    expect(renderLines(60)).toEqual([
      expect.stringMatching(/^╭ BTW ─ Esc close ─+╮$/),
      '│ Q: what is 2 + 2?                                        │',
      '│ It is 4.                                                 │',
    ]);
  });

  it('clears active tool state when submitting a follow-up /btw question', () => {
    const { controller, renderLines } = makeHarness(30);
    controller.open('btw-1', 'first question');

    controller.routeEvent(
      makeEvent('btw-1', {
        type: 'tool.call.started',
        toolCallId: 'tc-1',
        name: 'Grep',
        args: { pattern: 'BtwPanelComponent' },
      }),
    );
    controller.routeEvent(
      makeEvent('btw-1', {
        type: 'tool.result',
        toolCallId: 'tc-1',
        output: 'src/tui/components/panes/btw-panel.ts',
        isError: false,
      }),
    );
    controller.routeEvent(
      makeEvent('btw-1', {
        type: 'assistant.delta',
        delta: 'Found in `btw-panel.ts`.',
      }),
    );
    controller.routeEvent(makeEvent('btw-1', { type: 'turn.ended', reason: 'completed' }));
    expect(controller.getToolCalls('btw-1')).toHaveLength(1);

    expect(controller.sendUserInput('second plain question')).toBe(true);
    expect(controller.getToolCalls('btw-1')).toEqual([]);

    const whileWaitingSecond = renderLines(80).join('\n');
    expect(whileWaitingSecond).toContain('✓ Grep "BtwPanelComponent"');
    expect(whileWaitingSecond).toContain('Q: second plain question');
    expect(whileWaitingSecond).toContain('Waiting for answer…');
  });
});
