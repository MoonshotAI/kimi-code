import { TOWER_STATUS_PROMPT, TOWER_TEARDOWN_PROMPT, skillCommandArgs, stripSkillPrefix } from '../../core/lib';
import { skillArgsAfterLeadingPill } from '../../editor/features/mention';
import type { AttachmentEntry } from '../../editor/features/attachment';
import type { ComposerDocumentSnapshot } from '../../editor/model';
import { t } from '../client/deps';
import type { PromptAttachment } from '../client/types';
import { track } from '../contracts';
import { commandArgumentText, commandPromptContent } from '../lib/commandPrompt';
import { runPluginSlashCommand } from '../plugins/uiPluginHost';
import { sessionAccessStore } from '../stores/sessionAccess';
import { warningsStore } from '../stores/warnings';
import { sendFlowHost, type SendFlowHost } from './sendFlowHost';
import { useActiveSession } from './useActiveSession';
import { useGoalActions } from './useGoalActions';
import { usePromptPipeline } from './usePromptPipeline';
import { useSendDrafts, type SendDraft, type SendDrafts } from './useSendDrafts';
import { useSendGates, type SendGates } from './useSendGates';
import { useSessionActions } from './useSessionActions';
import { useSessionModes } from './useSessionModes';
import { useSessionToasts } from './useSessionToasts';
import { useWorkspaceViews } from './useWorkspaceViews';

export interface CommandPayload {
  cmd: string;
  attachments: PromptAttachment[];
  restoreText?: string;
  skillName?: string;
  skillPath?: string;
  skillPicked?: boolean;
  restoreEntries?: AttachmentEntry[];
  snapshot?: ComposerDocumentSnapshot;
  editText?: string;
  delivery?: 'steer' | 'queue';
  preserveDraft?: boolean;
}

export interface ComposerCommandsDeps {
  host: () => Pick<SendFlowHost, 'openFeedback' | 'startNewSession' | 'toggleSideChat' | 'armSideChatFocus' | 'openSideChat'>;
  drafts: SendDrafts;
  gates: Pick<SendGates, 'passCommandGates'>;
  pipeline: Pick<
    ReturnType<typeof usePromptPipeline>,
    | 'createPromptEnvelope'
    | 'startSessionAndActivateSkill'
    | 'sendPrompt'
    | 'wouldEnqueuePrompt'
    | 'wouldSteerPrompt'
    | 'steerPrompt'
    | 'activateSkill'
    | 'sendTowerPrompt'
  >;
  modes: Pick<
    ReturnType<typeof useSessionModes>,
    'swarmMode' | 'toggleGoalMode' | 'toggleSwarmMode' | 'setSwarmMode' | 'setTowerMode' | 'toggleTowerMode'
  >;
  goals: Pick<ReturnType<typeof useGoalActions>, 'createGoal' | 'controlGoal'>;
  sessionActions: Pick<ReturnType<typeof useSessionActions>, 'compact' | 'forkSession' | 'reloadSession' | 'undo'>;
  exportSession: () => Promise<void>;
  runPluginCommand: (cmd: string) => Promise<boolean>;
}

function argumentOf(cmd: string, name: string): string | undefined {
  if (cmd !== name && !cmd.startsWith(`${name} `)) return undefined;
  return cmd.slice(name.length).trim();
}

export function createComposerCommands(deps: ComposerCommandsDeps) {
  const { host, drafts, gates, pipeline, modes, goals, sessionActions, exportSession, runPluginCommand } = deps;
  const { activeSessionId } = useActiveSession();
  const { activeWorkspaceId } = useWorkspaceViews();
  const { pushWarning } = warningsStore();

  function enableSwarmMode(): void {
    if (!modes.swarmMode.value) modes.toggleSwarmMode();
  }

  async function runCompact(payload: CommandPayload, draft: SendDraft): Promise<void> {
    const { cmd, snapshot, preserveDraft } = payload;
    if (!(await gates.passCommandGates({ ...draft, attachments: [] }, preserveDraft))) return;
    const sid = activeSessionId.value;
    if (sid && sessionAccessStore().isReadOnly(sid)) {
      if (!preserveDraft) drafts.loadIntoComposer(draft);
      return;
    }
    const result = sessionActions.compact(commandArgumentText(cmd, snapshot) || undefined);
    if (result === undefined) {
      if (!preserveDraft) drafts.loadIntoComposer(draft);
      pushWarning({ severity: 'warning', title: t('commands.compact.requiresSession') });
      return;
    }
    if (result === 'duplicate' || result === 'compacting') {
      if (!preserveDraft) drafts.loadIntoComposer(draft);
      pushWarning({
        severity: 'warning',
        title: t(result === 'duplicate' ? 'commands.compactQueue.alreadyQueued' : 'commands.compactQueue.compacting'),
      });
    }
  }

  async function runSwarm(arg: string, payload: CommandPayload, draft: SendDraft): Promise<void> {
    if (arg === 'on') {
      enableSwarmMode();
      return;
    }
    if (arg === 'off') {
      modes.setSwarmMode(false);
      return;
    }
    if (!arg) {
      modes.toggleSwarmMode();
      return;
    }
    const originSid = activeSessionId.value;
    if (!(await gates.passCommandGates(draft))) return;
    enableSwarmMode();
    const prompt = pipeline.createPromptEnvelope(commandPromptContent(payload.cmd, payload.attachments, payload.snapshot));
    if (payload.delivery === 'steer') {
      const generation = drafts.nextGeneration();
      const outcome = await pipeline.steerPrompt(prompt, payload.editText, originSid);
      if (outcome === 'rejected' || outcome === 'stopped') drafts.restoreUnsent(generation, originSid, draft);
      return;
    }
    const forceQueue = payload.delivery === 'queue';
    const generation =
      forceQueue || (pipeline.wouldEnqueuePrompt() && !pipeline.wouldSteerPrompt())
        ? drafts.currentGeneration()
        : drafts.nextGeneration();
    const sid = activeSessionId.value;
    const outcome = await pipeline.sendPrompt(
      prompt,
      payload.editText,
      forceQueue ? { recoverConflicts: true, forceQueue: true } : undefined,
    );
    if (outcome === 'rejected' || outcome === 'stopped') drafts.restoreUnsent(generation, sid, draft);
  }

  async function runTower(arg: string, payload: CommandPayload, draft: SendDraft): Promise<void> {
    if (arg === 'on') {
      void modes.setTowerMode(true);
    } else if (arg === 'off') {
      void modes.setTowerMode(false);
    } else if (arg === '') {
      modes.toggleTowerMode();
    } else if (arg === 'status' || arg === 'teardown') {
      if (!(await gates.passCommandGates({ ...draft, attachments: [] }))) return;
      drafts.nextGeneration();
      void pipeline.sendTowerPrompt(arg === 'status' ? TOWER_STATUS_PROMPT : TOWER_TEARDOWN_PROMPT);
    } else {
      void modes.setTowerMode(true, commandArgumentText(payload.cmd, payload.snapshot));
    }
  }

  async function runGoal(arg: string, payload: CommandPayload, draft: SendDraft): Promise<void> {
    if (arg === 'pause' || arg === 'resume' || arg === 'cancel') {
      goals.controlGoal(arg);
      return;
    }
    if (!arg) {
      modes.toggleGoalMode();
      return;
    }
    if (!(await gates.passCommandGates(draft))) return;
    const forceQueue = payload.delivery === 'queue';
    const generation =
      forceQueue || (payload.delivery !== 'steer' && pipeline.wouldEnqueuePrompt() && !pipeline.wouldSteerPrompt())
        ? drafts.currentGeneration()
        : drafts.nextGeneration();
    const started = await goals.createGoal(
      commandPromptContent(payload.cmd, payload.attachments, payload.snapshot),
      payload.delivery || payload.editText
        ? { delivery: payload.delivery, editText: payload.editText }
        : undefined,
    );
    if (started.promptRejected || started.promptStopped === true || started.sessionId === null) {
      drafts.restoreUnsent(generation, started.sessionId ?? undefined, draft);
    }
  }

  async function runSideChat(arg: string, payload: CommandPayload, draft: SendDraft): Promise<void> {
    if (!activeSessionId.value) {
      drafts.loadIntoComposer(draft);
      pushWarning({ severity: 'warning', title: t('sideChat.requiresSession') });
      return;
    }
    if (!arg) {
      host().toggleSideChat();
      return;
    }
    const sideChatFocus = host().armSideChatFocus();
    if (!(await gates.passCommandGates(draft))) {
      sideChatFocus.focusWhenReady();
      return;
    }
    const generation = drafts.nextGeneration();
    try {
      const result = await host().openSideChat(commandPromptContent(payload.cmd, payload.attachments, payload.snapshot));
      if (!result.sent) drafts.restoreUnsent(generation, result.sessionId ?? undefined, draft);
    } finally {
      sideChatFocus.focusWhenReady();
    }
  }

  async function runSkill(payload: CommandPayload, draft: SendDraft): Promise<void> {
    const { cmd, attachments, restoreText, snapshot, skillName, skillPath, skillPicked } = payload;
    const space = cmd.indexOf(' ');
    const name = skillName ?? stripSkillPrefix((space === -1 ? cmd : cmd.slice(0, space)).slice(1));
    const args = skillName
      ? skillPicked === true
        ? skillArgsAfterLeadingPill(skillCommandArgs(cmd, skillName, restoreText), { name: skillName, path: skillPath })
        : skillCommandArgs(cmd, skillName, restoreText)
      : space === -1
        ? undefined
        : cmd.slice(space + 1).trim() || undefined;
    if (!name) return;
    const generation = drafts.nextGeneration();
    if (!(await gates.passCommandGates(draft))) return;
    const sid = activeSessionId.value;
    const workspaceId = activeWorkspaceId.value;
    if (!sid && workspaceId) {
      const { sessionId: createdId, activated } = await pipeline.startSessionAndActivateSkill(
        workspaceId,
        name,
        args,
        attachments,
        snapshot,
        skillPath,
      );
      if (!activated && (createdId !== null || activeWorkspaceId.value === workspaceId)) {
        drafts.restoreUnsent(generation, createdId ?? undefined, draft);
      }
      return;
    }
    void pipeline.activateSkill(name, args, attachments, undefined, { snapshot, skillPath }).then((ok) => {
      if (!ok) drafts.restoreUnsent(generation, sid, draft);
    });
  }

  async function runCommand(payload: CommandPayload): Promise<void> {
    const { cmd, attachments, restoreText, restoreEntries, snapshot } = payload;
    if (cmd === '/feedback' && payload.skillName === undefined) {
      host().openFeedback();
      return;
    }
    if (payload.skillName === undefined && (await runPluginCommand(cmd))) return;
    const draft: SendDraft = { text: cmd, attachments, restoreText, restoreEntries, snapshot };
    if (argumentOf(cmd, '/compact') !== undefined) return runCompact(payload, draft);
    const swarmArg = argumentOf(cmd, '/swarm');
    if (swarmArg !== undefined) return runSwarm(swarmArg, payload, draft);
    const towerArg = argumentOf(cmd, '/tower');
    if (towerArg !== undefined) return runTower(towerArg, payload, draft);
    const goalArg = argumentOf(cmd, '/goal');
    if (goalArg !== undefined) return runGoal(goalArg, payload, draft);
    const sideChatArg = argumentOf(cmd, '/btw');
    if (sideChatArg !== undefined) return runSideChat(sideChatArg, payload, draft);
    switch (cmd) {
      case '/new':
        host().startNewSession();
        break;
      case '/fork':
        void sessionActions.forkSession();
        break;
      case '/reload':
        track('session_menu_action', { action: 'reload' });
        void sessionActions.reloadSession();
        break;
      case '/export':
        void exportSession();
        break;
      case '/undo':
        void sessionActions.undo();
        break;
      default:
        await runSkill(payload, draft);
    }
  }

  return { runCommand };
}

let sharedCommands: ReturnType<typeof createComposerCommands> | undefined;

export function useComposerCommands() {
  sharedCommands ??= createComposerCommands({
    host: sendFlowHost,
    drafts: useSendDrafts(),
    gates: useSendGates(),
    pipeline: usePromptPipeline(),
    modes: useSessionModes(),
    goals: useGoalActions(),
    sessionActions: useSessionActions(),
    exportSession: () => useSessionToasts().exportSessionWithToast(),
    runPluginCommand: runPluginSlashCommand,
  });
  return sharedCommands;
}
