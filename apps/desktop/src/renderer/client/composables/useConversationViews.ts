import { computed } from 'vue';
import type { AppGoal, AppSessionMcpServer, SessionPlan } from '../../core/api';
import { countSwarmMembers, sessionPlansOf } from '../../core/client';
import type { ActivationBadges, TodoView } from '../../core/client/types';
import { agentStatesStore } from '../stores/agentStates';
import { goalStore } from '../stores/goal';
import { sessionsStore } from '../stores/sessions';
import { useConversations } from './useConversations';
import { useMainConversation } from './useMainConversation';
import { useSessionModes } from './useSessionModes';
import { useTaskViews } from './useTaskViews';

const MAIN_AGENT_ID = 'main';

function createConversationViews() {
  const { mainConversations } = useConversations();
  const { activeMainConversation, mainConversationOf } = useMainConversation();
  const { swarms } = useTaskViews();
  const { planMode } = useSessionModes();

  const goal = computed<AppGoal | null>(() => {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return null;
    return goalStore().goalBySession[sid] ?? null;
  });

  const todos = computed<TodoView[]>(() => {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return [];
    return agentStatesStore()
      .todosOf(sid, MAIN_AGENT_ID)
      .map((item) => ({ title: item.title, status: item.status }));
  });

  const mcpServers = computed<readonly AppSessionMcpServer[]>(() => {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return [];
    return agentStatesStore().mcpServersOf(sid, MAIN_AGENT_ID);
  });

  const loadingMoreMessages = computed<boolean>(() => activeMainConversation()?.loadingOlder ?? false);
  const hasMoreMessages = computed<boolean>(() => activeMainConversation()?.view.hasMore === true);
  const loadMoreMessagesError = computed<boolean>(() => activeMainConversation()?.loadOlderError ?? false);

  const sessionPlans = computed<Record<string, SessionPlan>>(() => {
    const conversation = activeMainConversation();
    return conversation === null ? {} : sessionPlansOf(conversation.view.turns);
  });

  const activationBadges = computed<ActivationBadges>(() => {
    const swarmCounts = countSwarmMembers(swarms.value);
    return {
      plan: planMode.value,
      goal: goal.value && goal.value.status !== 'complete'
        ? {
            status: goal.value.status,
            turnsUsed: goal.value.turnsUsed,
            elapsedMs: goal.value.wallClockMs,
          }
        : null,
      swarm: swarmCounts.total > 0 ? swarmCounts : null,
    };
  });

  async function loadOlderMessages(sessionId: string): Promise<void> {
    const entry = mainConversationOf(sessionId);
    if (entry !== undefined) await mainConversations.loadOlder(entry);
  }

  return {
    goal,
    todos,
    mcpServers,
    sessionPlans,
    activationBadges,
    hasMoreMessages,
    loadingMoreMessages,
    loadMoreMessagesError,
    loadOlderMessages,
  };
}

let sharedConversationViews: ReturnType<typeof createConversationViews> | undefined;

export function useConversationViews() {
  sharedConversationViews ??= createConversationViews();
  return sharedConversationViews;
}
