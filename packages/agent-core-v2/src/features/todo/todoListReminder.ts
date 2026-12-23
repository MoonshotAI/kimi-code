import type { ContextMessage } from '#/agent/contextMemory/types';

import { TODO_LIST_TOOL_NAME } from './todoItem';

export const TODO_LIST_REMINDER_VARIANT = 'todo_list_reminder';

export interface TodoListWriteStats {
  readonly stepsSinceLastWrite?: number;
  readonly remindedSinceLastWrite: boolean;
}

export function todoListWriteStatsBefore(
  history: readonly ContextMessage[],
  toolCallId: string,
): TodoListWriteStats {
  const end = history.findLastIndex(
    (message) =>
      message.role === 'assistant' && message.toolCalls.some((call) => call.id === toolCallId),
  );
  let steps = 0;
  let reminded = false;
  for (let i = (end === -1 ? history.length : end) - 1; i >= 0; i -= 1) {
    const message = history[i];
    if (message === undefined) continue;

    if (message.role === 'assistant') {
      if (hasTodoListWrite(message)) {
        return { stepsSinceLastWrite: steps, remindedSinceLastWrite: reminded };
      }
      steps += 1;
      continue;
    }

    if (isTodoListReminder(message)) reminded = true;
  }
  return { remindedSinceLastWrite: reminded };
}

function hasTodoListWrite(message: ContextMessage): boolean {
  if (message.role !== 'assistant') return false;
  return message.toolCalls.some((toolCall) => {
    if (toolCall.name !== TODO_LIST_TOOL_NAME) return false;
    if (typeof toolCall.arguments !== 'string') return false;

    try {
      const args = JSON.parse(toolCall.arguments) as { todos?: unknown };
      return Array.isArray(args.todos);
    } catch {
      return false;
    }
  });
}

function isTodoListReminder(message: ContextMessage): boolean {
  return (
    message.origin?.kind === 'injection' &&
    message.origin.variant === TODO_LIST_REMINDER_VARIANT
  );
}
