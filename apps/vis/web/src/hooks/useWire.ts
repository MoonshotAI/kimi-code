import { useQuery } from '@tanstack/react-query';

import { api } from '../api';

/** How long an unused wire / context payload stays cached. A wire is never
 *  refetched (staleTime: Infinity), so keeping every agent's full record list
 *  alive for the global 30 minutes pins whole sessions in memory. */
export const WIRE_GC_TIME_MS = 5 * 60 * 1000;

export function useWire(
  sessionId: string | undefined,
  agentId: string | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: ['session', sessionId, 'wire', agentId] as const,
    queryFn: () => api.getWire(sessionId!, agentId!),
    enabled: !!sessionId && !!agentId && enabled,
    gcTime: WIRE_GC_TIME_MS,
  });
}
