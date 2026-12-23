import { describe, expect, it } from 'vitest';
import { IAgentTaskService } from '@moonshot-ai/agent-core-v2';
import { IAgentTaskHistoryService } from '@moonshot-ai/agent-core-v2/features/task/agent/taskService';
import type { AgentTaskInfo } from '@moonshot-ai/agent-core-v2/features/task/agent/types';
import { SessionTaskFeed } from '../src/transport/ws/v1/sessionTaskFeed';

function taskInfo(over: Partial<AgentTaskInfo>): AgentTaskInfo {
  return {
    taskId: 't1',
    kind: 'agent',
    status: 'running',
    description: 'task',
    startedAt: 1000,
    endedAt: null,
    ...over,
  } as AgentTaskInfo;
}

describe('SessionTaskFeed initial task snapshot', () => {
  it('includes active tasks and terminal swarm member history but omits terminal non-swarm tasks', () => {
    const infos: AgentTaskInfo[] = [
      taskInfo({ taskId: 'bash-running', kind: 'process', command: 'ls', status: 'running' }),
      taskInfo({ taskId: 'bash-done', kind: 'process', command: 'ls', status: 'completed', endedAt: 2000 }),
      taskInfo({ taskId: 'agent-1', agentId: 'agent-1', status: 'completed', endedAt: 2000, swarmIndex: 1, parentToolCallId: 'call-1', resultSummary: 'done result' }),
      taskInfo({ taskId: 'agent-2', agentId: 'agent-2', status: 'running', swarmIndex: 2, parentToolCallId: 'call-1' }),
    ];
    const tasks = {
      list: (activeOnly: boolean) => (activeOnly ? infos.filter((i) => i.status === 'running') : infos),
    };
    const history = { values: () => infos[Symbol.iterator]() };
    const handle = {
      accessor: {
        get: (id: unknown) => (id === IAgentTaskService ? tasks : id === IAgentTaskHistoryService ? history : undefined),
      },
    };
    const agents = {
      list: () => [],
      handleOf: (id: string) => (id === 'main' ? handle : undefined),
      onDidCreate: () => ({ dispose: () => {} }),
      onDidClose: () => ({ dispose: () => {} }),
    };
    const feed = new SessionTaskFeed(agents as never, () => {});
    try {
      const snapshot = feed.running('main');
      expect(snapshot.map((t) => t.task_id).toSorted()).toEqual(['agent-1', 'agent-2', 'bash-running']);
      expect(snapshot.find((t) => t.task_id === 'agent-1')).toMatchObject({ status: 'ended', outcome: 'completed', result_summary: 'done result', swarm_index: 1 });
    } finally {
      feed.dispose();
    }
  });
});
