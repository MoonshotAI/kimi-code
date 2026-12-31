import { getClientApi } from './api';
import { toRaw, type ComputedRef } from 'vue';
import {
  isDaemonApiError,
  isDaemonNetworkError,
  isSessionWriteConflictError,
  WORKTREE_UNSUPPORTED_CODE,
  type AppMessage,
  type AppQueuedInput,
  type AppSession,
  type AppWorkspace,
  type AppWorktreeHeldPrompt,
  type AppWorktreeSetup,
  type PromptDelivery,
  type SessionWorktreeAction,
  type SessionWorktreeRetryInput,
} from '../../core/api';
import {
  isSessionWorktreeSettingUp,
  markSwarmPending,
  markThinkingPending,
  markTowerPending,
  sessionWorktreeBlocksSend,
  sessionWorktreeHoldsPrompts,
} from '../../core/lib';
import type { SessionUrlMode } from '../../core/lib';
import { buildPromptContent, buildPromptMetadata, promptFromSentContent, skillArgsForSubmit } from '../lib/browserReferenceSubmission';
import {
  hasUnresolvedPluginReferences,
  resolvePromptPluginReferences,
} from '../plugins/pluginReferences';
import { hasUnresolvedSessionReferences, resolveSessionReferences } from '../lib/sessionReferences';
import { bindFirstPrompt, noteFirstSubmission, type FirstPrompt } from '../lib/firstPromptDrafts';
import { markDraftPromotion } from './draftPromotion';
import { buildOptimisticUserMessage, steeredQueueMessage } from './optimisticUserMessage';
import { newPromptId } from './promptId';
import { createSendFailureNotifier } from './sendFailure';
import {
  clearPendingSessionResume,
  markSessionOccupied,
  notifySessionConflict,
  registerPendingSessionResume,
} from './sessionOccupancy';
import { sideChatDrafts } from './sideChatDrafts';
import { submitWithNetworkRetry } from './submitRetry';
import type { ChatGateVerdict } from '../lib/chatGate';
import { consumeSessionIntent, track, type SessionCreatedSource } from '../contracts';
import { useNewSessionEnvironment } from '../composables/useNewSessionEnvironment';
import { markPluginDevPending, modeStore } from '../stores/mode';
import { modelsStore } from '../stores/models';
import { permissionsStore } from '../stores/permissions';
import { movedQueue, promptStore } from '../stores/prompt';
import { sessionListStore } from '../stores/sessionList';
import { sessionAccessStore } from '../stores/sessionAccess';
import { sessionRatingStore } from '../stores/sessionRating';
import { sessionViewsStore } from '../stores/sessionViews';
import { sessionsStore } from '../stores/sessions';
import { workspacesStore } from '../stores/workspaces';
import { useWarningActions } from '../composables/useWarningActions';
import { useWorkspaceViews } from '../composables/useWorkspaceViews';
import type { UseModelProviderState, PersistSessionProfilePatch } from './useModelProviderState';
import type { UseSideChat, SideChatTarget } from './useSideChat';
import type { ActivityState } from '../../core/client/types';
import type { ComposerDocumentSnapshot } from '../../editor/model';
import type {
  PromptAttachment,
  PromptEnvelope,
  PromptEnvelopeContent,
  PromptSkillActivation,
  SendOutcome,
} from './types';

const MAIN_AGENT_ID = 'main';
const MAX_QUEUE_FLUSH_FAILURES = 3;
const PROMPT_NOT_FOUND_CODE = 40402;
const WORKSPACE_NOT_FOUND_CODE = 40410;
const VALIDATION_FAILED_CODE = 40001;

function sameSetup(a: AppWorktreeSetup | undefined, b: AppWorktreeSetup | undefined): boolean {
  return a?.purpose === b?.purpose && a?.startedAt === b?.startedAt;
}

export interface PromptPipelineDeps {
  sideChat: UseSideChat;
  modelProvider: UseModelProviderState;
  activity: ComputedRef<ActivityState>;
  nextOptimisticMsgId: () => string;
  persistSessionProfile: (
    patch: PersistSessionProfilePatch,
    sessionId?: string,
    preserveDraftThinking?: boolean,
  ) => Promise<boolean>;
  whenSessionProfileSettled: (sid: string) => Promise<boolean>;
  mapSendAuthFailure?: (err: unknown, sid?: string) => Promise<ChatGateVerdict | null>;
  isMainTurnRunning?: (sessionId: string) => boolean;
  hasUnechoedPrompt?: (sessionId: string) => boolean;
  transcriptHasPrompt?: (sessionId: string, promptId: string) => boolean;
  isCompacting?: (sessionId: string) => boolean;
  isQueueHeld?: (sessionId: string) => boolean;
  isMainWaitForWaiting?: (sessionId: string) => boolean;
  promptIdToAbort?: (sessionId: string) => string | undefined;
  lastAgentTurnId?: (sessionId: string) => string | undefined;
  selectSession: (
    sessionId: string,
    opts?: {
      urlMode?: SessionUrlMode;
      skipTrack?: boolean;
      skipStatusRefresh?: boolean;
      source?: SessionCreatedSource;
    },
  ) => Promise<void>;
  upsertSessionSorted: (session: AppSession) => void;
  watchDraftEntry: () => () => boolean;
  clearRestoredDraftAfterResume?: (sessionId: string, snapshot: ComposerDocumentSnapshot) => void;
}

const planArmEpoch = new Map<string, number>();

export function notePlanArmChanged(sessionId: string): void {
  planArmEpoch.set(sessionId, (planArmEpoch.get(sessionId) ?? 0) + 1);
}

export function createPromptPipeline(deps: PromptPipelineDeps) {
  const {
    sideChat,
    modelProvider,
    activity,
    nextOptimisticMsgId,
    persistSessionProfile,
    mapSendAuthFailure,
    isMainTurnRunning,
    hasUnechoedPrompt,
    transcriptHasPrompt,
    isCompacting,
    isMainWaitForWaiting,
    promptIdToAbort,
    lastAgentTurnId,
    selectSession,
    upsertSessionSorted,
    watchDraftEntry,
  } = deps;
  const { pushOperationFailure } = useWarningActions();
  const { activeWorkspaceId, visibleWorkspace, mergedWorkspaces } = useWorkspaceViews();
  const pushSendFailure = createSendFailureNotifier({
    pushOperationFailure,
    mapSendAuthFailure,
  });
  const pendingSubmitBySession = new Map<string, { promise: Promise<void>; resolve: () => void }>();
  const unsentPrompts = new Map<string, { stopped: boolean }>();
  const importedHeldFailures = new Set<string>();
  const sentToWorktreeHold = new Map<string, { promptId: string; prompt: PromptEnvelope }>();
  const worktreeWaitersBySession = new Map<string, Array<(ready: boolean) => void>>();

  function sessionOf(sid: string): AppSession | undefined {
    return sessionsStore().sessions.find((session) => session.id === sid);
  }

  function worktreeHoldsPrompts(sid: string): boolean {
    return sessionWorktreeHoldsPrompts(sessionOf(sid));
  }

  function worktreeBlocksSend(sid: string): boolean {
    return sessionWorktreeBlocksSend(sessionOf(sid));
  }

  function pendingHeldPrompt(sid: string): AppWorktreeHeldPrompt | undefined {
    const held = sessionOf(sid)?.worktree?.heldPrompt;
    return held?.failure === undefined ? held : undefined;
  }

  function worktreeGated(sid: string): boolean {
    return worktreeHoldsPrompts(sid) || worktreeBlocksSend(sid) || pendingHeldPrompt(sid) !== undefined;
  }

  function queueHeld(sid: string): boolean {
    return worktreeGated(sid) || deps.isQueueHeld?.(sid) === true;
  }

  function takeOptimisticMessage(sid: string, promptId: string): AppMessage | undefined {
    const message = (promptStore().optimisticMessagesBySession[sid] ?? []).find(
      (candidate) => candidate.metadata?.['kimiWeb.promptId'] === promptId,
    );
    if (message !== undefined) promptStore().removeOptimisticMessage(sid, message.id);
    return message;
  }

  function heldPromptSnapshot(held: AppWorktreeHeldPrompt): PromptEnvelope['snapshot'] {
    return held.metadata?.['kimi_code_composer'] as PromptEnvelope['snapshot'];
  }

  function heldPromptMessage(sid: string, held: AppWorktreeHeldPrompt): AppMessage {
    const snapshot = heldPromptSnapshot(held);
    const metadata = {
      'kimiWeb.promptId': held.promptId,
      ...(snapshot === undefined ? {} : { 'kimiWeb.composerSnapshot': snapshot }),
    };
    if (held.kind === 'prompt') return buildOptimisticUserMessage(sid, nextOptimisticMsgId(), held.content, held.skills ?? [], metadata);
    const skill = held.skill ?? { name: '' };
    return buildOptimisticUserMessage(
      sid,
      nextOptimisticMsgId(),
      [{ type: 'text', text: `/${skill.name}${skill.args ? ` ${skill.args}` : ''}` }, ...held.content],
      [],
      {
        ...metadata,
        origin: { kind: 'skill_activation', trigger: 'user-slash', skillName: skill.name, skillPath: skill.path, skillArgs: skill.args },
      },
    );
  }

  function showHeldPrompt(sid: string, held: AppWorktreeHeldPrompt): void {
    const shown = promptStore().heldFirstPromptBySession[sid];
    if (shown?.metadata?.['kimiWeb.promptId'] === held.promptId) return;
    promptStore().holdFirstPrompt(sid, takeOptimisticMessage(sid, held.promptId) ?? heldPromptMessage(sid, held));
  }

  function heldPromptEnvelope(sid: string, held: AppWorktreeHeldPrompt): PromptEnvelope {
    const sent = sentToWorktreeHold.get(sid);
    if (sent?.promptId === held.promptId) return sent.prompt;
    const snapshot = heldPromptSnapshot(held);
    const restored = promptFromSentContent(held.content, sid, snapshot);
    const attachments = restored.attachments;
    if (held.kind === 'skill' && held.skill !== undefined) {
      const { name, path, args } = held.skill;
      return {
        text: `/${name}${args ? ` ${args}` : ''}`,
        snapshot,
        attachments,
        skills: [{ name, ...(path === undefined ? {} : { path }), ...(args === undefined ? {} : { args }) }],
      };
    }
    return { text: restored.text, snapshot, attachments, skills: held.skills ?? [] };
  }

  function importFailedHeldPrompt(sid: string, held: AppWorktreeHeldPrompt): void {
    const key = `${sid}\n${held.promptId}`;
    if (importedHeldFailures.has(key)) return;
    importedHeldFailures.add(key);
    takeOptimisticMessage(sid, held.promptId);
    const failure = new Error(held.failure?.msg ?? '');
    if (!(promptStore().queuedBySession[sid] ?? []).some((entry) => entry.id === held.promptId)) {
      promptStore().restoreQueueEntry(sid, { ...heldPromptEnvelope(sid, held), enqueuedAt: Date.now(), id: held.promptId });
      promptStore().noteQueueFlushFailure(sid, held.promptId, MAX_QUEUE_FLUSH_FAILURES);
    }
    pushSendFailure('sendPrompt', failure, sid);
  }

  function settleWorktreeWaiters(sid: string, ready: boolean): void {
    const waiters = worktreeWaitersBySession.get(sid);
    worktreeWaitersBySession.delete(sid);
    for (const resolve of waiters ?? []) resolve(ready);
  }

  function whenWorktreeSettles(sid: string): Promise<boolean> {
    return new Promise((resolve) => {
      worktreeWaitersBySession.set(sid, [...(worktreeWaitersBySession.get(sid) ?? []), resolve]);
    });
  }

  function syncWorktreeHold(sid: string): void {
    const session = sessionOf(sid);
    if (session === undefined) {
      sentToWorktreeHold.delete(sid);
      promptStore().releaseHeldFirstPrompt(sid);
      settleWorktreeWaiters(sid, false);
      return;
    }
    const held = session.worktree?.heldPrompt;
    if (held !== undefined && held.failure === undefined) {
      if (!transcriptHasPrompt?.(sid, held.promptId)) {
        showHeldPrompt(sid, held);
        return;
      }
      const { heldPrompt: _sent, ...worktree } = session.worktree!;
      sessionsStore().updateSession(sid, current => ({ ...current, worktree }));
    }
    const shown = promptStore().releaseHeldFirstPrompt(sid);
    if (held?.failure !== undefined) importFailedHeldPrompt(sid, held);
    else if (held === undefined && shown !== undefined && !worktreeHoldsPrompts(sid)) promptStore().addOptimisticMessage(sid, shown);
    sentToWorktreeHold.delete(sid);
    if (worktreeHoldsPrompts(sid) || worktreeBlocksSend(sid)) return;
    if (held?.failure === undefined) resumeQueueIfIdle(sid);
    settleWorktreeWaiters(sid, true);
  }

  async function activateSkill(
    ...[skillName, args, attachments, sessionId, opts]: Parameters<UseModelProviderState['activateSkill']>
  ): Promise<boolean> {
    const sid = sessionId ?? sessionsStore().activeSessionId;
    if (sid !== undefined && worktreeBlocksSend(sid)) return false;
    if (sid !== undefined && worktreeGated(sid) && !(await whenWorktreeSettles(sid))) return false;
    if (sid !== undefined && deps.isQueueHeld?.(sid) === true) {
      promptStore().enqueueForSession(sid, {
        text: `/${skillName}${args ? ` ${args}` : ''}`,
        snapshot: opts?.snapshot,
        attachments: attachments ?? [],
        skills: [{
          name: skillName,
          ...(opts?.skillPath === undefined ? {} : { path: opts.skillPath }),
          ...(args === undefined ? {} : { args }),
        }],
      });
      sessionViewsStore().clearUnread(sid);
      return true;
    }
    const activated = await modelProvider.activateSkill(skillName, args, attachments, sid, opts);
    if (activated && sid !== undefined) sessionViewsStore().clearUnread(sid);
    return activated;
  }

  async function runSessionWorktreeAction(
    sid: string,
    action: SessionWorktreeAction,
    input?: SessionWorktreeRetryInput,
  ): Promise<boolean> {
    try {
      const before = sessionOf(sid)?.worktree?.setup;
      const session = await getClientApi().sessionWorktreeAction(sid, action, input);
      const live = sessionOf(sid)?.worktree?.setup;
      const reply = session.worktree?.setup;
      const unchanged = sameSetup(before, live) && before?.status === live?.status;
      const finishesLiveSetup = live?.status === 'running' && sameSetup(live, reply) && reply?.status !== 'running';
      if (unchanged || finishesLiveSetup) {
        sessionsStore().updateSession(sid, current => ({ ...current, cwd: session.cwd, worktree: session.worktree }));
        syncWorktreeHold(sid);
      }
      return true;
    } catch (err) {
      pushOperationFailure('sessionWorktree', err, { sessionId: sid });
      return false;
    }
  }

  function createPromptEnvelope(input: PromptEnvelopeContent): PromptEnvelope {
    return {
      text: input.text,
      snapshot: input.snapshot === undefined ? undefined : structuredClone(input.snapshot),
      attachments: [...(input.attachments ?? [])],
      skills: [...(input.skills ?? [])],
    };
  }

  function queuedPromptEnvelope(entry: {
    text: string;
    snapshot?: PromptEnvelope['snapshot'];
    attachments?: PromptAttachment[];
    skills?: PromptSkillActivation[];
  }): PromptEnvelope {
    return {
      text: entry.text,
      snapshot: entry.snapshot === undefined ? undefined : toRaw(entry.snapshot),
      attachments: entry.attachments ?? [],
      skills: entry.skills ?? [],
    };
  }

  async function createSessionInWorkspace(
    ws: AppWorkspace,
    model: string | undefined,
    opts?: { local?: boolean; first?: FirstPrompt },
  ): Promise<{ session: AppSession; workspaceId: string | undefined }> {
    const api = getClientApi();
    const worktree = opts?.local === true ? undefined : useNewSessionEnvironment().worktreeRequest(ws.id);
    const request = {
      cwd: ws.root,
      model,
      ...(opts?.first ? { waitForPromptOnRecovery: true } : {}),
      ...(worktree !== undefined ? { worktree } : {}),
    };
    const workspaceId = ws.id === ws.root ? undefined : ws.id;
    const rootIsListed = workspacesStore().workspaces.some((w) => w.id === ws.id);
    const cwd = workspaceId === undefined || rootIsListed ? ws.root : undefined;
    let session: AppSession;
    try {
      try {
        session = await api.createSession({ ...request, cwd, workspaceId });
      } catch (err) {
        if (!isDaemonApiError(err) || err.code !== WORKSPACE_NOT_FOUND_CODE) throw err;
        session = await api.createSession({ ...request, workspaceId: undefined });
      }
    } catch (err) {
      if (
        worktree !== undefined &&
        isDaemonApiError(err) &&
        (err.code === VALIDATION_FAILED_CODE || err.code === WORKTREE_UNSUPPORTED_CODE)
      ) {
        void useNewSessionEnvironment().refreshBranches(ws.id);
      }
      throw err;
    }
    return { session, workspaceId: session.workspaceId };
  }

  async function createDraftSession(workspaceId: string, opts?: { local?: boolean; first?: FirstPrompt }): Promise<string | null> {
    const ws = mergedWorkspaces.value.find((w) => w.id === workspaceId);
    if (!ws) return null;
    const stillOnStartingDraft = watchDraftEntry();
    const sessionSource = consumeSessionIntent('sidebar');
    const draftModes = { ...modeStore().draftModes };
    const draftThinking = modeStore().thinking;
    const draftThinkingExplicit = modeStore().draftThinkingExplicit;
    const draftPermission = permissionsStore().forDraftPrompt();
    const draftPick = modelsStore().resolveSendModel(null, { includeDraft: true }) ?? undefined;
    const { session: createdSession, workspaceId: workspaceIdForCreate } =
      await createSessionInWorkspace(ws, draftPick, opts);
    const known = sessionOf(createdSession.id);
    const session =
      known?.worktree !== undefined &&
      !sessionWorktreeHoldsPrompts(known) &&
      sessionWorktreeHoldsPrompts(createdSession)
        ? { ...createdSession, cwd: known.cwd, worktree: known.worktree }
        : createdSession;
    const promote = !opts?.first || (
      !sessionsStore().activeSessionId && activeWorkspaceId.value === workspaceId &&
      opts.first.entry === promptStore().draftEntryNonce
    );
    if (promote) modelsStore().setDraftModel(null);
    const sid = session.id;
    sessionListStore().notePoolInsert(sid);
    upsertSessionSorted(session.model === '' && draftPick !== undefined ? { ...session, model: draftPick } : session);
    const draftThinkingWrite = draftThinkingExplicit ? draftThinking : undefined;
    if (draftThinkingWrite !== undefined) {
      modeStore().thinkingBySession = { ...modeStore().thinkingBySession, [sid]: draftThinkingWrite };
      markThinkingPending(modeStore(), sid);
    }
    if (opts?.first) bindFirstPrompt(opts.first, sid);
    if (promote) {
      markDraftPromotion({ workspaceId, sessionId: sid });
      modeStore().draftThinkingExplicit = false;
      workspacesStore().selectWorkspace(session.workspaceId ?? workspaceIdForCreate ?? workspaceId);
    }
    const isWorktree = session.worktree !== undefined && session.worktree.setup.status !== 'local';
    track('session_created', {
      kind: 'new',
      source: sessionSource,
      is_worktree: isWorktree,
      ...(isWorktree ? { worktree_origin: 'product' } : {}),
    });
    if (promote) {
      await selectSession(session.id, {
        urlMode: stillOnStartingDraft() ? 'replace' : 'push',
        skipTrack: true,
        skipStatusRefresh: true,
      });
    }
    permissionsStore().materializeDraft(sid, draftPermission);
    const { swarmMode, towerMode, towerBase } = draftModes;
    const pluginDevMode = draftModes.pluginDevMode === true;
    if (draftModes.planMode) {
      modeStore().planArmedBySession = { ...modeStore().planArmedBySession, [sid]: true };
      modeStore().savePlanModeToStorage();
    }
    if (swarmMode) {
      modeStore().swarmModeBySession = { ...modeStore().swarmModeBySession, [sid]: true };
      modeStore().saveSwarmModeToStorage();
      markSwarmPending({ pendingSwarmBySession: modeStore().pendingSwarmBySession }, sid);
    }
    if (towerMode) {
      modeStore().towerModeBySession = { ...modeStore().towerModeBySession, [sid]: true };
      modeStore().saveTowerModeToStorage();
      markTowerPending({ pendingTowerBySession: modeStore().pendingTowerBySession }, sid);
    }
    if (pluginDevMode) {
      modeStore().pluginDevModeBySession = { ...modeStore().pluginDevModeBySession, [sid]: true };
      modeStore().savePluginDevModeToStorage();
      markPluginDevPending({ pendingPluginDevBySession: modeStore().pendingPluginDevBySession }, sid);
    }
    const draftSettings: PersistSessionProfilePatch = {
      thinking: draftThinkingWrite,
      permissionMode: draftPermission,
      swarmMode: swarmMode || undefined,
      towerMode: towerMode || undefined,
      towerBase: towerMode ? towerBase : undefined,
      pluginDevMode: pluginDevMode || undefined,
    };
    if (Object.values(draftSettings).some((value) => value !== undefined)) {
      if (draftThinkingWrite === undefined) void persistSessionProfile(draftSettings, sid);
      else void persistSessionProfile(draftSettings, sid, true);
    }
    if (draftThinkingWrite !== undefined && draftPick !== undefined && session.model !== draftPick) {
      void modelProvider.normalizeDraftSessionModel(sid, draftPick);
    }
    if (draftModes.goalMode) {
      modeStore().goalModeBySession = { ...modeStore().goalModeBySession, [sid]: true };
      modeStore().saveGoalModeToStorage();
    }
    if (!promote) return sid;
    modeStore().draftModes.planMode = false;
    modeStore().draftModes.swarmMode = false;
    modeStore().draftModes.towerMode = false;
    modeStore().draftModes.towerBase = undefined;
    delete modeStore().draftModes.pluginDevMode;
    modeStore().draftModes.goalMode = false;
    return sid;
  }

  async function startSessionAndSendPrompt(
    workspaceId: string,
    prompt: PromptEnvelope,
    first?: FirstPrompt,
  ): Promise<{ sessionId: string | null; promptRejected: boolean; promptStopped?: boolean; concurrent?: boolean; unconfirmed?: boolean }> {
    if (!promptStore().tryBeginStartingFirstPrompt(workspaceId, first ? 'composer' : 'direct')) {
      return { sessionId: null, promptRejected: false, concurrent: true };
    }
    let createdId: string | null = null;
    try {
      if (first) first.message = firstPromptMessage(prompt);
      const sid = await createDraftSession(workspaceId, { first });
      if (!sid) return { sessionId: null, promptRejected: false };
      createdId = sid;
      let unconfirmed = false;
      const outcome = await submitPromptInternal(sid, prompt, {
        throughWorktreeHold: true,
        ...(first ? { first, onUnconfirmed: () => { unconfirmed = true; } } : {}),
      });
      return {
        sessionId: sid,
        promptRejected: outcome === 'rejected',
        ...(outcome === 'stopped' ? { promptStopped: true } : {}),
        ...(unconfirmed && outcome === 'rejected' ? { unconfirmed: true } : {}),
      };
    } catch (err) {
      pushOperationFailure('startSessionAndSendPrompt', err);
      return { sessionId: createdId, promptRejected: createdId !== null };
    } finally {
      promptStore().endStartingFirstPrompt(workspaceId);
    }
  }

  async function startSessionAndActivateSkill(
    workspaceId: string,
    skillName: string,
    args?: string,
    attachments?: PromptAttachment[],
    snapshot?: PromptEnvelope['snapshot'],
    skillPath?: string,
  ): Promise<{ sessionId: string | null; activated: boolean }> {
    if (!promptStore().tryBeginStartingFirstPrompt(workspaceId)) return { sessionId: null, activated: false };
    const savedSnapshot = snapshot === undefined ? undefined : structuredClone(snapshot);
    let createdId: string | null = null;
    try {
      const sid = await createDraftSession(workspaceId);
      if (!sid) return { sessionId: null, activated: false };
      createdId = sid;
      const activated = await modelProvider.activateSkill(skillName, args, attachments, sid, { snapshot: savedSnapshot, skillPath });
      return { sessionId: sid, activated };
    } catch (err) {
      pushOperationFailure('startSessionAndActivateSkill', err);
      return { sessionId: createdId, activated: false };
    } finally {
      promptStore().endStartingFirstPrompt(workspaceId);
    }
  }

  async function startSessionAndOpenSideChat(
    workspaceId: string,
    prompt?: string | PromptEnvelopeContent,
  ): Promise<{ sessionId: string; target: SideChatTarget | null; sent: boolean } | null> {
    if (prompt !== undefined && typeof prompt !== 'string') prompt = structuredClone(prompt);
    if (!promptStore().tryBeginStartingFirstPrompt(workspaceId)) return null;
    let createdId: string | null = null;
    try {
      const sid = await createDraftSession(workspaceId, { local: true });
      if (!sid) return null;
      createdId = sid;
      const result = await sideChat.openSideChatOn(sid, prompt);
      if (result.target && !result.sent && typeof prompt === 'string' && prompt) {
        sideChatDrafts.set(result.target.agentId, prompt);
      }
      return { sessionId: sid, target: result.target, sent: result.sent };
    } catch (err) {
      pushOperationFailure('startSessionAndOpenSideChat', err);
      return createdId ? { sessionId: createdId, target: null, sent: false } : null;
    } finally {
      promptStore().endStartingFirstPrompt(workspaceId);
    }
  }

  function promptSkills(prompt: PromptEnvelope): PromptEnvelope['skills'] {
    return prompt.skills.map((skill) => {
      const { args: typed, ...picked } = skill;
      const args = typed === undefined ? undefined : skillArgsForSubmit(typed, prompt.snapshot);
      return args === undefined ? picked : { ...picked, args };
    });
  }

  function firstPromptMessage(prompt: PromptEnvelope): AppMessage {
    return buildOptimisticUserMessage('', nextOptimisticMsgId(), buildPromptContent(prompt), promptSkills(prompt), {
      'kimiWeb.promptId': newPromptId(),
      'kimiWeb.opensConversation': true,
      ...(prompt.snapshot === undefined ? {} : { 'kimiWeb.composerSnapshot': prompt.snapshot }),
    });
  }

  function rollBackSubmit(sid: string, tempId: string): 'rejected' {
    promptStore().removeOptimisticMessage(sid, tempId);
    return 'rejected';
  }

  function mainBusy(sid: string): boolean {
    return (
      promptStore().inFlightBySession[sid] === true ||
      promptStore().isContinueTurnStarting(sid) ||
      isMainTurnRunning?.(sid) === true ||
      isCompacting?.(sid) === true ||
      hasUnechoedPrompt?.(sid) === true
    );
  }

  async function settleSessionSettings(sid: string): Promise<boolean> {
    const current = sessionsStore().sessions.find((s) => s.id === sid)?.model;
    const sendable = modelsStore().resolveSendModel(current);
    if (sendable !== null && sendable !== current) {
      void modelProvider.setSessionModel(sid, sendable);
    }
    return deps.whenSessionProfileSettled(sid);
  }

  async function commitArmedPlanMode(sid: string): Promise<boolean> {
    if (!(modeStore().planArmedBySession[sid] ?? false)) return true;
    if (modeStore().planModeBySession[sid] ?? false) {
      modeStore().planArmedBySession = { ...modeStore().planArmedBySession, [sid]: false };
      modeStore().savePlanModeToStorage();
      return true;
    }
    const epoch = planArmEpoch.get(sid) ?? 0;
    if (!(await persistSessionProfile({ planMode: true, towerMode: false }, sid))) return false;
    if ((planArmEpoch.get(sid) ?? 0) === epoch) {
      modeStore().planArmedBySession = { ...modeStore().planArmedBySession, [sid]: false };
      modeStore().savePlanModeToStorage();
    }
    modeStore().planModeBySession = { ...modeStore().planModeBySession, [sid]: true };
    modeStore().towerModeBySession = { ...modeStore().towerModeBySession, [sid]: false };
    modeStore().saveTowerModeToStorage();
    return true;
  }

  const submitsInFlightBySession = new Map<string, number>();
  const reordersInFlightBySession = new Map<string, number>();
  const reorderChainBySession = new Map<string, Promise<void>>();

  function beginSubmitFlight(sid: string): {
    sessionGenAtEntry: number;
    endFlight: () => void;
  } {
    let resolveSubmitReady!: () => void;
    const submitReady = {
      promise: new Promise<void>((resolve) => {
        resolveSubmitReady = resolve;
      }),
      resolve: () => resolveSubmitReady(),
    };
    pendingSubmitBySession.set(sid, submitReady);
    const sessionGenAtEntry = permissionsStore().sessionTeardownGenFor(sid);
    permissionsStore().noteSubmitPrepStart(sid);
    submitsInFlightBySession.set(sid, (submitsInFlightBySession.get(sid) ?? 0) + 1);
    promptStore().setInFlight(sid, true);
    return {
      sessionGenAtEntry,
      endFlight: () => {
        submitReady.resolve();
        if (pendingSubmitBySession.get(sid) === submitReady) pendingSubmitBySession.delete(sid);
        const remaining = (submitsInFlightBySession.get(sid) ?? 1) - 1;
        if (remaining > 0) submitsInFlightBySession.set(sid, remaining);
        else {
          submitsInFlightBySession.delete(sid);
          promptStore().setInFlight(sid, false);
        }
        permissionsStore().noteSubmitPrepEnd(sid);
      },
    };
  }

  function queuedOnServer(sid: string, promptId: string): boolean {
    return (promptStore().queueBySession[sid] ?? []).some((entry) => entry.promptId === promptId);
  }

  function queuedSteerOf(sid: string, promptId: string): AppQueuedInput['steer'] {
    return (promptStore().queueBySession[sid] ?? []).find((entry) => entry.promptId === promptId)?.steer;
  }

  async function submitPromptInternal(
    sid: string,
    prompt: PromptEnvelope,
    opts?: {
      recoverConflicts?: boolean;
      throughWorktreeHold?: boolean;
      first?: FirstPrompt;
      onUnconfirmed?: () => void;
      delivery?: PromptDelivery;
      editText?: string;
      followTowerMode?: boolean;
      reusePromptId?: string;
      reuseTempId?: string;
      fromQueueFlush?: boolean;
      isResumeReplay?: boolean;
    },
  ): Promise<SendOutcome> {
    if (opts?.throughWorktreeHold === true ? worktreeBlocksSend(sid) : queueHeld(sid)) return 'rejected';
    if (sessionAccessStore().isReadOnly(sid)) return 'rejected';
    const busyBeforeSubmit = activity.value !== 'idle';
    const { sessionGenAtEntry, endFlight } = beginSubmitFlight(sid);
    const { text } = prompt;
    let delivery = opts?.isResumeReplay === true ? deliveryForSend(sid) : (opts?.delivery ?? 'queue');
    const waiting = opts?.first?.message;
    const tempId = opts?.reuseTempId ?? waiting?.id ?? nextOptimisticMsgId();
    const promptId = opts?.reusePromptId ?? (waiting?.metadata?.['kimiWeb.promptId'] as string | undefined) ?? newPromptId();
    const unsent = { stopped: false };
    unsentPrompts.set(promptId, unsent);
    let outcome: SendOutcome | null = null;
    const rollBack = (): void => {
      rollBackSubmit(sid, tempId);
      if (opts?.first) opts.first.message = waiting;
    };
    const withdraw = (): 'ok' | 'rejected' => {
      rollBack();
      outcome = unsent.stopped ? 'ok' : 'rejected';
      return outcome;
    };
    const registerResume = (): void => {
      if (
        unsent.stopped ||
        opts?.fromQueueFlush === true ||
        opts?.throughWorktreeHold === true ||
        opts?.first !== undefined ||
        permissionsStore().sessionTeardownGenFor(sid) !== sessionGenAtEntry
      ) {
        return;
      }
      registerPendingSessionResume(sid, () => {
        if (prompt.snapshot !== undefined) deps.clearRestoredDraftAfterResume?.(sid, prompt.snapshot);
        void submitPromptInternal(sid, prompt, {
          ...(opts?.delivery === undefined ? {} : { delivery: opts.delivery }),
          ...(opts?.editText === undefined ? {} : { editText: opts.editText }),
          reusePromptId: promptId,
          reuseTempId: tempId,
          isResumeReplay: true,
        });
      });
    };
    const rejectPreflight = (): 'ok' | 'rejected' => {
      const rejected = withdraw();
      if (rejected === 'rejected' && sessionAccessStore().isReadOnly(sid)) registerResume();
      return rejected;
    };
    const accept = (value: 'ok' | 'queued'): 'ok' | 'queued' => {
      sessionViewsStore().clearUnread(sid);
      return value;
    };
    const noteAnswered = (): boolean => {
      const missing = promptStore().optimisticMessagesBySession[sid]?.find((message) => message.id === tempId)?.metadata?.['kimiWeb.missingFromQueue'] === true;
      promptStore().patchOptimisticMessage(sid, tempId, { 'kimiWeb.unanswered': undefined, 'kimiWeb.missingFromQueue': undefined });
      return missing;
    };
    const markDelivery = (steered: boolean) =>
      steered
        ? { 'kimiWeb.steered': true, 'kimiWeb.steerPhase': 'sending' }
        : { 'kimiWeb.steered': undefined, 'kimiWeb.steerPhase': undefined };
    try {
      const api = getClientApi();
      if (hasUnresolvedSessionReferences(text)) await resolveSessionReferences(text);
      const pluginReferences = hasUnresolvedPluginReferences(text)
        ? await resolvePromptPluginReferences(text)
        : undefined;
      const content = buildPromptContent(prompt, pluginReferences);
      const skills = promptSkills(prompt);
      if (content.length === 0) return 'rejected';
      const promptMetadata = buildPromptMetadata(prompt);
      const metadata = opts?.editText === undefined ? promptMetadata : { ...promptMetadata, edit_text: opts.editText };

      const expectQueued =
        opts?.throughWorktreeHold !== true &&
        delivery !== 'steer' &&
        (busyBeforeSubmit ||
          (submitsInFlightBySession.get(sid) ?? 0) > 1 ||
          promptStore().isContinueTurnStarting(sid) ||
          isMainTurnRunning?.(sid) === true ||
          isCompacting?.(sid) === true ||
          promptStore().pendingCompactionBySession[sid] !== undefined ||
          hasUnechoedPrompt?.(sid) === true ||
          (promptStore().queueBySession[sid]?.length ?? 0) > 0);
      const message = buildOptimisticUserMessage(sid, tempId, content, skills, {
        'kimiWeb.promptId': promptId,
        'kimiWeb.queued': expectQueued ? true : undefined,
        'kimiWeb.unanswered': true,
        'kimiWeb.opensConversation': waiting?.metadata?.['kimiWeb.opensConversation'],
        ...markDelivery(delivery === 'steer'),
        ...(prompt.snapshot === undefined ? {} : { 'kimiWeb.composerSnapshot': prompt.snapshot }),
        ...(metadata === undefined ? {} : { 'kimiWeb.clientMetadata': metadata }),
      });
      promptStore().addOptimisticMessage(sid, waiting === undefined ? message : { ...message, createdAt: waiting.createdAt });
      if (opts?.first) opts.first.message = undefined;

      if (!(await commitArmedPlanMode(sid))) return rejectPreflight();

      if ((modeStore().goalModeBySession[sid] ?? false) && text) {
        if (!(await persistSessionProfile({ goalObjective: text.trim(), planMode: false, towerMode: false }, sid))) return rejectPreflight();
        modeStore().planModeBySession = { ...modeStore().planModeBySession, [sid]: false };
        if (modeStore().towerModeBySession[sid]) {
          modeStore().towerModeBySession = { ...modeStore().towerModeBySession, [sid]: false };
          modeStore().saveTowerModeToStorage();
        }
        modeStore().goalModeBySession = { ...modeStore().goalModeBySession, [sid]: false };
        modeStore().saveGoalModeToStorage();
      }

      if (!(await settleSessionSettings(sid))) return rejectPreflight();
      if (opts?.followTowerMode === true) {
        delivery = deliveryForSend(sid);
        promptStore().patchOptimisticMessage(sid, tempId, {
          ...markDelivery(delivery === 'steer'),
          ...(delivery === 'steer' ? { 'kimiWeb.queued': undefined } : {}),
        });
      }

      const request = {
        promptId,
        content,
        metadata,
        skills: skills.length > 0 ? skills : undefined,
        delivery,
      };
      const attempt = async () => {
        if (permissionsStore().sessionTeardownGenFor(sid) !== sessionGenAtEntry) return null;
        if (unsent.stopped) return null;
        unsentPrompts.delete(promptId);
        if (opts?.first) noteFirstSubmission(opts.first, promptId);
        try {
          return await submitWithNetworkRetry(() => api.submitPrompt(sid, request));
        } catch (error) {
          if (isDaemonNetworkError(error)) opts?.onUnconfirmed?.();
          throw error;
        }
      };
      const result = await attempt();
      if (result === null) return withdraw();
      if (result.aborted === true) {
        rollBack();
        outcome = 'stopped';
        return outcome;
      }
      const missing = noteAnswered();
      if (opts?.throughWorktreeHold === true) {
        sentToWorktreeHold.set(sid, { promptId, prompt });
        outcome = accept('ok');
        return outcome;
      }

      if (result.acceptedAs === 'queue' && missing) {
        promptStore().removeOptimisticMessage(sid, tempId);
        outcome = accept('queued');
        return outcome;
      }
      const steerPlaced = promptStore().optimisticMessagesBySession[sid]?.find((message) => message.id === tempId)?.metadata?.['kimiWeb.steerPlaced'] === true;
      if (result.acceptedAs === 'queue' && steerPlaced) {
        outcome = accept('queued');
        return outcome;
      }
      if (result.acceptedAs === 'queue') {
        const shown = (promptStore().optimisticMessagesBySession[sid] ?? []).some(
          (message) => message.id === tempId && message.metadata?.['kimiWeb.queued'] !== true,
        );
        promptStore().patchOptimisticMessage(sid, tempId, {
          'kimiWeb.queued': true,
          ...(shown ? { 'kimiWeb.shownBeforeQueued': true } : {}),
          ...markDelivery(false),
        });
        outcome = accept('queued');
        return outcome;
      }
      if (result.acceptedAs === 'steer') {
        promptStore().patchOptimisticMessage(sid, tempId, { 'kimiWeb.queued': undefined, 'kimiWeb.steered': true, 'kimiWeb.steerPhase': 'accepted' });
      } else {
        promptStore().patchOptimisticMessage(sid, tempId, { 'kimiWeb.queued': undefined, ...markDelivery(false) });
      }
      outcome = accept('ok');
      return outcome;
    } catch (err) {
      const reconcile = !opts?.throughWorktreeHold || opts.first !== undefined;
      if (reconcile && transcriptHasPrompt?.(sid, promptId) === true) {
        promptStore().removeOptimisticMessage(sid, tempId);
        outcome = accept('ok');
        return outcome;
      }
      if (reconcile && queuedOnServer(sid, promptId)) {
        noteAnswered();
        if (queuedSteerOf(sid, promptId) === undefined) {
          promptStore().patchOptimisticMessage(sid, tempId, { 'kimiWeb.queued': true, ...markDelivery(false) });
        }
        outcome = accept('queued');
        return outcome;
      }
      const withdrawn = withdraw();
      if (withdrawn === 'ok') return withdrawn;
      if (isSessionWriteConflictError(err)) {
        markSessionOccupied(sid, err);
        registerResume();
        return withdrawn;
      }
      pushSendFailure(delivery === 'steer' ? 'steer' : 'sendPrompt', err, sid);
      return withdrawn;
    } finally {
      unsentPrompts.delete(promptId);
      endFlight();
      if (outcome === 'ok' || outcome === 'stopped') resumeQueueIfIdle(sid);
    }
  }

  function promptBacklog(sid: string): 'busy' | 'lined-up' | 'clear' {
    if (
      activity.value !== 'idle' ||
      promptStore().inFlightBySession[sid] === true ||
      promptStore().isContinueTurnStarting(sid) ||
      isCompacting?.(sid) === true ||
      promptStore().pendingCompactionBySession[sid] !== undefined ||
      queueHeld(sid) ||
      (promptStore().queueBySession[sid]?.length ?? 0) > 0
    ) {
      return 'busy';
    }
    if ((promptStore().queuedBySession[sid]?.length ?? 0) > 0) return 'lined-up';
    return 'clear';
  }

  function steersIntoRunningTurn(sid: string): boolean {
    return modeStore().towerModeBySession?.[sid] ?? false;
  }

  function deliveryForSend(sid: string): PromptDelivery {
    if (!steersIntoRunningTurn(sid)) return 'queue';
    return isMainWaitForWaiting?.(sid) === true ? 'queue' : 'steer';
  }

  function wouldEnqueuePrompt(sid?: string): boolean {
    const target = sid ?? sessionsStore().activeSessionId;
    if (target === undefined) return false;
    if (queueHeld(target)) return true;
    return promptBacklog(target) !== 'clear' && deliveryForSend(target) === 'queue';
  }

  function wouldSteerPrompt(sid?: string): boolean {
    const target = sid ?? sessionsStore().activeSessionId;
    if (target === undefined || queueHeld(target)) return false;
    return promptBacklog(target) !== 'clear' && deliveryForSend(target) === 'steer';
  }

  async function sendPrompt(
    prompt: PromptEnvelope,
    editText?: string,
    opts?: { recoverConflicts?: boolean; forceQueue?: boolean },
  ): Promise<SendOutcome> {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return 'rejected';
    clearPendingSessionResume(sid);
    if (sessionAccessStore().isReadOnly(sid)) return 'rejected';

    if (worktreeBlocksSend(sid)) return 'rejected';
    if (queueHeld(sid)) {
      enqueue(prompt, editText);
      return 'queued';
    }

    const delivery = opts?.forceQueue === true ? 'queue' : deliveryForSend(sid);
    return submitPromptInternal(sid, prompt, {
      ...opts,
      delivery,
      editText,
      followTowerMode: opts?.forceQueue !== true,
    });
  }

  function resumeQueueIfIdle(sid: string): void {
    if (sessionAccessStore().isReadOnly(sid)) return;
    if (mainBusy(sid)) return;
    flushQueueHead(sid);
  }

  async function sendTowerPrompt(text: string, editText?: string): Promise<void> {
    const sid = sessionsStore().activeSessionId;
    if (!sid) {
      const wsId = activeWorkspaceId.value;
      if (!wsId) return;
      await startSessionAndSendPrompt(wsId, createPromptEnvelope({ text }));
      return;
    }
    const busy = activity.value !== 'idle' || promptStore().inFlightBySession[sid] === true;
    if (busy && (modeStore().towerModeBySession?.[sid] ?? false)) {
      await steerPrompt(createPromptEnvelope({ text }));
      return;
    }
    await sendPrompt(createPromptEnvelope({ text }), editText);
  }

  async function steerPrompt(
    prompt: PromptEnvelope,
    editText?: string,
    targetSid?: string,
  ): Promise<SendOutcome> {
    const sid = targetSid ?? sessionsStore().activeSessionId;
    if (!sid) return 'rejected';
    clearPendingSessionResume(sid);
    if (sessionAccessStore().isReadOnly(sid)) return 'rejected';
    if (worktreeBlocksSend(sid)) return 'rejected';
    if (queueHeld(sid)) {
      promptStore().enqueueForSession(sid, prompt, editText);
      sessionViewsStore().clearUnread(sid);
      return 'queued';
    }
    return submitPromptInternal(sid, prompt, { delivery: isCompacting?.(sid) === true ? 'queue' : 'steer', editText });
  }

  async function steerQueued(promptId: string): Promise<'ok' | 'rejected'> {
    const sid = sessionsStore().activeSessionId;
    if (sid === undefined || isCompacting?.(sid) === true || sessionAccessStore().isReadOnly(sid)) return 'rejected';
    const localEntries = promptStore().queuedBySession[sid] ?? [];
    const localIndex = localEntries.findIndex((entry) => entry.id === promptId);
    if (localIndex >= 0) {
      const entry = localEntries[localIndex]!;
      promptStore().removeQueuedAt(sid, localIndex);
      const outcome = queueHeld(sid)
        ? await steerPrompt(queuedPromptEnvelope(entry), entry.editText, sid)
        : await submitPromptInternal(sid, queuedPromptEnvelope(entry), { delivery: 'steer', editText: entry.editText });
      if (outcome === 'rejected' && sessionsStore().sessions.some((s) => s.id === sid)) {
        promptStore().restoreQueueEntry(sid, entry, localIndex);
      }
      return outcome === 'rejected' ? 'rejected' : 'ok';
    }

    const input = (promptStore().queueBySession[sid] ?? []).find((entry) => entry.promptId === promptId);
    if (input === undefined) return 'rejected';
    const tempId = nextOptimisticMsgId();
    promptStore().addOptimisticMessage(sid, steeredQueueMessage(sid, tempId, input));
    try {
      const result = await getClientApi().steerPrompts(sid, [input.promptId]);
      if (result.steered && result.promptIds.includes(input.promptId)) {
        const steer = queuedSteerOf(sid, input.promptId);
        if (steer === 'refused') promptStore().removeOptimisticMessage(sid, tempId);
        if (steer !== undefined) return 'ok';
        promptStore().patchOptimisticMessage(sid, tempId, { 'kimiWeb.queued': true });
        promptStore().dropQueueEntry(sid, input.promptId);
        return 'ok';
      }
      promptStore().removeOptimisticMessage(sid, tempId);
      return 'rejected';
    } catch (err) {
      if (transcriptHasPrompt?.(sid, input.promptId) === true) return 'ok';
      promptStore().removeOptimisticMessage(sid, tempId);
      if (!notifySessionConflict(err, sid) && (!isDaemonApiError(err) || err.code !== PROMPT_NOT_FOUND_CODE)) {
        pushOperationFailure('steerQueued', err, { sessionId: sid });
      }
      return 'rejected';
    }
  }

  async function uploadImage(file: Blob, name?: string, onProgress?: (loaded: number, total: number) => void, signal?: AbortSignal): Promise<{ fileId: string; name: string; mediaType: string } | null> {
    try {
      const api = getClientApi();
      const hostId = visibleWorkspace.value?.hostId;
      const result = await api.uploadFile({ file, name, hostId, onProgress, signal });
      return { fileId: result.id, name: result.name, mediaType: result.mediaType };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return null;
      pushOperationFailure('uploadImage', err);
      return null;
    }
  }

  function enqueue(
    prompt: PromptEnvelope,
    editText?: string,
  ): void {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return;
    promptStore().enqueueForSession(sid, prompt, editText);
    sessionViewsStore().clearUnread(sid);
  }

  function flushQueueHead(sid: string): void {
    if (queueHeld(sid) || sessionAccessStore().isReadOnly(sid)) return;
    const next = (promptStore().queuedBySession[sid] ?? [])[0];
    if (next === undefined) return;
    const key = next.id ?? next.text;
    const exhausted = promptStore().queueFlushFailureFor(sid);
    if (exhausted?.key === key && exhausted.count >= MAX_QUEUE_FLUSH_FAILURES) return;
    promptStore().dropQueueHead(sid);
    void submitPromptInternal(sid, queuedPromptEnvelope(next), { delivery: 'queue', editText: next.editText, fromQueueFlush: true }).then((outcome) => {
      if (outcome !== 'rejected') {
        promptStore().clearQueueFlushFailure(sid);
        return;
      }
      if (!sessionsStore().sessions.some((s) => s.id === sid)) {
        promptStore().clearQueueFlushFailure(sid);
        return;
      }
      const previous = promptStore().queueFlushFailureFor(sid);
      const count = previous !== undefined && previous.key === key ? previous.count + 1 : 1;
      promptStore().noteQueueFlushFailure(sid, key, count);
      promptStore().restoreQueueEntry(sid, next);
    });
  }

  function resumeAfterExhaustedHeadChanged(
    sid: string,
    previousHead: { id?: string; text: string } | undefined,
    nextHead: { id?: string; text: string } | undefined,
  ): void {
    if (previousHead === undefined) return;
    const previousKey = previousHead.id ?? previousHead.text;
    const nextKey = nextHead === undefined ? undefined : (nextHead.id ?? nextHead.text);
    if (previousKey === nextKey) return;
    const failures = promptStore().queueFlushFailureFor(sid);
    if (failures?.key !== previousKey || failures.count < MAX_QUEUE_FLUSH_FAILURES) return;
    promptStore().clearQueueFlushFailure(sid);
    resumeQueueIfIdle(sid);
  }

  async function abortCurrentPrompt(): Promise<boolean> {
    const sid = sessionsStore().activeSessionId;
    if (!sid || sessionAccessStore().isReadOnly(sid)) return false;
    if (isSessionWorktreeSettingUp(sessionOf(sid))) return runSessionWorktreeAction(sid, 'cancel');
    const promptId = promptIdToAbort?.(sid);
    const api = getClientApi();

    if (promptId !== undefined) {
      try {
        const unsent = unsentPrompts.get(promptId);
        if (unsent !== undefined) unsent.stopped = true;
        else if (!(await api.abortPrompt(sid, promptId)).aborted) return false;
        const pending = promptStore().optimisticMessagesBySession[sid] ?? [];
        promptStore().setOptimisticMessages(sid, pending.filter((msg) => msg.metadata?.['kimiWeb.promptId'] !== promptId));
        return true;
      } catch (err) {
        if (!notifySessionConflict(err, sid) && (!isDaemonApiError(err) || err.code !== PROMPT_NOT_FOUND_CODE)) {
          pushOperationFailure('abortCurrentPrompt', err, { sessionId: sid });
        }
        return false;
      }
    }

    if (!mainBusy(sid)) return false;
    try {
      const result = await api.cancelSession(sid);
      return result.cancelled === true;
    } catch (err) {
      if (notifySessionConflict(err, sid)) return false;
      pushOperationFailure('abortCurrentPrompt', err, { sessionId: sid });
      return false;
    }
  }

  async function cancelScheduledCompaction(targetSid?: string): Promise<boolean> {
    const sid = targetSid ?? sessionsStore().activeSessionId;
    if (!sid || sessionAccessStore().isReadOnly(sid)) return false;
    const pending = promptStore().pendingCompactionBySession[sid];
    if (pending === undefined) return false;
    try {
      const { aborted } = await getClientApi().abortPrompt(sid, pending.promptId);
      if (aborted) promptStore().setPendingCompaction(sid, undefined);
      return aborted;
    } catch (err) {
      if (isDaemonApiError(err) && err.code === PROMPT_NOT_FOUND_CODE) {
        promptStore().setPendingCompaction(sid, undefined);
        return false;
      }
      if (notifySessionConflict(err, sid)) return false;
      pushOperationFailure('cancelScheduledCompaction', err, { sessionId: sid });
      return false;
    }
  }

  async function continueSession(targetSid?: string): Promise<'ok' | 'rejected' | 'noop'> {
    const sid = targetSid ?? sessionsStore().activeSessionId;
    if (!sid || mainBusy(sid) || promptBacklog(sid) !== 'clear') return 'noop';
    clearPendingSessionResume(sid);
    if (sessionAccessStore().isReadOnly(sid)) return 'rejected';
    const { sessionGenAtEntry, endFlight } = beginSubmitFlight(sid);
    const turnIdBefore = lastAgentTurnId?.(sid);
    const registerResume = (): void => {
      if (permissionsStore().sessionTeardownGenFor(sid) !== sessionGenAtEntry) return;
      registerPendingSessionResume(sid, () => {
        void continueSession(sid);
      });
    };
    sessionRatingStore().endSession(sid);
    try {
      if (!(await commitArmedPlanMode(sid)) || !(await settleSessionSettings(sid))) {
        if (sessionAccessStore().isReadOnly(sid)) registerResume();
        return 'rejected';
      }
      if (permissionsStore().sessionTeardownGenFor(sid) !== sessionGenAtEntry) return 'rejected';
      await getClientApi().continueSession(sid);
      sessionViewsStore().clearUnread(sid);
      if (isMainTurnRunning?.(sid) !== true && lastAgentTurnId?.(sid) === turnIdBefore) {
        promptStore().beginContinueTurnStart(sid);
      }
      return 'ok';
    } catch (err) {
      if (isSessionWriteConflictError(err)) {
        markSessionOccupied(sid, err);
        registerResume();
      } else {
        pushSendFailure('continueSession', err, sid);
      }
      return 'rejected';
    } finally {
      endFlight();
    }
  }

  async function unqueue(promptId: string): Promise<boolean> {
    const sid = sessionsStore().activeSessionId;
    if (sid === undefined || sessionAccessStore().isReadOnly(sid)) return false;
    const local = promptStore().queuedBySession[sid] ?? [];
    const localIndex = local.findIndex((entry) => entry.id === promptId);
    if (localIndex >= 0) {
      const removed = promptStore().removeQueuedAt(sid, localIndex);
      if (removed !== null) resumeAfterExhaustedHeadChanged(sid, removed.previousHead, removed.nextHead);
      return removed !== null;
    }
    try {
      const { aborted } = await getClientApi().abortQueuedPrompt(sid, MAIN_AGENT_ID, promptId);
      if (aborted) {
        promptStore().dropQueueEntry(sid, promptId);
        promptStore().setOptimisticMessages(
          sid,
          (promptStore().optimisticMessagesBySession[sid] ?? []).filter((message) => message.metadata?.['kimiWeb.promptId'] !== promptId),
        );
      }
      return aborted;
    } catch (err) {
      if (isDaemonApiError(err) && err.code === PROMPT_NOT_FOUND_CODE) {
        promptStore().dropQueueEntry(sid, promptId);
        return false;
      }
      if (notifySessionConflict(err, sid)) return false;
      pushOperationFailure('unqueue', err, { sessionId: sid });
      return false;
    }
  }

  async function reorderQueue(promptId: string, beforePromptId: string | undefined): Promise<void> {
    const sid = sessionsStore().activeSessionId;
    if (sid === undefined || promptId === beforePromptId || sessionAccessStore().isReadOnly(sid)) return;
    const local = promptStore().queuedBySession[sid] ?? [];
    const localFrom = local.findIndex((entry) => entry.id === promptId);
    if (localFrom >= 0) {
      const targetIndex = beforePromptId === undefined ? local.length : local.findIndex((entry) => entry.id === beforePromptId);
      if (targetIndex < 0) return;
      const localTo = localFrom < targetIndex ? targetIndex - 1 : targetIndex;
      if (localTo === localFrom) return;
      const moved = promptStore().moveQueued(sid, localFrom, localTo);
      if (moved !== null) resumeAfterExhaustedHeadChanged(sid, moved.previousHead, moved.nextHead);
      return;
    }

    const next = movedQueue(promptStore().queueBySession[sid] ?? [], promptId, beforePromptId);
    if (next === undefined) return;
    promptStore().showQueue(sid, next);
    reordersInFlightBySession.set(sid, (reordersInFlightBySession.get(sid) ?? 0) + 1);
    const move = (reorderChainBySession.get(sid) ?? Promise.resolve()).then(() =>
      getClientApi().moveQueuedPrompt(sid, MAIN_AGENT_ID, promptId, beforePromptId),
    );
    reorderChainBySession.set(sid, move.catch(() => undefined));
    try {
      await move;
      promptStore().confirmQueueMove(sid, promptId, beforePromptId);
    } catch (err) {
      if (!notifySessionConflict(err, sid) && (!isDaemonApiError(err) || err.code !== PROMPT_NOT_FOUND_CODE)) {
        pushOperationFailure('reorderQueue', err, { sessionId: sid });
      }
    } finally {
      const remaining = (reordersInFlightBySession.get(sid) ?? 1) - 1;
      if (remaining > 0) {
        reordersInFlightBySession.set(sid, remaining);
      } else {
        reordersInFlightBySession.delete(sid);
        reorderChainBySession.delete(sid);
        promptStore().restoreConfirmedQueue(sid);
      }
    }
  }

  return {
    createPromptEnvelope,
    createDraftSession,
    startSessionAndSendPrompt,
    startSessionAndActivateSkill,
    startSessionAndOpenSideChat,
    buildOptimisticUserMessage,
    submitPromptInternal,
    promptBacklog,
    wouldEnqueuePrompt,
    wouldSteerPrompt,
    sendPrompt,
    sendTowerPrompt,
    resumeQueueIfIdle,
    steerPrompt,
    steerQueued,
    uploadImage,
    enqueue,
    flushQueueHead,
    resumeAfterExhaustedHeadChanged,
    abortCurrentPrompt,
    cancelScheduledCompaction,
    continueSession,
    unqueue,
    reorderQueue,
    syncWorktreeHold,
    runSessionWorktreeAction,
    activateSkill,
  };
}

export type UsePromptPipeline = ReturnType<typeof createPromptPipeline>;
