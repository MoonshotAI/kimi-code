import { computed, onActivated, onBeforeUnmount, onDeactivated, shallowRef, watch, type ComputedRef } from 'vue';
import { createConversationProjector } from '@moonshot-ai/app-core/client';
import type { ChatTurn } from '@moonshot-ai/app-core/client/types';
import { getClientApi } from '@moonshot-ai/app-client/client';
import { useConversations, type ConversationEntry } from '@moonshot-ai/app-client/composables';
import { agentStatesStore } from '@moonshot-ai/app-client/stores';

export interface ThreadConversation {
  turns: ComputedRef<ChatTurn[]>;
  running: ComputedRef<boolean>;
  loading: ComputedRef<boolean>;
  hasMore: ComputedRef<boolean>;
  loadingMore: ComputedRef<boolean>;
  loadMoreError: ComputedRef<boolean>;
  loadOlder: () => void;
}

export function useThreadConversation(sessionId: () => string, threadId: () => string): ThreadConversation {
  const { auxiliaryConversations: pool } = useConversations();
  const entry = shallowRef<ConversationEntry>();
  const projectors = new WeakMap<ConversationEntry, ReturnType<typeof createConversationProjector>>();
  let held: { sessionId: string; threadId: string } | undefined;

  function release(): void {
    if (held !== undefined) pool.deactivate(held.sessionId, held.threadId);
    held = undefined;
  }

  function hold(): void {
    const next = { sessionId: sessionId(), threadId: threadId() };
    if (held?.sessionId === next.sessionId && held.threadId === next.threadId) return;
    release();
    entry.value = pool.activate(next.sessionId, next.threadId);
    held = next;
  }

  watch([sessionId, threadId], hold, { immediate: true });
  onActivated(hold);
  onDeactivated(release);
  onBeforeUnmount(release);

  const current = computed(() => {
    const found = entry.value;
    return { entry: found, version: found?.version.value ?? 0 };
  });

  const turns = computed(() => {
    const found = current.value.entry;
    if (found === undefined) return [];
    let projector = projectors.get(found);
    if (projector === undefined) {
      projector = createConversationProjector();
      projectors.set(found, projector);
    }
    const api = getClientApi();
    return projector(found.view.turns, {
      sessionId: found.sessionId,
      getFileUrl: (fileId: string) => api.getFileUrl(fileId),
      getSessionMediaUrl: (sid: string, fileId: string) => api.getSessionMediaUrl(sid, fileId),
    });
  });

  return {
    turns,
    running: computed(() => agentStatesStore().running(sessionId(), threadId())),
    loading: computed(() => {
      const found = current.value.entry;
      return found !== undefined && !found.loaded && found.loadError === undefined;
    }),
    hasMore: computed(() => current.value.entry?.view.hasMore ?? false),
    loadingMore: computed(() => current.value.entry?.loadingOlder ?? false),
    loadMoreError: computed(() => current.value.entry?.loadOlderError ?? false),
    loadOlder: () => {
      const found = current.value.entry;
      if (found !== undefined) void pool.loadOlder(found);
    },
  };
}
