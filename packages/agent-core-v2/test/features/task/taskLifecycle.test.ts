import { describe, expect, it, vi } from 'vitest';

import type { ToolCall, UserMessage } from '@moonshot-ai/core/llm/message';
import type { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { agentTaskInfo } from '#/features/task/agent/handler';
import { AgentTaskLifecycleBridge, type AgentTaskNotificationSink } from '#/features/task/agent/taskLifecycle';
import { TaskStarted, TaskTerminated } from '#/features/task/agent/taskOps';
import type { ProcessTaskInfo } from '#/features/task/agent/types';
import type { AgentToolExecutionHandler, AgentToolFields, IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import type { ToolExecutionSnapshot, ToolResult } from '@moonshot-ai/core/tool/types';
import type { AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import type { IEventDispatcher } from '#/state/eventDispatcher';

function processInfo(taskId: string, status: ProcessTaskInfo['status'] = 'running'): ProcessTaskInfo {
  return {
    taskId,
    description: 'run tests',
    kind: 'process',
    status,
    detached: true,
    startedAt: 100,
    endedAt: status === 'running' ? null : 200,
    command: 'pnpm test',
    pid: 42,
    exitCode: status === 'completed' ? 0 : null,
    parentToolCallId: 'call-1',
  };
}

function stubHandler(options: {
  readonly info: ProcessTaskInfo;
  readonly wait: () => Promise<ToolResult>;
  readonly preview?: string;
}): Omit<AgentToolExecutionHandler, 'then'> {
  const snapshot = (): ToolExecutionSnapshot<AgentToolFields, AgentToolPrepared> => ({
    id: 'call-1',
    taskId: options.info.taskId,
    name: 'Bash',
    status: options.info.status === 'running' ? 'running' : options.info.status === 'completed' ? 'success' : options.info.status === 'killed' ? 'aborted' : 'failed',
    phase: 'execute',
    args: {},
    timing: {
      total: { startedAt: 100, endedAt: options.info.endedAt, elapsedMs: 100 },
      execute: { startedAt: 100, endedAt: options.info.endedAt, elapsedMs: 100 },
    },
    detached: true,
    fields: {
      task: {
        kind: 'process',
        description: options.info.description,
        command: options.info.command,
        pid: options.info.pid,
        exitCode: options.info.exitCode,
        parentToolCallId: 'call-1',
      },
    },
  });
  return {
    taskId: options.info.taskId,
    snapshot,
    fields: () => snapshot().fields,
    output: (maxBytes = 32 * 1024) => {
      const raw = options.preview ?? 'done';
      const totalBytes = Buffer.byteLength(raw);
      const truncated = totalBytes > maxBytes;
      const preview = truncated ? raw.slice(Math.max(0, raw.length - maxBytes)) : raw;
      return {
        path: `/tmp/${options.info.taskId}.log`,
        totalBytes,
        preview,
        truncated,
      };
    },
    wait: options.wait,
    stop: async () => ({ toolCallId: 'call-1', content: [], outcome: { type: 'aborted', error: { outcome: 'aborted', type: 'stopped', phase: 'execute', reason: 'stop' } } }),
    detach: () => undefined,
    release: () => {},
    observe: () => () => {},
  };
}

function setup() {
  const dispatched: Array<TaskStarted | TaskTerminated> = [];
  const dispatcher = {
    dispatch: vi.fn(async (event: TaskStarted | TaskTerminated) => {
      dispatched.push(event);
    }),
  } as unknown as IEventDispatcher;
  const release = vi.fn();
  const toolExecutor = { release } as unknown as IAgentToolExecutorService;
  const bridge = new AgentTaskLifecycleBridge(
    dispatcher,
    { _serviceBrand: undefined, agentId: 'main' } as IAgentScopeContext,
    toolExecutor,
  );
  const notified: UserMessage[] = [];
  const suppressed = new Set<string>();
  const sink: AgentTaskNotificationSink = {
    notify: (entry) => {
      notified.push(entry);
    },
    isSuppressed: (taskId) => suppressed.has(taskId),
    consumeSuppressed: vi.fn((taskId: string) => suppressed.delete(taskId)),
  };
  bridge.bindNotifications(sink);
  const call: ToolCall = { type: 'function', id: 'call-1', name: 'Bash', arguments: '{}' };
  return { bridge, dispatched, release, notified, suppressed, sink, call };
}

describe('AgentTaskLifecycleBridge', () => {
  it('dispatches TaskStarted and TaskTerminated and delivers a completion notification for detached shell tasks', async () => {
    const { bridge, dispatched, release, notified, call } = setup();
    let info = processInfo('bash-abcd1234');
    const handler = stubHandler({
      get info() {
        return info;
      },
      wait: async () => {
        info = processInfo('bash-abcd1234', 'completed');
        return { toolCallId: 'call-1', content: [], outcome: { type: 'success' } };
      },
    });

    bridge.trackDetachedTool(call, handler as AgentToolExecutionHandler);
    await vi.waitFor(() => {
      expect(dispatched).toHaveLength(2);
    });

    expect(dispatched[0]).toBeInstanceOf(TaskStarted);
    expect(dispatched[1]).toBeInstanceOf(TaskTerminated);
    expect(dispatched[0]).toMatchObject({ agentId: 'main', info: { taskId: 'bash-abcd1234', status: 'running', endedAt: null } });
    expect(dispatched[1]).toMatchObject({ agentId: 'main', info: { taskId: 'bash-abcd1234', status: 'completed', endedAt: 200 } });
    expect(agentTaskInfo(handler as AgentToolExecutionHandler).status).toBe('completed');
    expect(notified).toHaveLength(1);
    expect(notified[0]!.attributes?.promptId).toBe('task:bash-abcd1234:completed');
    expect(notified[0]!.attributes?.origin).toMatchObject({
      kind: 'task',
      taskId: 'bash-abcd1234',
      status: 'completed',
      notificationId: 'task:bash-abcd1234:completed',
    });
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith('bash-abcd1234');
  });

  it.each([
    { label: 'small complete output', preview: 'short-ok', contains: ['<output-preview', 'short-ok'], absent: ['<output-file'] },
    { label: 'large output over 2 KiB', preview: 'x'.repeat(2_049), contains: ['<output-file'], absent: ['<output-preview', 'x'.repeat(64)] },
  ])('handles $label by inline or file block', async ({ preview, contains, absent }) => {
    const { bridge, notified, call } = setup();
    const handler = stubHandler({
      info: processInfo('bash-a1111111', 'completed'),
      preview,
      wait: async () => ({ toolCallId: 'call-1', content: [], outcome: { type: 'success' } }),
    });
    bridge.trackDetachedTool(call, handler as AgentToolExecutionHandler);
    await vi.waitFor(() => expect(notified).toHaveLength(1));
    const text = notified[0]!.content.map((part) => ('text' in part ? part.text : '')).join('');
    expect(contains.every((snippet) => text.includes(snippet))).toBe(true);
    expect(absent.every((snippet) => !text.includes(snippet))).toBe(true);
  });

  it('suppresses model notifications for cancelled subagent tasks while still terminating the task once', async () => {
    const { bridge, dispatched, notified, suppressed, sink, call } = setup();
    suppressed.add('bash-supp0001');
    const handler = stubHandler({
      info: processInfo('bash-supp0001', 'killed'),
      wait: async () => ({ toolCallId: 'call-1', content: [], outcome: { type: 'aborted', error: { outcome: 'aborted', type: 'stopped', phase: 'execute', reason: 'stop' } } }),
    });

    bridge.trackDetachedTool(call, handler as AgentToolExecutionHandler);
    await vi.waitFor(() => {
      expect(dispatched).toHaveLength(2);
    });

    expect(notified).toEqual([]);
    expect(sink.consumeSuppressed).toHaveBeenCalledWith('bash-supp0001');
    expect(suppressed.size).toBe(0);
  });

  it('marks Tower sandbox detached tasks as notification-suppressed without notifying the model', async () => {
    const { bridge, dispatched, notified, call } = setup();
    const handler = stubHandler({
      info: processInfo('agent-tower001', 'completed'),
      wait: async () => ({ toolCallId: 'call-1', content: [], outcome: { type: 'success' } }),
    });

    bridge.trackDetachedTool(call, handler as AgentToolExecutionHandler, {
      notify: false,
      terminalNotificationSuppressed: true,
    });
    await vi.waitFor(() => {
      expect(dispatched).toHaveLength(2);
    });

    expect(dispatched[0]!.info.terminalNotificationSuppressed).toBe(true);
    expect(dispatched[1]!.info.terminalNotificationSuppressed).toBe(true);
    expect(notified).toEqual([]);
  });
});
