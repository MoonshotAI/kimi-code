import { getClientApi } from '../client/api';
import { useTaskOutputStream } from '../client/useTaskOutputStream';
import { traceKeyEvent } from '../lib/trace';
import { agentStatesStore } from '../stores/agentStates';
import { connectionStore, getEventConn, setEventConn } from '../stores/connection';
import { goalStore } from '../stores/goal';
import { projectsStore } from '../stores/projects';
import { promptStore } from '../stores/prompt';
import { tasksStore } from '../stores/tasks';
import { useConversations } from './useConversations';
import { useDebugContextOverlay } from './useDebugContextOverlay';
import { useKimiEvents } from './useKimiEvents';
import { useMainAgentState } from './useMainAgentState';
import { useMainTurnLifecycle } from './useMainTurnLifecycle';
import { useOptimisticPrompts } from './useOptimisticPrompts';
import { usePromptPipeline } from './usePromptPipeline';
import { useSideChat } from './useSideChat';

const MAIN_AGENT_ID = 'main';

function createKimiConnection() {
  const { failConversations } = useConversations();
  const { applyMainAgentState, applyMainAgentUsage } = useMainAgentState();
  const { noteAgentRunStarted, noteDequeuedPromptsRunning, pruneMissedSteers, pruneSettledOptimisticPrompts } = useOptimisticPrompts();
  const { observeMainCompaction } = useMainTurnLifecycle();
  const { showDebugContext } = useDebugContextOverlay();

  const taskOutputStream = useTaskOutputStream({
    connection: () => {
      connectEventsIfNeeded();
      return getEventConn();
    },
  });

  function connectEventsIfNeeded(): void {
    if (getEventConn() !== null) return;
    if (typeof WebSocket === 'undefined') return;

    traceKeyEvent('ws:connection', { status: 'connecting' });
    connectionStore().markConnecting();

    const api = getClientApi();
    const {
      createOnEventHandler,
      createOnErrorHandler,
      createOnConnectionChangeHandler,
      createOnConversationHandler,
    } = useKimiEvents();

    setEventConn(
      api.connectEvents({
        onEvent: createOnEventHandler(),
        onError: createOnErrorHandler(),
        onConnectionChange: createOnConnectionChangeHandler(),
        onConversation: createOnConversationHandler(),
        onConversationFailed: failConversations,
        onTaskList: (sessionId, agentId, tasks) => {
          tasksStore().replaceRunningTasks(sessionId, agentId, tasks);
        },
        onTask: (sessionId, agentId, task) => {
          tasksStore().upsertTask(sessionId, agentId, task);
        },
        onAgentState: (sessionId, agentId, state) => {
          if (state.status === 'ended') {
            agentStatesStore().forgetAgent(sessionId, agentId);
            const { handleAgentEnded } = useSideChat();
            handleAgentEnded(sessionId, agentId);
            return;
          }
          const applied = agentStatesStore().setState(sessionId, agentId, state);
          if (agentId !== MAIN_AGENT_ID) {
            projectsStore().setThreadQueue(sessionId, agentId, inputs, canceledPromptIds);
            return;
          }
          promptStore().setPendingCompaction(sessionId, applied.pendingCompaction);
          promptStore().settleContinueTurnStart(sessionId);
          applyMainAgentState(sessionId, applied);
          observeMainCompaction(sessionId);
          if (state.status === 'running') noteAgentRunStarted(sessionId);
          if (state.status === 'idle') {
            pruneSettledOptimisticPrompts(sessionId);
            const { resumeQueueIfIdle } = usePromptPipeline();
            resumeQueueIfIdle(sessionId);
          }
        },
        onAgentUsage: (sessionId, agentId, usage) => {
          agentStatesStore().setUsage(sessionId, agentId, usage);
          if (agentId === MAIN_AGENT_ID) applyMainAgentUsage(sessionId, usage);
        },
        onAgentGoal: (sessionId, agentId, goal) => {
          if (agentId === MAIN_AGENT_ID) goalStore().applyGoalFrame(sessionId, goal);
        },
        onAgentTodos: (sessionId, agentId, todos) => {
          agentStatesStore().setTodos(sessionId, agentId, todos);
        },
        onAgentQueue: (sessionId, agentId, inputs, canceledPromptIds) => {
          if (agentId !== MAIN_AGENT_ID) {
            projectsStore().setThreadQueue(sessionId, agentId, inputs, canceledPromptIds);
            return;
          }
          promptStore().setQueue(sessionId, inputs, canceledPromptIds);
          if (agentStatesStore().stateOf(sessionId, MAIN_AGENT_ID)?.status === 'running') noteDequeuedPromptsRunning(sessionId);
          pruneMissedSteers(sessionId);
        },
        onTaskOutput: taskOutputStream.receive,
        onTaskOutputFailed: taskOutputStream.fail,
      }),
    );
    if (showDebugContext.value) getEventConn()?.setDebugContext(true);
  }

  function conversationConnection(): ReturnType<typeof getEventConn> {
    connectEventsIfNeeded();
    return getEventConn();
  }

  return {
    connectEventsIfNeeded,
    conversationConnection,
    watchTaskOutput: taskOutputStream.watch,
    unwatchTaskOutput: taskOutputStream.unwatch,
    taskOutputOf: taskOutputStream.outputOf,
  };
}

let sharedConnection: ReturnType<typeof createKimiConnection> | undefined;

export function useKimiConnection() {
  sharedConnection ??= createKimiConnection();
  return sharedConnection;
}
