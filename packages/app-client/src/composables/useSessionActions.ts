import { undoableOpener } from '@moonshot-ai/app-core/conversation';
import { createSessionActions } from '../client/sessionActions';
import { sessionsStore } from '../stores/sessions';
import { useMainConversation } from './useMainConversation';
import { usePromptPipeline } from './usePromptPipeline';
import { useSessionSelection } from './useSessionSelection';

function createSharedSessionActions() {
  const { updateSession, upsertSessionSorted } = sessionsStore();
  const { mainTurnsOf, isMainCompactingOrStarting } = useMainConversation();
  const { selectSession } = useSessionSelection();
  const { promptBacklog } = usePromptPipeline();

  const mainUndoTarget = (sessionId: string, turnId?: string): { turnId: string; text: string } | null => {
    const turns = mainTurnsOf(sessionId);
    const turn = turnId === undefined
      ? turns.findLast((candidate) => undoableOpener(candidate) !== undefined)
      : turns.find((candidate) => candidate.turn_id === turnId);
    const opener = turn === undefined ? undefined : undoableOpener(turn);
    return turn === undefined || opener === undefined ? null : { turnId: turn.turn_id, text: opener.text };
  };

  return createSessionActions({
    mainUndoTarget,
    updateSession,
    selectSession,
    upsertSessionSorted,
    promptBacklog,
    isCompactionRunning: (sessionId) => isMainCompactingOrStarting(sessionId),
  });
}

let sharedActions: ReturnType<typeof createSharedSessionActions> | undefined;

export function useSessionActions() {
  sharedActions ??= createSharedSessionActions();
  return sharedActions;
}
