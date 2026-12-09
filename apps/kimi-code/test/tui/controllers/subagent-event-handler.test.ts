import { afterEach, describe, expect, it, jest } from 'bun:test';

import type { Event } from '@moonshot-ai/kimi-code-sdk';

import type { AgentSwarmProgressComponent } from '#/tui/components/messages/agent-swarm-progress';
import {
  SubAgentEventHandler,
  type SubagentLifecycleEvent,
} from '#/tui/controllers/subagent-event-handler';

function makeSwarmHandler() {
  const requestRender = jest.fn();
  const transcriptContainer = { addChild: jest.fn() };
  const dockChild = { render: jest.fn(() => ['dock line']) };
  const host = {
    state: {
      appState: { availableModels: {} },
      ui: {
        requestRender,
        terminal: { rows: 40, columns: 120 },
        children: [transcriptContainer, dockChild],
      },
      transcriptContainer,
      dockContainer: undefined,
    },
    streamingUI: {
      getToolComponent: jest.fn(() => undefined),
      getActiveToolCall: jest.fn(() => undefined),
      onToolCallStart: jest.fn(),
      getTurnContext: jest.fn(() => ({ turnId: 1, step: 0 })),
      removeToolComponentIfInactive: jest.fn(),
      finalizeLiveTextBuffers: jest.fn(),
    },
    appendTranscriptEntry: jest.fn((_entry: unknown, component: unknown) => {
      // Mirror the real host wiring so `swarmComponentOf` can reach the
      // component the handler appended.
      transcriptContainer.addChild(component as never);
    }),
    btwPanelController: { routeEvent: jest.fn(() => false) },
    updateActivityPane: jest.fn(),
    promptOptimizerActivity: { applyEvent: jest.fn() },
    draftReviewActivity: { begin: jest.fn(), applyEvent: jest.fn(), clear: jest.fn() },
  };
  const handler = new SubAgentEventHandler(host as never, {
    backgroundTasks: new Map(),
    backgroundTaskTranscriptedTerminal: new Set(),
    backgroundTaskTerminalEntries: new Map(),
    syncBackgroundAgentBadge: jest.fn(),
  });
  return {
    handler,
    host,
    requestRender,
    transcriptContainer,
    dockChild,
    promptOptimizerActivity: host.promptOptimizerActivity,
    draftReviewActivity: host.draftReviewActivity,
  };
}

function swarmComponentOf(transcriptContainer: { addChild: ReturnType<typeof jest.fn> }) {
  return transcriptContainer.addChild.mock.calls[0]?.[0] as AgentSwarmProgressComponent;
}

function lifecycleEvent(
  type: 'subagent.spawned' | 'subagent.started' | 'subagent.completed' | 'subagent.cancelled',
  subagentId: string,
  parentToolCallId: string,
): SubagentLifecycleEvent {
  return {
    sessionId: 's1',
    agentId: 'main',
    type,
    subagentId,
    subagentName: 'explore',
    parentToolCallId,
    description: `task ${subagentId}`,
    runInBackground: false,
    resultSummary: type === 'subagent.completed' ? 'done' : undefined,
  } as unknown as SubagentLifecycleEvent;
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
  handler.handleLifecycleEvent(lifecycleEvent('subagent.spawned', 'child-1', 'tc-1'));
  handler.handleLifecycleEvent(lifecycleEvent('subagent.started', 'child-1', 'tc-1'));
}

afterEach(() => {
  jest.useRealTimers();
});

describe('SubAgentEventHandler — swarm render batching', () => {
  it('does not request a render for each child delta routed to a swarm', () => {
    jest.useFakeTimers();
    const { handler, requestRender } = makeSwarmHandler();
    startSwarmWithChild(handler);
    requestRender.mockClear();

    handler.routeChildAgentEvent(childEvent('assistant.delta', 'child-1'));
    handler.routeChildAgentEvent(childEvent('assistant.delta', 'child-1'));
    handler.routeChildAgentEvent(childEvent('tool.call.started', 'child-1'));

    expect(requestRender).not.toHaveBeenCalled();
  });

  it('still requests a render for swarm lifecycle transitions', () => {
    jest.useFakeTimers();
    const { handler, requestRender } = makeSwarmHandler();
    handler.handleAgentSwarmToolCallStarted('tc-1', {
      description: 'Review changed files',
      items: ['src/a.ts'],
    });
    handler.handleLifecycleEvent(lifecycleEvent('subagent.spawned', 'child-1', 'tc-1'));
    requestRender.mockClear();

    handler.handleLifecycleEvent(lifecycleEvent('subagent.started', 'child-1', 'tc-1'));
    handler.handleLifecycleEvent(lifecycleEvent('subagent.completed', 'child-1', 'tc-1'));

    expect(requestRender).toHaveBeenCalled();
  });

  it('drives swarm re-renders from the frame timer after deltas', () => {
    jest.useFakeTimers();
    const { handler, requestRender } = makeSwarmHandler();
    startSwarmWithChild(handler);
    requestRender.mockClear();

    handler.routeChildAgentEvent(childEvent('assistant.delta', 'child-1'));
    expect(requestRender).not.toHaveBeenCalled();

    jest.advanceTimersByTime(80);
    expect(requestRender).toHaveBeenCalledTimes(1);
  });
});

describe('SubAgentEventHandler — draft review activity', () => {
  it('feeds a draft-reviewer helper to the activity row and clears it at the terminal event', () => {
    const { handler, draftReviewActivity, promptOptimizerActivity } = makeSwarmHandler();
    const spawned = {
      ...lifecycleEvent('subagent.spawned', 'reviewer-1', 'draft-review:reviewer-1'),
      subagentName: 'draft-reviewer',
    } as SubagentLifecycleEvent;
    handler.handleLifecycleEvent(spawned);

    const turnStarted = {
      sessionId: 's1',
      agentId: 'reviewer-1',
      type: 'turn.started',
      origin: { kind: 'system_trigger', name: 'subagent', backgroundHelper: 'draft_review' },
    } as unknown as Event;

    handler.routeChildAgentEvent(turnStarted);

    expect(draftReviewActivity.begin).toHaveBeenCalledTimes(1);
    expect(draftReviewActivity.applyEvent).toHaveBeenCalledWith(turnStarted);
    expect(promptOptimizerActivity.applyEvent).not.toHaveBeenCalled();

    handler.handleLifecycleEvent({
      sessionId: 's1',
      agentId: 'main',
      type: 'subagent.completed',
      subagentId: 'reviewer-1',
      subagentName: 'draft-reviewer',
      parentToolCallId: 'draft-review:reviewer-1',
      runInBackground: false,
      resultSummary: 'done',
    } as unknown as SubagentLifecycleEvent);

    expect(draftReviewActivity.clear).toHaveBeenCalledTimes(1);
  });

  it('clears draftReviewActivity when dropForegroundOnlyActivityRecords runs after an aborted turn', () => {
    const { handler, draftReviewActivity } = makeSwarmHandler();
    handler.routeChildAgentEvent({
      sessionId: 's1',
      agentId: 'reviewer-2',
      type: 'turn.started',
      origin: { kind: 'system_trigger', name: 'subagent', backgroundHelper: 'draft_review' },
    } as unknown as Event);

    handler.dropForegroundOnlyActivityRecords();

    expect(draftReviewActivity.clear).toHaveBeenCalledTimes(1);
  });
});

describe('SubAgentEventHandler — subagent.cancelled', () => {
  it('marks a running swarm member cancelled instead of leaving it running', () => {
    const { handler, transcriptContainer } = makeSwarmHandler();
    startSwarmWithChild(handler);
    const component = swarmComponentOf(transcriptContainer);

    handler.handleLifecycleEvent(lifecycleEvent('subagent.cancelled', 'child-1', 'tc-1'));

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
    handler.handleLifecycleEvent(lifecycleEvent('subagent.cancelled', 'child-1', 'tc-1'));

    const component = swarmComponentOf(transcriptContainer);
    const output = component.render(120).join('\n');
    expect(output).toContain('⊘');
    expect(output).toContain('hello');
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
