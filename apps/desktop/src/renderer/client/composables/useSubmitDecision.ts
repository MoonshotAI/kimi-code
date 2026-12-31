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
}: SubmitDecisionDeps) {
  function attachmentsBlocked(): boolean {
    return pillGate.value.uploading || pillGate.value.errored || pillGate.value.missing;
  }

  function commandContext() {
    return { skillMentions: editor()?.getSkillMentions() ?? [], ...context() };
  }

  function currentSubmitDecision(overrideText?: string): SubmitDecision {
    if (submitDisabled()) return { kind: 'noop' };
    const trimmed = (overrideText ?? text.value).trim();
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

  function pluginModeRemainder(raw: string): string | null {
    const matched = findPluginSlashCommand(raw) as { readonly modeKey?: unknown } | undefined;
    if (matched === undefined || typeof matched.modeKey !== 'string') return null;
    const tokenMatch = /^\/\S+(?:\s+([\s\S]*))?$/.exec(raw);
    if (!tokenMatch) return null;
    const remainder = (tokenMatch[1] ?? '').trim();
    return removeAttachmentLinks(remainder).trim() === '' ? null : remainder;
  }

  const canSend = computed(() => {
    if (submitDisabled()) return false;
    const trimmed = text.value.trim();
    const modeRemainder = !isSideChat() ? pluginModeRemainder(trimmed) : null;
    if (!isSideChat() && modeRemainder === null && findPluginSlashCommand(trimmed) !== undefined) {
      return true;
    }
    const effectiveTrimmed = modeRemainder ?? trimmed;
    if (sessionBlocked()) {
      const decision = currentSubmitDecision(effectiveTrimmed);
      return decision.kind !== 'noop' && !isBlockedByProjectTrust(decision);
    }
    const assembly = submitAssembly();
    const blocked = attachmentsBlocked();
    if (isSideChat()) return (trimmed !== '' || assembly.promptAttachments.length > 0) && !blocked;
    return decideSubmitKind({
      text: effectiveTrimmed,
      blocked,
      assembly,
      ...commandContext(),
    }).kind !== 'noop';
  });

  return { currentSubmitDecision, isBlockedByProjectTrust, canSend };
}
