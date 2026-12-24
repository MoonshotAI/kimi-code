import { v4 as randomUUID } from 'uuid';
import { useI18n } from 'vue-i18n';
import type { AppAgentState } from '@moonshot-ai/app-core/api';
import { isDaemonApiError } from '@moonshot-ai/app-core/api';
import { skillCommandArgs, stripSkillPrefix } from '@moonshot-ai/app-core/lib';
import type { PromptAttachment } from '@moonshot-ai/app-client/client';
import { buildPromptContent, buildPromptMetadata, buildSkillArgs, commandArgumentText } from '@moonshot-ai/app-client/lib';
import { useWarningActions } from '@moonshot-ai/app-client/composables';
import { projectsStore, warningsStore } from '@moonshot-ai/app-client/stores';
import type { ComposerDocumentSnapshot } from '@moonshot-ai/app-composer/model';
import type { AttachmentEntry } from '@moonshot-ai/app-composer/features/attachment';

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
  const store = projectsStore();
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
      await store.compactThread(sessionId, options.threadId(), instruction);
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
    const args = buildSkillArgs(skillCommandArgs(cmd, name, restoreText), snapshot);
    const prompt = { text: '', attachments, snapshot };
    options.onSent();
    try {
      await store.activateThreadSkill(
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
      await store.removeQueuedThreadPrompt(sessionId, options.threadId(), pending.promptId);
    } catch (error) {
      if (isDaemonApiError(error) && error.code === PROMPT_NOT_FOUND) return;
      pushOperationFailure('cancelScheduledCompaction', error, { sessionId });
    }
  }

  return { run, cancelScheduled };
}
