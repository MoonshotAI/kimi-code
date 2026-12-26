import { v4 as randomUUID } from 'uuid';
import { useI18n } from 'vue-i18n';
import type { AppAgentState } from '../../core/api';
import { isDaemonApiError } from '../../core/api';
import { skillCommandArgs, stripSkillPrefix } from '../../core/lib';
import type { PromptAttachment } from '../../client/client';
import { buildPromptContent, buildPromptMetadata, skillArgsForSubmit, commandArgumentText } from '../../client/lib';
import { useWarningActions } from '../../client/composables';
import { warningsStore } from '../../client/stores';
import type { ComposerDocumentSnapshot } from '../../editor/model';
import type { AttachmentEntry } from '../../editor/features/attachment';
import { projectActions } from '../../client/composables/projectActions';

const COMPACTION_UNABLE = 40910;
const PROMPT_NOT_FOUND = 40402;

export interface ThreadCommand {
  cmd: string;
  attachments: PromptAttachment[];
  restoreText?: string;
  restoreEntries?: AttachmentEntry[];
  snapshot?: ComposerDocumentSnapshot;
  skillName?: string;
  skillPath?: string;
}

export interface ThreadCommandDraft {
  text: string;
  attachments: PromptAttachment[];
  restoreEntries?: AttachmentEntry[];
  snapshot?: ComposerDocumentSnapshot;
}

export function useThreadCommands(options: {
  sessionId: () => string;
  threadId: () => string;
  state: () => AppAgentState | undefined;
  scope: () => string;
  giveBack: (scope: string, draft: ThreadCommandDraft) => void;
  onSent: () => void;
}) {
  const { t } = useI18n();
  const { pushOperationFailure } = useWarningActions();

  const warn = (key: 'alreadyQueued' | 'compacting' | 'busy'): void => {
    warningsStore().pushWarning({ severity: 'warning', title: t(`commands.compactQueue.${key}`) });
  };

  async function compact(command: ThreadCommand): Promise<void> {
    const scope = options.scope();
    const sessionId = options.sessionId();
    const instruction = commandArgumentText(command.cmd, command.snapshot) || undefined;
    const giveBack = (): void => options.giveBack(scope, { text: command.restoreText ?? command.cmd, attachments: [] });
    const state = options.state();
    if (state?.compacting === true || (state?.pendingCompaction !== undefined && instruction === undefined)) {
      giveBack();
      warn(state.compacting ? 'compacting' : 'alreadyQueued');
      return;
    }
    options.onSent();
    try {
      await projectActions().compactThread(sessionId, options.threadId(), instruction);
    } catch (error) {
      giveBack();
      if (isDaemonApiError(error) && error.code === COMPACTION_UNABLE) {
        warn(options.state()?.compacting === true ? 'compacting' : 'busy');
      } else {
        pushOperationFailure('compact', error, { sessionId });
      }
    }
  }

  async function activateSkill(command: ThreadCommand): Promise<void> {
    const { cmd, attachments, restoreText, restoreEntries, snapshot, skillPath } = command;
    const scope = options.scope();
    const sessionId = options.sessionId();
    const name = command.skillName ?? stripSkillPrefix(cmd.split(' ', 1)[0]!);
    const args = skillArgsForSubmit(skillCommandArgs(cmd, name, restoreText), snapshot);
    const prompt = { text: '', attachments, snapshot };
    options.onSent();
    try {
      await projectActions().activateThreadSkill(
        sessionId,
        options.threadId(),
        { name, path: skillPath, args },
        {
          promptId: `thread_${randomUUID()}`,
          content: buildPromptContent(prompt),
          metadata: snapshot === undefined ? undefined : buildPromptMetadata(prompt),
        },
      );
    } catch (error) {
      options.giveBack(scope, { text: restoreText ?? cmd, attachments, restoreEntries, snapshot });
      pushOperationFailure('activateSkill', error, { sessionId });
    }
  }

  async function run(command: ThreadCommand): Promise<void> {
    const isCompact = command.skillName === undefined && /^\/compact(\s|$)/.test(command.cmd);
    await (isCompact ? compact(command) : activateSkill(command));
  }

  async function cancelScheduled(): Promise<void> {
    const pending = options.state()?.pendingCompaction;
    if (pending === undefined) return;
    const sessionId = options.sessionId();
    try {
      await projectActions().removeQueuedThreadPrompt(sessionId, options.threadId(), pending.promptId);
    } catch (error) {
      if (isDaemonApiError(error) && error.code === PROMPT_NOT_FOUND) return;
      pushOperationFailure('cancelScheduledCompaction', error, { sessionId });
    }
  }

  return { run, cancelScheduled };
}
