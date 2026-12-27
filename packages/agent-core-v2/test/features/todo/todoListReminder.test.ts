import { describe, expect, it } from 'vitest';

import type { Message } from '@moonshot-ai/core/llm/message';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import { type TodoItem } from '#/features/todo/todoItem';
import { todoListWriteStatsBefore } from '#/features/todo/todoListReminder';

function assistantMessage(): Message {
  return {
    role: 'assistant',
    content: [{ type: 'text', text: 'working' }],
    toolCalls: [],
  };
}

function assistantSteps(count: number): Message[] {
  return Array.from({ length: count }, () => assistantMessage());
}

function todoListWrite(todos: readonly TodoItem[], id = 'call_todo_write'): Message {
  return {
    role: 'assistant',
    content: [],
    toolCalls: [
      {
        type: 'function',
        id,
        name: 'TodoList',
        arguments: JSON.stringify({ todos }),
      },
    ],
  };
}

function priorTodoReminder(): Message {
  return {
    role: 'user',
    content: [{ type: 'text', text: '<system-reminder>\nPrior todo reminder\n</system-reminder>' }],
    attributes: { origin: { kind: 'injection', variant: 'todo_list_reminder' } as PromptOrigin },
  };
}

describe('todoListWriteStatsBefore', () => {
  const todos: TodoItem[] = [{ title: 'Read code', status: 'in_progress' }];

  it('counts the steps since the previous write and notices a reminder in between', () => {
    const history = [
      todoListWrite(todos, 'call_first'),
      ...assistantSteps(2),
      priorTodoReminder(),
      ...assistantSteps(1),
      todoListWrite(todos, 'call_second'),
    ];

    expect(todoListWriteStatsBefore(history, 'call_second')).toEqual({
      stepsSinceLastWrite: 3,
      remindedSinceLastWrite: true,
    });
  });

  it('ignores a reminder that came before the previous write', () => {
    const history = [
      priorTodoReminder(),
      todoListWrite(todos, 'call_first'),
      ...assistantSteps(1),
      todoListWrite(todos, 'call_second'),
    ];

    expect(todoListWriteStatsBefore(history, 'call_second')).toEqual({
      stepsSinceLastWrite: 1,
      remindedSinceLastWrite: false,
    });
  });

  it('omits the step count when no earlier write is in context', () => {
    const history = [...assistantSteps(2), todoListWrite(todos, 'call_first')];

    expect(todoListWriteStatsBefore(history, 'call_first')).toEqual({
      remindedSinceLastWrite: false,
    });
  });
});
