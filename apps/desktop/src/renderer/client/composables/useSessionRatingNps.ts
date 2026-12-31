import { NPS_STATUS_CHECK_THROTTLE_MS } from '@moonshot-ai/kimi-code-product/session-rating';
import { getClientApi } from '../client/api';
import type { AppNpsStatusValue } from '../../core/api';

export interface NpsReturnStatusTarget {
  readonly sessionId: string;
  readonly appearanceId: string;
}

export interface NpsReturnStatusSyncDeps {
  readonly activeTargets: () => readonly NpsReturnStatusTarget[];
  readonly applyStatus: (sessionId: string, appearanceId: string, status: AppNpsStatusValue) => void;
}

export function createNpsReturnStatusSync(deps: NpsReturnStatusSyncDeps): {
  sync(): void;
  reset(): void;
} {
  const inFlight = new Set<string>();
  const lastCheckedAt = new Map<string, number>();

  function sync(): void {
    const now = Date.now();
    for (const { sessionId, appearanceId } of deps.activeTargets()) {
      const key = `${sessionId}:${appearanceId}`;
      if (inFlight.has(key)) continue;
      const previous = lastCheckedAt.get(key);
      if (previous !== undefined && now - previous < NPS_STATUS_CHECK_THROTTLE_MS) continue;
      inFlight.add(key);
      lastCheckedAt.set(key, now);
      void getClientApi()
        .checkSessionNpsStatus(sessionId, appearanceId)
        .then((status) => {
          deps.applyStatus(sessionId, appearanceId, status);
        })
        .catch(() => undefined)
        .finally(() => {
          inFlight.delete(key);
        });
    }
  }

  function reset(): void {
    inFlight.clear();
    lastCheckedAt.clear();
  }

  return { sync, reset };
}
