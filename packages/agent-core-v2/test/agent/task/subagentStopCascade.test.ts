import { describe, expect, it, vi } from 'vitest';

import { SubagentTool } from '#/agent/tools/agent/agentTool';
import { IAgentTaskService } from '#/agent/task/task';

describe('SubagentTool child task stop cascade', () => {
  it('stops active background tasks owned by the subagent when the parent stops the subagent task', async () => {
    const childStop = vi.fn(async () => undefined);
    const childTasks = {
      list: vi.fn(() => [{ taskId: 'bash-child-1', status: 'running' }]),
      stop: childStop,
    };
    const childHandle = {
      id: 'agent-child-1',
      accessor: {
        get: (token: unknown) => (token === IAgentTaskService ? childTasks : undefined),
      },
    };
    const controller = new AbortController();
    let registeredStop:
      | ((context: { readonly reason: unknown; readonly abandon: () => void }) => void)
      | undefined;

    const tool = Object.create(SubagentTool.prototype) as unknown as {
      agentLifecycle: { handleOf: (id: string) => unknown };
      config: { get: () => unknown };
      callerAgentId: string;
      canRunInBackground: () => boolean;
      parseSubagentInput: () => { requestedProfileName: string; resumeAgentId: undefined };
      launch: () => Promise<{
        agentId: string;
        profileName: string;
        model: string;
        modelSource: string;
        result: Promise<{ status: 'aborted'; output: string }>;
      }>;
      execution: (
        args: Record<string, unknown>,
        ctx: Record<string, unknown>,
        setStop: (fn: (context: { readonly reason: unknown; readonly abandon: () => void }) => void) => void,
      ) => Promise<unknown>;
    };

    let resolveSubagent!: (value: { status: 'aborted'; output: string }) => void;
    const subagentResult = new Promise<{ status: 'aborted'; output: string }>((resolve) => {
      resolveSubagent = resolve;
    });

    tool.agentLifecycle = {
      handleOf: (id: string) => (id === 'agent-child-1' ? childHandle : undefined),
    };
    tool.config = { get: () => undefined };
    tool.callerAgentId = 'main';
    tool.canRunInBackground = () => true;
    tool.parseSubagentInput = () => ({ requestedProfileName: 'coder', resumeAgentId: undefined });
    tool.launch = async () => ({
      agentId: 'agent-child-1',
      profileName: 'coder',
      model: 'k2.5',
      modelSource: 'default',
      result: subagentResult,
    });

    const running = tool.execution(
      {
        description: 'run background work',
        prompt: 'start bash task',
        run_in_background: true,
      },
      {
        toolCallId: 'tc-1',
        taskId: 'task-subagent-1',
        signal: controller.signal,
        detach: vi.fn(),
        onDetach: vi.fn(),
        write: vi.fn(),
        set: vi.fn(),
      },
      (fn) => {
        registeredStop = fn;
      },
    );

    await vi.waitFor(() => {
      expect(registeredStop).toBeDefined();
    });

    registeredStop!({ reason: 'Stopped by parent', abandon: vi.fn() });
    expect(childTasks.list).toHaveBeenCalledWith(true);
    expect(childStop).toHaveBeenCalledWith('bash-child-1', 'Stopped by parent');

    resolveSubagent({ status: 'aborted', output: '' });
    await running;
  });
});
