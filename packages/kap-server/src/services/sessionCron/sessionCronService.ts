import {
  getLiveSessionById,
  IAgentCronService,
  IAgentLifecycleService,
  IEventDispatcher,
  MAIN_AGENT_ID,
  type Scope,
} from '@moonshot-ai/agent-core-v2';

import type { CronJobState } from '../../protocol/rest-cron';
import { readCronJobs } from '../../transport/ws/v1/agentState';

export type ListLiveSessionCronResult =
  | { ok: true; jobs: readonly CronJobState[] }
  | { ok: false; reason: 'session_not_found' };

export type DeleteLiveSessionCronResult =
  | { ok: true }
  | { ok: false; reason: 'session_not_found' | 'job_not_found' };

export function listLiveSessionCronJobs(core: Scope, sessionId: string): ListLiveSessionCronResult {
  const main = getLiveMainAgent(core, sessionId);
  if (main === undefined) return { ok: false, reason: 'session_not_found' };
  return { ok: true, jobs: readCronJobs(main) };
}

export async function deleteLiveSessionCronJob(
  core: Scope,
  sessionId: string,
  jobId: string,
): Promise<DeleteLiveSessionCronResult> {
  const main = getLiveMainAgent(core, sessionId);
  if (main === undefined) return { ok: false, reason: 'session_not_found' };

  const cron = main.accessor.get(IAgentCronService);
  const removed = cron.removeTasks([jobId]);
  if (removed.length === 0) return { ok: false, reason: 'job_not_found' };

  await main.accessor.get(IEventDispatcher).flush();
  cron.emitDeleted(jobId);
  return { ok: true };
}

function getLiveMainAgent(core: Scope, sessionId: string) {
  const live = getLiveSessionById(core.accessor, sessionId);
  return live?.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID);
}
