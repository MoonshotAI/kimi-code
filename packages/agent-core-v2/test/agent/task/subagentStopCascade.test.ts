import { describe, expect, it, vi } from 'vitest';

import { SubagentTool } from '#/agent/tools/agent/agentTool';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentTaskService } from '#/agent/task/task';

describe('SubagentTool child task stop cascade', () => {
  it('suppresses child notifications and stops active background tasks when the parent stops a live subagent', async () => {
    const events: string[] = [];
    const suppressTaskNotifications = vi.fn((taskIds: readonly string[]) => {
      events.push(`suppress:${taskIds.join(',')}`);
    });
    const childStop = vi.fn(async (taskId: string, reason?: string) => {
      events.push(`stop:${taskId}:${reason ?? ''}`);
    });
    const childTasks = {
      list: vi.fn(() => [{ taskId: 'bash-child-1', status: 'running' }]),
      stop: childStop,
    };
    const childLoop = {
      suppressTaskNotifications,
    };
    const childHandle = {
      id: 'agent-child-1',
      accessor: {
        get: (token: unknown) => {
          if (token === IAgentTaskService) return childTasks;
          if (token === IAgentLoopService) return childLoop;
          return undefined;
        },
      },
    };
    const parentSignalController = new AbortController();
    let registeredStop:
      | ((context: { readonly reason: unknown; readonly abandon: () => void }) => void)
      | undefined;

    const tool = Object.create(SubagentTool.prototype) as unknown as {
      agentLifecycle: { handleOf: (id: string) => unknown };
      config: { get: () => unknown };
      callerAgentId: string;
      canRunInBackground: () => boolean;
      parseSubagentInput: () => { requestedProfileName: string; resumeAgentId: undefined };
      launch: (
        args: Record<string, unknown>,
        toolCallId: string,
        launchController: AbortController,
      ) => Promise<{
        agentId: string;
        profileName: string;
        model: string;
        modelSource: string;
        completion: Promise<{ readonly result: string; readonly stopReason: string }>;
        partialOutput: () => string;
      }>;
      execution: (
        args: Record<string, unknown>,
        ctx: Record<string, unknown>,
        setStop: (fn: (context: { readonly reason: unknown; readonly abandon: () => void }) => void) => void,
      ) => Promise<unknown>;
    };

    let settled = false;
    tool.agentLifecycle = {
      handleOf: (id: string) => (id === 'agent-child-1' ? childHandle : undefined),
    };
    tool.config = { get: () => undefined };
    tool.callerAgentId = 'main';
    tool.canRunInBackground = () => true;
    tool.parseSubagentInput = () => ({ requestedProfileName: 'coder', resumeAgentId: undefined });
    tool.launch = async (_args, _toolCallId, launchController) => ({
      agentId: 'agent-child-1',
      profileName: 'coder',
      model: 'k2.5',
      modelSource: 'default',
      partialOutput: () => '',
      completion: new Promise((_resolve, reject) => {
        launchController.signal.addEventListener(
          'abort',
          () => {
            const abortError = new Error(String(launchController.signal.reason ?? 'Aborted'));
            abortError.name = 'AbortError';
            reject(abortError);
          },
          { once: true },
        );
      }),
    });

    const running = tool
      .execution(
        {
          description: 'run background work',
          prompt: 'start bash task',
          run_in_background: true,
        },
        {
          toolCallId: 'tc-1',
          taskId: 'task-subagent-1',
          signal: parentSignalController.signal,
          detach: vi.fn(),
          onDetach: vi.fn(),
          write: vi.fn(),
          set: vi.fn(),
        },
        (fn) => {
          registeredStop = fn;
        },
      )
      .finally(() => {
        settled = true;
      });

    await vi.waitFor(() => {
      expect(registeredStop).toBeDefined();
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    parentSignalController.abort('Stopped by parent');
    registeredStop!({ reason: 'Stopped by parent', abandon: vi.fn() });

    expect(childTasks.list).toHaveBeenCalledWith(true);
    expect(suppressTaskNotifications).toHaveBeenCalledWith(['bash-child-1']);
    expect(childStop).toHaveBeenCalledWith('bash-child-1', 'Stopped by parent');
    expect(events).toEqual(['suppress:bash-child-1', 'stop:bash-child-1:Stopped by parent']);

    await running;
    expect(settled).toBe(true);
  });
});
