import { computed } from 'vue';
import { pendingPromptTurn } from '../../core/client';
import type { ChatTurn } from '../../core/client/types';
import type { ModelContextSnapshot } from '../../core/conversation';
import { getClientApi } from '../client/api';
import { firstPromptsFor } from '../lib/firstPromptDrafts';
import { modeStore } from '../stores/mode';
import { promptStore } from '../stores/prompt';
import { sessionsStore } from '../stores/sessions';
import { useConversations } from './useConversations';
import { useDebugContextOverlay } from './useDebugContextOverlay';
import { useMainConversation } from './useMainConversation';
import { useOptimisticPrompts } from './useOptimisticPrompts';
import { useWorkspaceViews } from './useWorkspaceViews';

function createMainTranscript() {
  const { mainConversationProjector } = useConversations();
  const { activeMainConversation } = useMainConversation();
  const { pendingTranscriptOptimisticMessages } = useOptimisticPrompts();
  const { showDebugContext } = useDebugContextOverlay();
  const { activeWorkspaceId } = useWorkspaceViews();

  const getFileUrl = (fileId: string): string => getClientApi().getFileUrl(fileId);
  const getSessionMediaUrl = (sessionId: string, fileId: string): string =>
    getClientApi().getSessionMediaUrl(sessionId, fileId);

  const firstPrompt = computed(() =>
    firstPromptsFor(activeWorkspaceId.value, sessionsStore().activeSessionId, promptStore().draftEntryNonce)
      .find((item) => item.status === 'pending'),
  );

  const turns = computed<ChatTurn[]>(() => {
    const sid = sessionsStore().activeSessionId;
    const waiting = firstPrompt.value?.message;
    const options = {
      sessionId: sid ?? '',
      getFileUrl,
      getSessionMediaUrl,
      swarmMode: sid === undefined ? false : modeStore().swarmModeBySession[sid] ?? false,
      debugContext: showDebugContext.value,
    };
    const held = sid ? promptStore().heldFirstPromptBySession[sid] : undefined;
    const unechoed = sid ? pendingTranscriptOptimisticMessages(sid) : [];
    const uncovered = [held, waiting, ...unechoed].filter((message) => message !== undefined);
    const conversation = sid ? activeMainConversation() : null;
    if (conversation === null) {
      return uncovered
        .filter((message) => message.metadata?.['kimiWeb.opensConversation'] === true)
        .map((message, index) => pendingPromptTurn(message, index + 1, options));
    }
    const base = mainConversationProjector(conversation.view.turns, options);
    if (uncovered.length === 0) return base;
    const startNo = base.filter((turn) => turn.role !== 'compaction').length + 1;
    return [...base, ...uncovered.map((msg, index) => pendingPromptTurn(msg, startNo + index, options))];
  });

  const activeModelContext = computed<ModelContextSnapshot | undefined>(() =>
    showDebugContext.value ? activeMainConversation()?.view.modelContext : undefined,
  );

  return { turns, firstPrompt, activeModelContext, getFileUrl, getSessionMediaUrl };
}

let sharedTranscript: ReturnType<typeof createMainTranscript> | undefined;

export function useMainTranscript() {
  sharedTranscript ??= createMainTranscript();
  return sharedTranscript;
}
