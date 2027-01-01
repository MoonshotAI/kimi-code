import { sessionWorktreeBlocksSend, sessionWorktreeHoldsPrompts } from '../../core/lib';
import { GOAL_OBJECTIVE_MAX_LENGTH, isDaemonApiError } from '../../core/api';
import type { Translator } from '../../core/contracts';
import { getClientApi } from '../client/api';
import { t } from '../client/deps';
import { notifySessionConflict } from '../client/sessionOccupancy';
import type { PromptEnvelope, PromptEnvelopeContent, SendOutcome } from '../client/types';
import { composerDisplayText } from '../lib/browserReferenceSubmission';
import { modeStore } from '../stores/mode';
import { permissionsStore } from '../stores/permissions';
import { promptStore } from '../stores/prompt';
import { sessionAccessStore } from '../stores/sessionAccess';
import { sessionsStore } from '../stores/sessions';
import { useConfirmDialog } from './useConfirmDialog';
import { usePromptPipeline } from './usePromptPipeline';
import { useWarningActions } from './useWarningActions';
import { useWorkspaceViews } from './useWorkspaceViews';

const GOAL_ERROR_KEYS: Record<number, string> = {
  40913: 'warnings.goal.alreadyExists',
  40914: 'warnings.goal.notFound',
  40915: 'warnings.goal.statusInvalid',
  40916: 'warnings.goal.notResumable',
  40917: 'warnings.goal.objectiveEmpty',
  40918: 'warnings.goal.objectiveTooLong',
};

const GOAL_EDIT_ERROR_KEYS: Record<number, string> = {
  ...GOAL_ERROR_KEYS,
  40915: 'warnings.goal.editComplete',
};

export function goalErrorMessage(t: Translator, err: unknown, keys: Record<number, string> = GOAL_ERROR_KEYS): string | undefined {
  if (!isDaemonApiError(err) || err.code === undefined) return undefined;
  const key = keys[err.code];
  return key ? t(key) : undefined;
}

export interface GoalPromptPipeline {
  createDraftSession: (workspaceId: string) => Promise<string | null>;
  sendPrompt: (
    prompt: PromptEnvelope,
    editText?: string,
    opts?: { recoverConflicts?: boolean; forceQueue?: boolean },
  ) => Promise<SendOutcome>;
  steerPrompt: (
    prompt: PromptEnvelope,
    editText?: string,
    targetSid?: string,
  ) => Promise<SendOutcome>;
  submitPromptInternal: (
    sessionId: string,
    prompt: PromptEnvelope,
    opts?: { delivery?: 'queue' | 'steer'; editText?: string },
  ) => Promise<SendOutcome>;
  flushQueueHead: (sessionId: string) => void;
}

export interface GoalActionsDeps {
  t: Translator;
  promptPipeline: GoalPromptPipeline;
}

export function createGoalActions({ t, promptPipeline }: GoalActionsDeps) {
  const { confirm } = useConfirmDialog();
  const { pushOperationFailure } = useWarningActions();
  const { activeWorkspaceId } = useWorkspaceViews();

  async function createGoalObjective(sessionId: string, objective: string): Promise<boolean> {
    if (sessionAccessStore().isReadOnly(sessionId)) return false;
    try {
      await getClientApi().updateSession(sessionId, {
        goalObjective: objective,
        planMode: false,
        towerMode: false,
      });
      modeStore().planModeBySession = { ...modeStore().planModeBySession, [sessionId]: false };
      if (modeStore().towerModeBySession[sessionId]) {
        modeStore().towerModeBySession = { ...modeStore().towerModeBySession, [sessionId]: false };
        modeStore().saveTowerModeToStorage();
      }
    } catch (err) {
      if (notifySessionConflict(err, sessionId)) return false;
      pushOperationFailure('createGoal', err, {
        sessionId,
        message: goalErrorMessage(t, err),
      });
      return false;
    }
    if (modeStore().goalModeBySession[sessionId]) {
      modeStore().goalModeBySession = { ...modeStore().goalModeBySession, [sessionId]: false };
      modeStore().saveGoalModeToStorage();
    }
    return true;
  }

  function controlGoal(action: 'pause' | 'resume' | 'cancel'): void {
    const sid = sessionsStore().activeSessionId;
    if (!sid || sessionAccessStore().isReadOnly(sid)) return;
    void Promise.resolve(
      getClientApi().updateSession(sid, {
        goalControl: action,
        ...(action === 'resume' ? { towerMode: false } : {}),
      }),
    )
      .then(() => {
        if (action === 'resume' && modeStore().towerModeBySession[sid]) {
          modeStore().towerModeBySession = { ...modeStore().towerModeBySession, [sid]: false };
          modeStore().saveTowerModeToStorage();
        }
      })
      .catch((err: unknown) => {
        if (notifySessionConflict(err, sid)) return;
        pushOperationFailure('controlGoal', err, {
          sessionId: sid,
          message: goalErrorMessage(t, err),
        });
      });
  }

  async function editGoalObjective(objective: string): Promise<boolean> {
    const sid = sessionsStore().activeSessionId;
    if (!sid || sessionAccessStore().isReadOnly(sid)) return false;
    const trimmed = objective.trim();
    if (!trimmed || trimmed.length > GOAL_OBJECTIVE_MAX_LENGTH) return false;
    try {
      await getClientApi().updateSession(sid, { goalControl: 'edit', goalObjective: trimmed });
    } catch (err) {
      if (notifySessionConflict(err, sid)) return false;
      pushOperationFailure('editGoal', err, {
        sessionId: sid,
        message: goalErrorMessage(t, err, GOAL_EDIT_ERROR_KEYS),
      });
      return false;
    }
    return true;
  }

  async function createGoal(
    objective: string | PromptEnvelopeContent,
    opts?: { delivery?: 'steer' | 'queue'; editText?: string },
  ): Promise<{ sessionId: string | null; promptRejected: boolean; promptStopped?: boolean }> {
    const input = typeof objective === 'string' ? { text: objective } : structuredClone(objective);
    const trimmed = input.text.trim();
    if (!trimmed) return { sessionId: null, promptRejected: false };
    const objectiveText = (input.snapshot === undefined ? '' : composerDisplayText(input.snapshot).trim()) || trimmed;
    const activeSid = sessionsStore().activeSessionId ?? undefined;
    const activeWid = activeWorkspaceId.value;
    const activeDraftGen = permissionsStore().draftGeneration;
    const permissionMode =
      activeSid !== undefined
        ? permissionsStore().forSession(activeSid)
        : permissionsStore().forDraftPrompt();
    if (permissionMode === undefined || permissionMode === 'manual') {
      const ok = await confirm({
        title: t('workspace.goalStartTitle'),
        message: t('workspace.goalStartConfirm', { objective: objectiveText }),
        variant: 'primary',
      });
      if (!ok) return { sessionId: null, promptRejected: false };
    }
    if (activeSid !== undefined && !sessionsStore().sessions.some((s) => s.id === activeSid)) {
      return { sessionId: null, promptRejected: false };
    }
    if (activeSid === undefined && (sessionsStore().activeSessionId ?? undefined) !== undefined) {
      return { sessionId: null, promptRejected: false };
    }
    if (activeSid === undefined && activeWorkspaceId.value !== activeWid) {
      return { sessionId: null, promptRejected: false };
    }
    if (activeSid === undefined && permissionsStore().draftGeneration !== activeDraftGen) {
      return { sessionId: null, promptRejected: false };
    }
    let sid = activeSid;
    let createdId: string | null = null;
    if (!sid) {
      const wsId = activeWid;
      if (!wsId) return { sessionId: null, promptRejected: false };
      try {
        sid = (await promptPipeline.createDraftSession(wsId)) ?? undefined;
        createdId = sid ?? null;
      } catch (err) {
        pushOperationFailure('createGoal', err);
        return { sessionId: null, promptRejected: false };
      }
      if (!sid) return { sessionId: null, promptRejected: false };
    }
    const created = await createGoalObjective(sid, objectiveText);
    if (!created) return { sessionId: sid, promptRejected: true };
    const prompt: PromptEnvelope = {
      text: trimmed,
      snapshot: input.snapshot,
      attachments: input.attachments ?? [],
      skills: input.skills ?? [],
    };
    if (opts?.delivery === 'steer') {
      const outcome = await promptPipeline.steerPrompt(prompt, opts?.editText, sid);
      return { sessionId: createdId ?? sid, promptRejected: outcome === 'rejected', ...(outcome === 'stopped' ? { promptStopped: true } : {}) };
    }
    if (sessionsStore().activeSessionId === sid) {
      const outcome = await promptPipeline.sendPrompt(
        prompt,
        opts?.editText,
        opts?.delivery === 'queue' ? { recoverConflicts: true, forceQueue: true } : undefined,
      );
      return { sessionId: createdId ?? sid, promptRejected: outcome === 'rejected', ...(outcome === 'stopped' ? { promptStopped: true } : {}) };
    }
    const target = sessionsStore().sessions.find((s) => s.id === sid);
    if (target !== undefined && (sessionWorktreeBlocksSend(target) || sessionWorktreeHoldsPrompts(target) || target.worktree?.heldPrompt !== undefined)) {
      if (sessionWorktreeBlocksSend(target)) return { sessionId: createdId ?? sid, promptRejected: true };
      promptStore().enqueueForSession(sid, prompt, opts?.editText);
      return { sessionId: createdId ?? sid, promptRejected: false };
    }
    const outcome = await promptPipeline.submitPromptInternal(sid, prompt, { delivery: 'queue', editText: opts?.editText });
    return { sessionId: createdId ?? sid, promptRejected: outcome === 'rejected', ...(outcome === 'stopped' ? { promptStopped: true } : {}) };
  }

  return {
    createGoalObjective,
    createGoal,
    controlGoal,
    editGoalObjective,
  };
}

let sharedGoalActions: ReturnType<typeof createGoalActions> | undefined;

export function useGoalActions() {
  sharedGoalActions ??= createGoalActions({ t, promptPipeline: usePromptPipeline() });
  return sharedGoalActions;
}
