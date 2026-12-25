import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';

import type { ProjectMergeResult } from '../projectWorktrees';
import type { SendProjectMessageInput } from '../sessionMessaging';

const MAX_FILES = 20;

export function fileList(files: readonly string[]): string {
  const more = files.length - MAX_FILES;
  return `${files.slice(0, MAX_FILES).join(', ')}${more > 0 ? ` and ${String(more)} more` : ''}`;
}

const AFTERWARDS =
  'Then end your turn. The app adds your work by itself, as the user approved; do not add it yourself and do not touch the main folder. If anything besides the conflict had to change, say so in your report: the user is asked again then.';

function toThread(threadId: string, summary: string, paragraphs: readonly string[]): SendProjectMessageInput {
  return {
    fromAgentId: MAIN_AGENT_ID,
    to: threadId,
    summary,
    content: paragraphs.join('\n\n'),
    delivery: 'turn',
    isSystemFallback: true,
  };
}

export function conflictMessage(
  threadId: string,
  target: string,
  conflictFiles: readonly string[],
): SendProjectMessageInput {
  return toThread(threadId, `Resolve merge conflicts with ${target}`, [
    `The user wants your work in ${target}. Merging ${target} into your branch gave conflicts, and that merge is still in progress in your worktree.`,
    ...(conflictFiles.length === 0 ? [] : [`Files with conflicts:\n${conflictFiles.map((file) => `- ${file}`).join('\n')}`]),
    'Resolve them so that both sides keep working, run the checks that matter, then finish the merge with "git add" and "git commit", as one merge commit. Change only what the conflict needs, do not start other work, and do not abort the merge.',
    AFTERWARDS,
  ]);
}

export function unfinishedMergeMessage(threadId: string, target: string, left: readonly string[]): SendProjectMessageInput {
  return toThread(threadId, `Finish the merge with ${target}`, [
    `The merge of ${target} into your branch is not finished yet${left.length === 0 ? '' : `. Not committed: ${fileList(left)}`}.`,
    'Go on with it: resolve what is left so that both sides keep working, and finish it with "git add" and "git commit". If you need an answer for that, ask.',
    AFTERWARDS,
  ]);
}

/** What the coordinator reads with the report of the thread. */
export const MERGE_NEWS = {
  merged: ({ targetBranch = '', targetBefore = '' }: ProjectMergeResult, conflictFiles: readonly string[]): string =>
    `The app then added this work to ${targetBranch} on this computer, as the user had approved. It was not pushed. Both versions came together in: ${fileList(conflictFiles)}. Tell the user that it is added and what was brought together; there is nothing left to ask. (${targetBranch} was at ${targetBefore} before.)`,
  otherWork: (target: string, files: readonly string[]): string =>
    `This work was NOT added to ${target}: besides solving the conflict, the thread did other work after the user approved${files.length === 0 ? '' : ` (${fileList(files)})`}. The approval has ended. Say what else changed and ask the user again.`,
  gaveUp: (target: string): string =>
    `This work was NOT added to ${target}: the thread was asked twice and the conflict is not solved. The approval has ended. Tell the user, and ask what should happen.`,
  blocked: (target: string, { error = '' }: ProjectMergeResult): string =>
    `The conflict is solved, but this work was NOT added to ${target}: ${error} The approval has ended. Tell the user, and ask what should happen.`,
  stopped:
    'The user had approved adding its work on this computer, but it was stopped before the conflict was solved. That approval has ended.',
} as const;
