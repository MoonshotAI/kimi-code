import type { Event } from '@moonshot-ai/kimi-code-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AgentSwarmProgressComponent } from '#/tui/components/messages/agent-swarm-progress';
import { SubAgentEventHandler } from '#/tui/controllers/subagent-event-handler';

function makeSwarmHandler() {
  const requestRender = vi.fn();
  const programStatus = {
    startSubagent: vi.fn(),
    touchSubagent: vi.fn(),
    completeSubagent: vi.fn(),
    failSubagent: vi.fn(),
    cancelSubagent: vi.fn(),
  };
  const transcriptContainer = { addChild: vi.fn() };
  const dockChild = { render: vi.fn(() => ['dock line']) };
  const host = {
    programStatus,
    state: {
      appState: { availableModels: {}, swarmMode: true },
      ui: {
        requestRender,
        terminal: { rows: 40, columns: 120 },
        children: [transcriptContainer, dockChild],
      },
      transcriptContainer,
      dockContainer: undefined,
    },
    streamingUI: {
      getToolComponent: vi.fn(() => undefined),
      getActiveToolCall: vi.fn(() => undefined),
      onToolCallStart: vi.fn(),
      getTurnContext: vi.fn(() => ({ turnId: 1, step: 0 })),
      removeToolComponentIfInactive: vi.fn(),
      finalizeLiveTextBuffers: vi.fn(),
    },
    appendTranscriptEntry: vi.fn(),
    btwPanelController: { routeEvent: vi.fn(() => false) },
    updateActivityPane: vi.fn(),
  };
  const handler = new SubAgentEventHandler(host as never, {
    backgroundTasks: new Map(),
    backgroundTaskTranscriptedTerminal: new Set(),
    backgroundTaskTerminalEntries: new Map(),
    syncBackgroundAgentBadge: vi.fn(),
  });
  return { handler, host, programStatus, requestRender, transcriptContainer, dockChild };
}

function swarmComponentOf(transcriptContainer: { addChild: ReturnType<typeof vi.fn> }) {
  return transcriptContainer.addChild.mock.calls[0]?.[0] as AgentSwarmProgressComponent;
}

function drive(
  handler: SubAgentEventHandler,
  type: 'subagent.spawned' | 'subagent.started' | 'subagent.completed' | 'subagent.cancelled',
  subagentId: string,
  parentToolCallId: string,
): void {
  if (type === 'subagent.spawned' || type === 'subagent.started') {
    handler.handleAgentOpened({
      agentId: subagentId,
      type: 'agent.opened',
      source: 'subagent',
      reopened: false,
      profile: 'explore',
      parentAgentId: 'main',
      parentToolCallId,
      description: `task ${subagentId}`,
      runInBackground: false,
    });
    return;
  }
  handler.handleAgentTaskEvent({
    taskId: subagentId,
    kind: 'agent',
    agentId: subagentId,
    subagentType: 'explore',
    parentToolCallId,
    description: `task ${subagentId}`,
    status: type === 'subagent.completed' ? 'completed' : 'killed',
    resultSummary: type === 'subagent.completed' ? 'done' : undefined,
    startedAt: 0,
    endedAt: 1,
  }, false);
}

function childEvent(type: 'assistant.delta' | 'tool.call.started', subagentId: string): Event {
  return {
    sessionId: 's1',
    agentId: subagentId,
    type,
    delta: type === 'assistant.delta' ? 'hello' : undefined,
    toolCallId: type === 'tool.call.started' ? 'tool-1' : undefined,
    name: type === 'tool.call.started' ? 'Read' : undefined,
    args: {},
  } as unknown as Event;
}

function startSwarmWithChild(handler: SubAgentEventHandler): void {
  handler.handleAgentSwarmToolCallStarted('tc-1', {
    description: 'Review changed files',
    items: ['src/a.ts'],
  });
  drive(handler, 'subagent.spawned', 'child-1', 'tc-1');
  drive(handler, 'subagent.started', 'child-1', 'tc-1');
}

afterEach(() => {
  vi.useRealTimers();
});

describe('SubAgentEventHandler — naming a sub agent', () => {
  it('describes a sub agent by the task it was started for, and nothing once the session is reset', () => {
    const { handler } = makeSwarmHandler();
    drive(handler, 'subagent.spawned', 'child-1', 'tc-1');
    drive(handler, 'subagent.spawned', 'child-2', 'tc-2');

    expect(handler.descriptionOf('child-1')).toBe('task child-1');
    expect(handler.descriptionOf('child-2')).toBe('task child-2');
    expect(handler.descriptionOf('child-3')).toBeUndefined();
    handler.resetRuntimeState();
    expect(handler.descriptionOf('child-1')).toBeUndefined();
  });

  it('describes a background sub agent restored from history', () => {
    const { handler } = makeSwarmHandler();
    handler.backgroundAgentMetadata = new Map([['child-1', { agentId: 'child-1', parentToolCallId: 'tc-1', description: 'Audit files' }]]);

    expect(handler.descriptionOf('child-1')).toBe('Audit files');
  });
});

describe('SubAgentEventHandler — swarm render batching', () => {
  it('does not request a render for each child delta routed to a swarm', () => {
    vi.useFakeTimers();
    const { handler, requestRender } = makeSwarmHandler();
    startSwarmWithChild(handler);
    requestRender.mockClear();

    handler.routeChildAgentEvent(childEvent('assistant.delta', 'child-1'));
    handler.routeChildAgentEvent(childEvent('assistant.delta', 'child-1'));
    handler.routeChildAgentEvent(childEvent('tool.call.started', 'child-1'));

    expect(requestRender).not.toHaveBeenCalled();
  });

  it('still requests a render for swarm lifecycle transitions', () => {
    vi.useFakeTimers();
    const { handler, requestRender } = makeSwarmHandler();
    handler.handleAgentSwarmToolCallStarted('tc-1', {
      description: 'Review changed files',
      items: ['src/a.ts'],
    });
    drive(handler, 'subagent.spawned', 'child-1', 'tc-1');
    requestRender.mockClear();

    drive(handler, 'subagent.started', 'child-1', 'tc-1');
    drive(handler, 'subagent.completed', 'child-1', 'tc-1');

    expect(requestRender).toHaveBeenCalled();
  });

  it('drives swarm re-renders from the frame timer after deltas', () => {
    vi.useFakeTimers();
    const { handler, requestRender } = makeSwarmHandler();
    startSwarmWithChild(handler);
    requestRender.mockClear();

    handler.routeChildAgentEvent(childEvent('assistant.delta', 'child-1'));
    expect(requestRender).not.toHaveBeenCalled();

    vi.advanceTimersByTime(80);
    expect(requestRender).toHaveBeenCalledTimes(1);
  });
});

describe('SubAgentEventHandler — subagent.cancelled', () => {
  it('marks a running swarm member cancelled instead of leaving it running', () => {
    const { handler, transcriptContainer } = makeSwarmHandler();
    startSwarmWithChild(handler);
    const component = swarmComponentOf(transcriptContainer);

    drive(handler, 'subagent.cancelled', 'child-1', 'tc-1');

    const output = component.render(120).join('\n');
    expect(output).toContain('⊘');
  });

  it('keeps the batch-level cancelled label when a member cancel event follows', () => {
    const { handler, transcriptContainer } = makeSwarmHandler();
    startSwarmWithChild(handler);
    handler.routeChildAgentEvent(childEvent('assistant.delta', 'child-1'));

    handler.handleAgentSwarmToolResult(
      'tc-1',
      { output: 'The user manually interrupted this subagent batch.' } as never,
      true,
    );
    drive(handler, 'subagent.cancelled', 'child-1', 'tc-1');

    const component = swarmComponentOf(transcriptContainer);
    const output = component.render(120).join('\n');
    expect(output).toContain('⊘');
    expect(output).toContain('hello');
  });
});

describe('SubAgentEventHandler — program status', () => {
  it('reports foreground spawn and completion with the task description', () => {
    const { handler, programStatus } = makeSwarmHandler();

    drive(handler, 'subagent.spawned', 'child-1', 'tc-1');
    expect(programStatus.startSubagent).toHaveBeenCalledWith({
      agentId: 'child-1',
      title: 'task child-1',
      taskId: undefined,
    });

    drive(handler, 'subagent.completed', 'child-1', 'tc-1');
    expect(programStatus.completeSubagent).toHaveBeenCalledWith('child-1');
  });
});

describe('SubAgentEventHandler — swarm grid height measurement', () => {
  it('measures the rows after the transcript once per render pass', async () => {
    const { handler, transcriptContainer, dockChild } = makeSwarmHandler();
    startSwarmWithChild(handler);
    const component = swarmComponentOf(transcriptContainer);

    component.render(120);
    component.render(120);
    expect(dockChild.render).toHaveBeenCalledTimes(1);

    await Promise.resolve();
    component.render(120);
    expect(dockChild.render).toHaveBeenCalledTimes(2);

    handler.clearAgentSwarmProgress();
  });
});
