import { computed, ref, shallowRef, watch, type Ref } from 'vue';
import type { ReadRequestOptions, SessionContextSummary } from '../../core/api';
import { getClientApi, sessionObservationOptions } from '../client';

export interface ContextUsageDeps {
  open: Readonly<Ref<boolean>>;
  sessionId: Readonly<Ref<string | null | undefined>>;
  agentId?: () => string | undefined;
  used: () => number | undefined;
  running: Readonly<Ref<boolean>>;
  compacting: Readonly<Ref<boolean>>;
  turns: Readonly<Ref<readonly unknown[] | undefined>>;
  onSessionChange: () => void;
  onRefreshed: () => void;
}

export function useContextUsage({ open, sessionId, agentId: targetAgentId, used, running, compacting, turns, onSessionChange, onRefreshed }: ContextUsageDeps) {
  const snapshot = shallowRef<SessionContextSummary | null>(null);
  const loading = ref(false);
  const error = ref('');
  let fetchToken = 0;

  async function refresh(options?: ReadRequestOptions): Promise<void> {
    const sid = sessionId.value;
    const agentId = targetAgentId?.();
    if (!open.value || !sid) {
      loading.value = false;
      return;
    }
    if (snapshot.value && (snapshot.value.session_id !== sid || (agentId !== undefined && snapshot.value.agent_id !== agentId))) {
      snapshot.value = null;
    }
    const token = ++fetchToken;
    loading.value = true;
    error.value = '';
    try {
      const next = await getClientApi().getSessionContextSummary(sid, agentId, options);
      if (token !== fetchToken || !open.value || sessionId.value !== sid) return;
      snapshot.value = next;
    } catch (err) {
      if (token !== fetchToken || !open.value || sessionId.value !== sid) return;
      if (err instanceof Error && err.name === 'AbortError') return;
      error.value = err instanceof Error ? err.message : String(err);
    } finally {
      if (token === fetchToken) loading.value = false;
    }
  }

  watch(sessionId, () => {
    snapshot.value = null;
    error.value = '';
    loading.value = false;
    onSessionChange();
  });

  const canCompact = computed(() => {
    if (!open.value || !sessionId.value) return false;
    if (running.value || turns.value === undefined) return true;
    return turns.value.length > 0;
  });

  watch(
    [open, sessionId, used, running, compacting],
    ([isOpen, sid, nextUsed, isRunning, isCompacting], [wasOpen, prevSid, prevUsed, wasRunning, wasCompacting]) => {
      if (!isOpen) {
        loading.value = false;
        return;
      }
      if (
        wasOpen &&
        sid === prevSid &&
        nextUsed === prevUsed &&
        isRunning === wasRunning &&
        isCompacting &&
        !wasCompacting
      ) {
        return;
      }
      void refresh(wasOpen ? sessionObservationOptions(sid ?? undefined) : undefined).then(() => {
        if (open.value) onRefreshed();
      });
    },
  );

  return { snapshot, loading, error, canCompact };
}
