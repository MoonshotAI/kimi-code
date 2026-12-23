import { computed, watch } from 'vue';
import { pendingPromptTurn } from '@moonshot-ai/app-core/client';
import type { ChatTurn } from '@moonshot-ai/app-core/client/types';
import type { ModelContextSnapshot } from '@moonshot-ai/app-core/conversation';
import { getClientApi } from '../client/api';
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

const MAIN_AGENT_ID = 'main';

function createMainTranscript() {
  const { mainConversationProjector } = useConversations();
  const { activeMainConversation } = useMainConversation();
  const { pendingTranscriptOptimisticMessages } = useOptimisticPrompts();
  const { showDebugContext } = useDebugContextOverlay();

  const getFileUrl = (fileId: string): string => getClientApi().getFileUrl(fileId);
  const getSessionMediaUrl = (sessionId: string, fileId: string): string =>
    getClientApi().getSessionMediaUrl(sessionId, fileId);

  const transcriptTurns = computed<ChatTurn[]>(() => {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return [];
    const conversation = activeMainConversation();
    if (conversation === null) return [];
    const options = {
      sessionId: sid,
      getFileUrl,
      getSessionMediaUrl,
      swarmMode: modeStore().swarmModeBySession[sid] ?? false,
      debugContext: showDebugContext.value,
    };
    const base = mainConversationProjector(conversation.view.turns, options);
    const held = promptStore().heldFirstPromptBySession[sid];
    const unechoed = pendingTranscriptOptimisticMessages(sid);
    const uncovered = held === undefined ? unechoed : [held, ...unechoed];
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

  return { turns, revealTurnId, activeModelContext, getFileUrl, getSessionMediaUrl };
}

let sharedTranscript: ReturnType<typeof createMainTranscript> | undefined;

export function useMainTranscript() {
  sharedTranscript ??= createMainTranscript();
  return sharedTranscript;
}
