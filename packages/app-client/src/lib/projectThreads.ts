import type { AppProjectThread, AppProjectThreadCounts } from '@moonshot-ai/app-core/api';

export function projectThreadCountsOf(threads: readonly AppProjectThread[]): AppProjectThreadCounts {
  const counts: Required<AppProjectThreadCounts> = {
    waitingOnYou: 0,
    working: 0,
    queued: 0,
    idle: 0,
    done: 0,
    failed: 0,
    stopped: 0,
    interrupted: 0,
  };
  for (const { status } of threads) {
    if (status === 'waiting_on_you') counts.waitingOnYou += 1;
    else counts[status] += 1;
  }
  return counts;
}
