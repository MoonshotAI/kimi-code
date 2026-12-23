import { TaskControl } from '@moonshot-ai/core/task/control';
import type { AgentTaskLifecycleBridge } from '#/features/task/agent/taskLifecycle';
import type { SubagentTaskInfo } from '#/features/task/agent/types';

import type { AgentRunAttemptHandle } from './agentRunBatch';
import type { SessionSwarmRunResult, SessionSwarmTask } from './sessionSwarm';

type MemberProjection = {
  info: SubagentTaskInfo;
  control?: TaskControl;
  settled?: boolean;
};

export class SwarmMemberTasks {
  private readonly members = new Map<SessionSwarmTask, MemberProjection>();

  constructor(
    private readonly bridge: AgentTaskLifecycleBridge | undefined,
    members: readonly SessionSwarmTask[],
  ) {
    for (const member of members) {
      this.members.set(member, {
        info: {
          taskId: `${member.parentToolCallId}:${String(member.swarmIndex ?? 0)}`,
          description: member.description,
          kind: 'agent',
          status: 'running',
          detached: member.runInBackground,
          terminalNotificationSuppressed: true,
          startedAt: 0,
          endedAt: null,
          agentId: member.kind === 'resume' ? member.resumeAgentId : undefined,
          subagentType: member.profileName,
          parentToolCallId: member.parentToolCallId,
          model: member.kind === 'spawn' ? member.plan.model : undefined,
          thinkingEffort: member.kind === 'spawn' ? member.plan.thinking : undefined,
          swarmIndex: member.swarmIndex,
        },
      });
    }
  }

  started(member: SessionSwarmTask, handle: AgentRunAttemptHandle): void {
    const entry = this.members.get(member);
    if (entry === undefined || entry.control?.settled === true) return;
    const firstStart = entry.control === undefined;
    entry.info = {
      ...entry.info,
      taskId: entry.info.taskId || handle.agentId,
      agentId: handle.agentId,
      subagentType: handle.profileName,
      model: handle.model ?? entry.info.model,
      thinkingEffort: handle.thinkingEffort ?? entry.info.thinkingEffort,
      stateReason: undefined,
      startedAt: firstStart ? Date.now() : entry.info.startedAt,
    };
    if (!firstStart) return;
    const control = new TaskControl({
      taskId: handle.agentId,
      onStarted: () => this.bridge?.started(entry.info),
      onSettled: () => this.bridge?.terminated(entry.info),
    });
    entry.control = control;
    control.start();
  }

  suspended(member: SessionSwarmTask, reason: string): void {
    const entry = this.members.get(member);
    if (entry === undefined || entry.control?.settled === true) return;
    entry.info = { ...entry.info, stateReason: reason };
  }

  settled(result: SessionSwarmRunResult): void {
    const entry = this.members.get(result.task);
    if (entry === undefined || entry.settled === true) return;
    entry.settled = true;
    entry.info = {
      ...entry.info,
      taskId:
        entry.info.taskId ||
        `swarm:${entry.info.parentToolCallId ?? 'batch'}:${String(entry.info.swarmIndex ?? 0)}`,
      agentId: result.agentId ?? entry.info.agentId,
      status: statusOf(result),
      endedAt: Date.now(),
      stopReason: result.error,
      stateReason: undefined,
      resultSummary: result.result,
    };
    if (entry.control !== undefined) entry.control.seal();
    else this.bridge?.terminated(entry.info);
  }

  failAll(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    for (const member of this.members.keys()) {
      this.settled({ task: member, status: 'failed', error: message });
    }
  }
}

function statusOf(result: SessionSwarmRunResult): SubagentTaskInfo['status'] {
  switch (result.status) {
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'aborted':
      return 'killed';
  }
}
