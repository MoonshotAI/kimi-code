import type { CronExecutionIntent } from './cronExecutionOps';
import type { CronTask } from './cronTask';

export type CronExecutionState = 'queued' | 'handing_off' | 'running' | 'waiting_approval' | 'waiting_result' | 'finished' | 'failed' | 'interrupted' | 'cancelled' | 'needs_review';
export type CronPlanState = 'active' | 'cancelled' | 'one_shot_fired' | 'expired' | 'legacy_ended';
export type CronFailureKind = 'permission' | 'quota' | 'rate_limit' | 'other';
export const cronFailureMessages: Record<CronFailureKind, string> = {
  permission: 'Permission denied.', quota: 'Provider quota exhausted.',
  rate_limit: 'Provider rate limit reached.', other: 'Execution failed.',
};

export type CronResultRef =
  | { kind: 'session'; turnId: string }
  | { kind: 'file'; artifactId: string }
  | { kind: 'background'; taskId: string }
  | { kind: 'market'; workspaceId: string; cardId: string; runId: string };

export type CronExecution = CronExecutionIntent & {
  handedOffAt?: number;
  startedAt?: number;
  finishedAt?: number;
  failureKind?: CronFailureKind;
  error?: string;
  state: CronExecutionState;
  turnIds: string[];
  toolCallIds: string[];
  resultRefs: CronResultRef[];
};

export function isUnresolvedCronExecution(entry: CronExecution): boolean {
  return (entry.finishedAt === undefined || entry.state === 'needs_review') && entry.state !== 'cancelled';
}

export interface CronExecutionModel {
  tasks: Map<string, {
    task: CronTask;
    planState: CronPlanState;
    endedAt?: number;
    lastRecordedOccurrence?: number;
    historyIncomplete?: true;
  }>;
  executions: Map<string, CronExecution>;
  idempotencyKeys: Map<string, string>;
}
