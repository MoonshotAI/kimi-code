import type { Ref } from 'vue';
import { skillCommandArgs } from '../../core/lib';
import type { AttachmentEntry } from '../../editor/features/attachment';
import {
  composerSnapshotDocument,
  docToText,
  parseAttachmentLinks,
  removeAttachmentLinks,
  stripAttachmentLinks,
  type ComposerDocumentSnapshot,
} from '../../editor/model';
import type { ComposerEditorApi } from '../../editor/runtime';
import type { PromptAttachment } from '../client/types';
import {
  isSessionBoundSubmit,
  resetComposerAfterDispatch,
  snapshotAttachmentEntries,
  type ComposerDispatchResetEffects,
  type SubmitDecision,
} from '../lib';
import { commandPromptContent } from '../lib/commandPrompt';
import type { useComposerAttachments } from './useComposerAttachments';
import type { useSubmitDecision } from './useSubmitDecision';
import type { CommandPayload } from './useComposerCommands';

export interface ComposerSubmitPayload {
  text: string;
  restoreText: string;
  editText: string;
  attachments: PromptAttachment[];
  restoreEntries: AttachmentEntry[];
  snapshot?: ComposerDocumentSnapshot;
  skills?: { name: string; path?: string; args?: string }[];
  forceQueue?: boolean;
}

export interface ComposerSteerPayload {
  text: string;
  restoreText: string;
  editText: string;
  attachments: PromptAttachment[];
  restoreEntries: AttachmentEntry[];
  snapshot?: ComposerDocumentSnapshot;
  skills?: { name: string; path?: string; args?: string }[];
}

export type ComposerCommandPayload = CommandPayload;

type AttachmentParts = Pick<
  ReturnType<typeof useComposerAttachments>,
  'activeEntries' | 'clearDraftAttachments' | 'forgetEntriesForHistory' | 'persistPillsForDeparture' | 'preserveAttachmentPills'
>;
type DecisionParts = Pick<ReturnType<typeof useSubmitDecision>, 'currentSubmitDecision' | 'isBlockedByProjectTrust'>;

export interface ComposerSubmitDeps extends AttachmentParts, DecisionParts {
  text: Ref<string>;
  editor: () => ComposerEditorApi | null;
  isSideChat: () => boolean;
  running: () => boolean;
  sending: () => boolean;
  blocked?: () => boolean;
  runningSendMode: () => 'steer' | 'queue';
  sessionBlocked: () => boolean;
  deferReset: () => boolean;
  beforeDispatch: () => boolean;
  resetEffects: Omit<ComposerDispatchResetEffects, 'setText' | 'clearDraftAttachments'>;
  pushHistory: (entry: string, snapshot?: ComposerDocumentSnapshot) => void;
  notePredictionSubmit: (text: string) => void;
  noteDefaultRunningSteerTriggered: () => void;
  enterMode: (mode: Extract<SubmitDecision, { kind: 'mode' }>['mode']) => void;
  togglePluginDevMode: () => void;
  enablePluginMode?: (modeKey: string) => void;
  findPluginSlashCommand: (command: string) => unknown;
  runPluginSlashCommand: (command: string) => Promise<unknown>;
  pushWarning: (warning: { severity: 'warning'; title: string }) => void;
  invalidCommandMessage: (command: string) => string;
  unknownSkillMessage: (command: string) => string;
  needsIdleMessage: (command: string) => string;
  dispatch: {
    submit: (payload: ComposerSubmitPayload) => void;
    steer: (payload: ComposerSteerPayload) => void;
    command: (payload: ComposerCommandPayload) => void;
  };
}

const clearDispatchPolicy = {
  attachments: 'clear',
  mentionMenu: 'close',
} as const;
const preserveDispatchPolicy = {
  attachments: 'preserve',
  mentionMenu: 'preserve',
} as const;

function typedSkillPayload(
  decision: Extract<SubmitDecision, { kind: 'skill-command' }>,
  restoreEntries: AttachmentEntry[],
  snapshot: ComposerDocumentSnapshot | undefined,
): ComposerSubmitPayload {
  const args = skillCommandArgs(decision.cmd, decision.skillName);
  return {
    text: decision.cmd,
    restoreText: decision.restoreText,
    editText: decision.restoreText,
    attachments: decision.attachments,
    restoreEntries,
    snapshot,
    skills: [args === undefined ? { name: decision.skillName } : { name: decision.skillName, args }],
  };
}

export function useComposerSubmit({
  text,
  editor,
  isSideChat,
  running,
  sending,
  blocked,
  runningSendMode,
  sessionBlocked,
  deferReset,
  beforeDispatch,
  resetEffects,
  pushHistory,
  notePredictionSubmit,
  noteDefaultRunningSteerTriggered,
  enterMode,
  togglePluginDevMode,
  enablePluginMode,
  findPluginSlashCommand,
  runPluginSlashCommand,
  pushWarning,
  invalidCommandMessage,
  unknownSkillMessage,
  needsIdleMessage,
  dispatch,
  activeEntries,
  clearDraftAttachments,
  forgetEntriesForHistory,
  persistPillsForDeparture,
  preserveAttachmentPills,
  currentSubmitDecision,
  isBlockedByProjectTrust,
}: ComposerSubmitDeps) {
  function resetAfterDispatch(
    policy: typeof clearDispatchPolicy | typeof preserveDispatchPolicy,
  ): void {
    resetComposerAfterDispatch(
      {
        setText: (value) => {
          text.value = value;
        },
        clearDraftAttachments,
        ...resetEffects,
      },
      policy,
    );
  }

  function clearAfterDispatch(expectedSnapshot?: ComposerDocumentSnapshot): void {
    if (deferReset() && expectedSnapshot !== undefined) {
      const current = editor()?.getSnapshot();
      if (
        current === undefined ||
        docToText(composerSnapshotDocument(current)) !== docToText(composerSnapshotDocument(expectedSnapshot)) ||
        JSON.stringify(current.attachmentOrder) !== JSON.stringify(expectedSnapshot.attachmentOrder) ||
        JSON.stringify(current.browserReferences ?? []) !== JSON.stringify(expectedSnapshot.browserReferences ?? [])
      ) return;
    }
    resetAfterDispatch(clearDispatchPolicy);
  }

  function passSubmitGate(): boolean {
    if (sessionBlocked()) return false;
    return beforeDispatch();
  }

  function dispatchBuiltinCommand(
    decision: Extract<SubmitDecision, { kind: 'builtin-command' }>,
    snapshot: ComposerDocumentSnapshot | undefined,
    restoreEntries: AttachmentEntry[],
  ): void {
    const departurePills = decision.leave
      ? parseAttachmentLinks(editor()?.getText() ?? '').map((match) => match.attrs)
      : [];
    resetAfterDispatch(preserveDispatchPolicy);
    if (decision.leave) {
      persistPillsForDeparture(restoreEntries, departurePills);
      dispatch.command({ cmd: decision.cmd, attachments: [], restoreText: decision.restoreText, restoreEntries, snapshot });
      return;
    }
    const restorePills = preserveAttachmentPills();
    restorePills();
    if (decision.cmd === '/plugin-dev') {
      togglePluginDevMode();
      return;
    }
    dispatch.command({ cmd: decision.cmd, attachments: [], restoreText: decision.restoreText, restoreEntries, snapshot, editText: decision.editText });
  }

  interface PluginSlashModePrompt {
    readonly modeKey: string;
    readonly cmdToken: string;
    readonly fullTrimmed: string;
    readonly remainderText: string;
  }

  function matchPluginSlashModeWithArgs(raw: string): PluginSlashModePrompt | null {
    const fullTrimmed = raw.trim();
    const matched = findPluginSlashCommand(fullTrimmed) as { readonly modeKey?: unknown } | undefined;
    if (matched === undefined || typeof matched.modeKey !== 'string') return null;
    const tokenMatch = /^(\/\S+)(?:\s+([\s\S]*))?$/.exec(fullTrimmed);
    if (!tokenMatch) return null;
    const remainderText = (tokenMatch[2] ?? '').trim();
    if (removeAttachmentLinks(remainderText).trim() === '') return null;
    return {
      modeKey: matched.modeKey,
      cmdToken: tokenMatch[1]!,
      fullTrimmed,
      remainderText,
    };
  }

  function sliceModePromptSnapshot(
    fullTrimmed: string,
    rawSnapshot: ComposerDocumentSnapshot | undefined,
  ): ComposerDocumentSnapshot | undefined {
    if (rawSnapshot === undefined) return undefined;
    try {
      return commandPromptContent(fullTrimmed, [], rawSnapshot).snapshot;
    } catch {
      return undefined;
    }
  }

  function activateModeForPrompt(modePrompt: PluginSlashModePrompt): void {
    if (enablePluginMode !== undefined) {
      enablePluginMode(modePrompt.modeKey);
      return;
    }
    void runPluginSlashCommand(modePrompt.cmdToken).catch((error: unknown) => {
      pushWarning({
        severity: 'warning',
        title: error instanceof Error ? error.message : String(error),
      });
    });
  }

  function runInstantPluginCommand(): boolean {
    if (isSideChat()) return false;
    const trimmed = text.value.trim();
    if (matchPluginSlashModeWithArgs(trimmed) !== null) return false;
    const bareCmd = removeAttachmentLinks(trimmed).trim();
    const cmdToRun =
      findPluginSlashCommand(trimmed) !== undefined
        ? trimmed
        : bareCmd && findPluginSlashCommand(bareCmd) !== undefined
          ? bareCmd
          : undefined;
    if (cmdToRun === undefined) return false;
    const snapshot = editor()?.getSnapshot();
    pushHistory(cmdToRun, snapshot);
    forgetEntriesForHistory();
    const restorePills = preserveAttachmentPills();
    resetAfterDispatch(preserveDispatchPolicy);
    restorePills();
    void runPluginSlashCommand(cmdToRun).catch((error: unknown) => {
      pushWarning({
        severity: 'warning',
        title: error instanceof Error ? error.message : String(error),
      });
    });
    return true;
  }

  function sendWhileRunning(delivery: 'steer' | 'queue'): void {
    if (blocked?.()) return;
    if (runInstantPluginCommand()) return;
    if (sending()) return;
    const modePrompt = !isSideChat() ? matchPluginSlashModeWithArgs(text.value) : null;
    const decision = currentSubmitDecision(modePrompt?.remainderText);
    const isCompact = decision.kind === 'builtin-command' && (decision.cmd === '/compact' || decision.cmd.startsWith('/compact '));
    const isPluginDevToggle = decision.kind === 'builtin-command' && decision.cmd === '/plugin-dev';
    if (decision.kind === 'noop') return;
    if (decision.kind === 'skill-command' && !decision.joinsTurn) {
      submitComposer();
      return;
    }
    if (
      !isCompact &&
      !isPluginDevToggle &&
      decision.kind !== 'submit' &&
      decision.kind !== 'multi-skill-activation' &&
      decision.kind !== 'skill-command' &&
      !(decision.kind === 'prompt-command' && decision.target === 'main')
    ) {
      pushWarning({
        severity: 'warning',
        title: decision.kind === 'invalid-command'
          ? invalidCommandMessage(decision.cmd)
          : decision.kind === 'unresolved-skill-command'
            ? unknownSkillMessage(decision.cmd.split(' ', 1)[0]!)
            : needsIdleMessage((modePrompt?.remainderText ?? text.value).trim().split(/\s/, 1)[0]!),
      });
      return;
    }
    if (isBlockedByProjectTrust(decision) || !passSubmitGate()) return;
    if (modePrompt !== null) activateModeForPrompt(modePrompt);
    const rawSnapshot = editor()?.getSnapshot();
    const snapshot =
      modePrompt !== null ? sliceModePromptSnapshot(modePrompt.fullTrimmed, rawSnapshot) : rawSnapshot;
    const restoreEntries = snapshotAttachmentEntries(activeEntries.value);
    pushHistory(
      modePrompt !== null ? stripAttachmentLinks(modePrompt.fullTrimmed) : decision.historyText,
      rawSnapshot,
    );
    forgetEntriesForHistory();
    if (!deferReset() || decision.kind === 'prompt-command') clearAfterDispatch();
    if (decision.kind === 'builtin-command') {
      dispatchBuiltinCommand(decision, snapshot, restoreEntries);
      return;
    }
    if (decision.kind === 'prompt-command') {
      dispatch.command({ cmd: decision.cmd, attachments: decision.attachments, restoreText: decision.restoreText, restoreEntries, snapshot, editText: decision.editText, delivery });
      return;
    }
    const payload = decision.kind === 'skill-command'
      ? typedSkillPayload(decision, restoreEntries, snapshot)
      : {
          text: decision.text,
          restoreText: decision.restoreText,
          editText: decision.editText,
          attachments: decision.attachments,
          restoreEntries,
          snapshot,
          ...(decision.kind === 'multi-skill-activation' ? { skills: decision.skills } : {}),
        };
    if (delivery === 'steer') {
      dispatch.steer(payload);
      return;
    }
    dispatch.submit({ ...payload, forceQueue: true });
  }

  function submitComposer(): void {
    if (blocked?.()) return;
    if (runInstantPluginCommand()) return;
    const modePrompt = !isSideChat() ? matchPluginSlashModeWithArgs(text.value) : null;
    const decision = currentSubmitDecision(modePrompt?.remainderText);
    if (decision.kind === 'noop' || isBlockedByProjectTrust(decision)) return;
    if (decision.kind === 'invalid-command') {
      pushWarning({ severity: 'warning', title: invalidCommandMessage(decision.cmd) });
      return;
    }
    if (isSessionBoundSubmit(decision) && !passSubmitGate()) return;
    if (modePrompt !== null) activateModeForPrompt(modePrompt);
    if (!isSideChat()) notePredictionSubmit(modePrompt?.remainderText ?? text.value);
    const rawSnapshot = editor()?.getSnapshot();
    const snapshot =
      modePrompt !== null ? sliceModePromptSnapshot(modePrompt.fullTrimmed, rawSnapshot) : rawSnapshot;
    const restoreEntries = snapshotAttachmentEntries(activeEntries.value);
    pushHistory(
      modePrompt !== null ? stripAttachmentLinks(modePrompt.fullTrimmed) : decision.historyText,
      rawSnapshot,
    );
    forgetEntriesForHistory();

    switch (decision.kind) {
      case 'mode': {
        const restorePills = preserveAttachmentPills();
        resetAfterDispatch(preserveDispatchPolicy);
        enterMode(decision.mode);
        restorePills();
        return;
      }

      case 'skill-activation':
      case 'skill-command':
      case 'unresolved-skill-command': {
        if (decision.kind === 'skill-command' && decision.joinsTurn && !isSideChat() && running()) {
          const payload = typedSkillPayload(decision, restoreEntries, snapshot);
          if (!deferReset()) clearAfterDispatch();
          if (runningSendMode() === 'steer') {
            noteDefaultRunningSteerTriggered();
            dispatch.steer(payload);
            return;
          }
          dispatch.submit({ ...payload, forceQueue: true });
          return;
        }
        resetAfterDispatch(clearDispatchPolicy);
        const skillName = decision.kind === 'unresolved-skill-command'
          ? undefined
          : decision.skillName;
        dispatch.command({
          cmd: decision.cmd,
          attachments: decision.attachments,
          restoreText: decision.restoreText,
          ...(skillName !== undefined ? { skillName } : {}),
          skillPath: decision.kind === 'skill-activation' ? decision.skillPath : undefined,
          ...(decision.kind === 'skill-activation' ? { skillPicked: true } : {}),
          restoreEntries, snapshot,
        });
        return;
      }

      case 'prompt-command': {
        resetAfterDispatch(clearDispatchPolicy);
        const delivery =
          !isSideChat() && running() && decision.target === 'main'
            ? runningSendMode()
            : undefined;
        if (delivery === 'steer') noteDefaultRunningSteerTriggered();
        dispatch.command({
          cmd: decision.cmd,
          attachments: decision.attachments,
          restoreText: decision.restoreText,
          restoreEntries,
          snapshot,
          editText: decision.editText,
          ...(delivery !== undefined ? { delivery } : {}),
        });
        return;
      }

      case 'builtin-command': {
        dispatchBuiltinCommand(decision, snapshot, restoreEntries);
        return;
      }

      case 'submit':
      case 'multi-skill-activation': {
        const payload = {
          text: decision.text,
          restoreText: decision.restoreText,
          editText: decision.editText,
          attachments: decision.attachments,
          restoreEntries,
          snapshot,
          ...(decision.kind === 'multi-skill-activation' ? { skills: decision.skills } : {}),
        };
        if (!deferReset()) clearAfterDispatch();
        if (!isSideChat() && running()) {
          if (runningSendMode() === 'steer') {
            noteDefaultRunningSteerTriggered();
            dispatch.steer(payload);
            return;
          }
          dispatch.submit({ ...payload, forceQueue: true });
          return;
        }
        dispatch.submit(payload);
        return;
      }
    }
  }

  return { submitComposer, sendWhileRunning, clearAfterDispatch };
}
