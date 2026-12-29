import { computed, watch } from 'vue';
import { pendingPromptTurn } from '../../core/client';
import type { ChatTurn } from '../../core/client/types';
import type { ModelContextSnapshot } from '../../core/conversation';
import { getClientApi } from '../client/api';
import { firstPromptsFor } from '../lib/firstPromptDrafts';
import { modeStore } from '../stores/mode';
import { projectsStore } from '../stores/projects';
import { promptStore } from '../stores/prompt';
import { sessionsStore } from '../stores/sessions';
import { useConversations } from './useConversations';
import { useDebugContextOverlay } from './useDebugContextOverlay';
import { useMainConversation } from './useMainConversation';
import { useOptimisticPrompts } from './useOptimisticPrompts';
import {
  finishProjectWelcomeReveal,
  presentProjectWelcome,
  syncProjectWelcomeReveal,
} from './useProjectWelcomeReveal';
import { useWorkspaceViews } from './useWorkspaceViews';

const MAIN_AGENT_ID = 'main';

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

  const transcriptTurns = computed<ChatTurn[]>(() => {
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
    if (sid === undefined || conversation === null) {
      return uncovered
        .filter((message) => message.metadata?.['kimiWeb.opensConversation'] === true)
        .map((message, index) => pendingPromptTurn(message, index + 1, options));
    }
    const base = mainConversationProjector(conversation.view.turns, options);
    const startNo = base.filter((turn) => turn.role !== 'compaction').length + 1;
    const withOptimistic =
      uncovered.length === 0
        ? base
        : [...base, ...uncovered.map((msg, index) => pendingPromptTurn(msg, startNo + index, options))];
    const pendingAgentTurns = projectsStore().pendingProjectMessageTurnsFor(
      sid,
      MAIN_AGENT_ID,
      withOptimistic,
      startNo + uncovered.length,
    );
    if (pendingAgentTurns.length === 0) return withOptimistic;
    return [...withOptimistic, ...pendingAgentTurns];
  });

  const welcomeView = computed(() => {
    const sid = sessionsStore().activeSessionId;
    const base = transcriptTurns.value;
    return sid ? presentProjectWelcome(sid, base) : { turns: base, revealTurnId: null };
  });
  const turns = computed<ChatTurn[]>(() => welcomeView.value.turns);
  const revealTurnId = computed<string | null>(() => welcomeView.value.revealTurnId);

  watch(
    () => [sessionsStore().activeSessionId, transcriptTurns.value] as const,
    ([sid, base], previous) => {
      const previousSid = previous?.[0];
      if (previousSid && previousSid !== sid) finishProjectWelcomeReveal(previousSid);
      if (sid) syncProjectWelcomeReveal(sid, base);
    },
    { immediate: true },
  );

  const activeModelContext = computed<ModelContextSnapshot | undefined>(() =>
    showDebugContext.value ? activeMainConversation()?.view.modelContext : undefined,
  );

  return { turns, revealTurnId, firstPrompt, activeModelContext, getFileUrl, getSessionMediaUrl };
}

let sharedTranscript: ReturnType<typeof createMainTranscript> | undefined;

export function useMainTranscript() {
  sharedTranscript ??= createMainTranscript();
  return sharedTranscript;
}
