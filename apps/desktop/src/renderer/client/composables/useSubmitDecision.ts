import { computed, type Ref } from 'vue';
import { removeAttachmentLinks, stripAttachmentLinks } from '../../editor/model';
import type { ComposerEditorApi } from '../../editor/runtime';
import {
  commandNeedsProjectTrust,
  decideComposerSubmit,
  decideSubmitKind,
  isSessionBoundSubmit,
  rewriteInlineLinksForSubmit,
  type SubmitDecision,
  type SubmitKindInput,
} from '../lib';
import type { useComposerAttachments } from './useComposerAttachments';

type AttachmentSubmitParts = Pick<ReturnType<typeof useComposerAttachments>, 'pillGate' | 'submitAssembly' | 'rewriteForSubmit'>;

export interface SubmitDecisionDeps extends AttachmentSubmitParts {
  text: Ref<string>;
  editor: () => ComposerEditorApi | null;
  isSideChat: () => boolean;
  submitDisabled: () => boolean;
  sessionBlocked: () => boolean;
  context: () => Omit<SubmitKindInput, 'text' | 'blocked' | 'assembly' | 'skillMentions'>;
  findPluginSlashCommand: (command: string) => unknown;
  hasStagedAttachments: () => boolean;
}

export function useSubmitDecision({
  text,
  editor,
  isSideChat,
  submitDisabled,
  sessionBlocked,
  context,
  findPluginSlashCommand,
  pillGate,
  submitAssembly,
  rewriteForSubmit,
  hasStagedAttachments,
}: SubmitDecisionDeps) {
  function attachmentsBlocked(): boolean {
    return pillGate.value.uploading || pillGate.value.errored || pillGate.value.missing;
  }

  function commandContext() {
    return { skillMentions: editor()?.getSkillMentions() ?? [], ...context() };
  }

  function currentSubmitDecision(): SubmitDecision {
    if (submitDisabled()) return { kind: 'noop' };
    const trimmed = text.value.trim();
    const assembly = submitAssembly();
    if (isSideChat()) {
      if (!trimmed && assembly.promptAttachments.length === 0) return { kind: 'noop' };
      if (attachmentsBlocked()) return { kind: 'noop' };
      const rewritten = rewriteForSubmit(trimmed, assembly);
      const historyText = trimmed !== '' && removeAttachmentLinks(trimmed).trim() === '' ? '' : stripAttachmentLinks(rewritten);
      return { kind: 'submit', text: rewriteInlineLinksForSubmit(rewritten).trim(), restoreText: trimmed, editText: rewritten, attachments: assembly.promptAttachments, historyText };
    }
    return decideComposerSubmit({
      text: trimmed,
      rewritten: rewriteForSubmit(trimmed, assembly),
      blocked: attachmentsBlocked(),
      assembly,
      ...commandContext(),
    });
  }

  function isBlockedByProjectTrust(decision: SubmitDecision): boolean {
    return sessionBlocked() &&
      (isSessionBoundSubmit(decision) ||
        (decision.kind === 'builtin-command' && commandNeedsProjectTrust(decision.cmd)));
  }

  const canSend = computed(() => {
    if (submitDisabled()) return false;
    const trimmed = text.value.trim();
    if (!isSideChat() && findPluginSlashCommand(trimmed) !== undefined) {
      return true;
    }
    if (sessionBlocked()) {
      const decision = currentSubmitDecision();
      return decision.kind !== 'noop' && !isBlockedByProjectTrust(decision);
    }
    const assembly = submitAssembly();
    if (attachmentsBlocked() && (trimmed !== '' || hasStagedAttachments())) return true;
    if (isSideChat()) return trimmed !== '' || assembly.promptAttachments.length > 0;
    return decideSubmitKind({
      text: trimmed,
      blocked: false,
      assembly,
      ...commandContext(),
    }).kind !== 'noop';
  });

  return { currentSubmitDecision, isBlockedByProjectTrust, canSend };
}
