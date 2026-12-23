import { describe, expect, it } from 'vitest';
import type { AgentTaskLifecycleBridge } from '#/features/task/agent/taskLifecycle';
import type { SubagentTaskInfo } from '#/features/task/agent/types';
import type { AgentRunAttemptHandle } from '#/features/swarm/session/agentRunBatch';
import type { SessionSwarmTask } from '#/features/swarm/session/sessionSwarm';
import { SwarmMemberTasks } from '#/features/swarm/session/swarmMemberTask';

function resumeTask(parentToolCallId: string, swarmIndex: number): SessionSwarmTask {
  return {
    kind: 'resume',
    resumeAgentId: 'agent-shared',
    data: {},
    profileName: 'subagent',
    parentToolCallId,
    prompt: 'continue',
    description: 'resumed member',
    swarmIndex,
    runInBackground: false,
  };
}

function handleFor(agentId: string): AgentRunAttemptHandle {
  return {
    agentId,
    profileName: 'coder',
    completion: Promise.resolve({ result: 'done' }),
  };
}

describe('SwarmMemberTasks task identity', () => {
  it('keeps distinct taskIds when the same subagent is resumed across different swarm batches', () => {
    const infos: SubagentTaskInfo[] = [];
    const bridge = {
      started: (info: SubagentTaskInfo) => infos.push(info),
      terminated: (info: SubagentTaskInfo) => infos.push(info),
    } as unknown as AgentTaskLifecycleBridge;

    const batchA = resumeTask('call-batch-a', 1);
    const batchB = resumeTask('call-batch-b', 1);
    const tasksA = new SwarmMemberTasks(bridge, [batchA]);
    const tasksB = new SwarmMemberTasks(bridge, [batchB]);

    tasksA.started(batchA, handleFor('agent-shared'));
    tasksB.started(batchB, handleFor('agent-shared'));
    tasksA.settled({ task: batchA, status: 'completed', result: 'A done' });
    tasksB.settled({ task: batchB, status: 'completed', result: 'B done' });

    expect(new Set(infos.slice(-2).map((i) => i.taskId)).size).toBe(2);
    expect(infos[0]?.taskId).toBe(infos[2]?.taskId);
    expect(infos[1]?.taskId).toBe(infos[3]?.taskId);
    expect(infos.map((info) => info.agentId)).toEqual([
      'agent-shared', 'agent-shared', 'agent-shared', 'agent-shared',
    ]);
    const lastTwo = infos.slice(-2);
    expect(lastTwo.map((i) => i.parentToolCallId)).toEqual(['call-batch-a', 'call-batch-b']);
    expect(lastTwo.map((i) => i.terminalNotificationSuppressed)).toEqual([true, true]);
  });
});
