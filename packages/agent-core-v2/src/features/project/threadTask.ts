import type { ContextMessage } from '#/agent/contextMemory/types';

import type { ProjectThreadRecord } from './projectTypes';

export const THREAD_ROLE_REMOVED = 'Your role was removed. Work without a special role from now on.';

const ROLE_STATEMENT = new RegExp(`<thread_role>\\n([\\s\\S]*?)\\n</thread_role>|${THREAD_ROLE_REMOVED.replaceAll('.', '\\.')}`, 'g');

export function threadRoleBlock(rolePrompt: string): string {
  return `<thread_role>\n${rolePrompt}\n</thread_role>`;
}

/** What a thread was told to do and to be, as far as its conversation no longer says it in full. */
export function missingThreadTask(
  thread: Pick<ProjectThreadRecord, 'title' | 'brief' | 'rolePrompt'>,
  history: readonly ContextMessage[],
): string | undefined {
  const told = history
    .filter((message) => message.role === 'user')
    .map((message) => message.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n'))
    .join('\n\n');
  const parts: string[] = [];
  if (!told.includes(thread.brief)) {
    parts.push(`Your task, as it was given to you:\n<thread_task>\n# ${thread.title}\n\n${thread.brief}\n</thread_task>`);
  }
  const role = thread.rolePrompt;
  const lastStatement = [...told.matchAll(ROLE_STATEMENT)].at(-1);
  const knownRole = lastStatement?.[1];
  if (role !== undefined && knownRole !== role) {
    parts.push(`Your role:\n${threadRoleBlock(role)}`);
  }
  if (role === undefined && knownRole !== undefined) parts.push(THREAD_ROLE_REMOVED);
  if (parts.length === 0) return undefined;
  return ['Earlier messages were summarized. This still applies in full; later messages may add to it.', ...parts].join('\n\n');
}
