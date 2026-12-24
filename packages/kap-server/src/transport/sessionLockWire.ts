import type { SessionTakeoverResult } from '@moonshot-ai/agent-core-v2';
import type { PublicSessionLockHolder } from '@moonshot-ai/agent-core-v2/persistence/interface/sessionLock';

import type { TakeoverSessionResponse } from '../protocol/rest-session';
import type { SessionLockHolderWire } from '../protocol/session';

export function toWireLockHolder(holder: PublicSessionLockHolder | undefined): SessionLockHolderWire | undefined {
  if (holder === undefined) return undefined;
  return {
    pid: holder.pid,
    hostname: holder.hostname,
    client_identity: holder.clientIdentity,
    ...(holder.clientDisplayName === undefined ? {} : { client_display_name: holder.clientDisplayName }),
    started_at: holder.startedAt,
  };
}

export function toWireTakeoverResponse(
  result: SessionTakeoverResult,
  holder?: PublicSessionLockHolder,
): TakeoverSessionResponse {
  const baseHolder = toWireLockHolder(holder);
  if (result.status === 'accepted' || result.status === 'already_writable') {
    return { taken_over: true, status: result.status };
  }
  if (result.status === 'declined') {
    return {
      taken_over: false,
      status: 'declined',
      reason: result.reason,
      ...(result.backgroundTasks === undefined
        ? {}
        : {
            background_tasks: result.backgroundTasks.map((task) => ({
              task_id: task.taskId,
              ...(task.toolName === undefined ? {} : { tool_name: task.toolName }),
              ...(task.description === undefined ? {} : { description: task.description }),
              ...(task.startedAt === undefined ? {} : { started_at: task.startedAt }),
            })),
          }),
      ...(baseHolder === undefined ? {} : { holder: baseHolder }),
    };
  }
  return {
    taken_over: false,
    status: result.status,
    ...(baseHolder === undefined ? {} : { holder: baseHolder }),
  };
}
