import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { IAgentTodoService } from '#/features/todo/todoService';
import { TODO_LIST_TOOL_NAME, type TodoItem } from '#/features/todo/todoItem';
import {
  ITodoListTool,
  TodoListInputSchema,
} from '#/features/todo/tools/todo-list/todo-list';
import { executeTool, prepareNativeTool, toolResultText } from '../../../tools/fixtures/execute-tool';

import { recordingTelemetry, type TelemetryRecord } from '../../../app/telemetry/stubs';
import { createTestAgent, type TestAgentContext } from '../../../harness';

const signal = new AbortController().signal;

function paragraphs(output: string): string[] {
  return output.split('\n\n');
}

describe('TodoListTool', () => {
  let ctx: TestAgentContext;
  let telemetry: TelemetryRecord[];

  beforeEach(async () => {
    telemetry = [];
    ctx = createTestAgent({ telemetry: recordingTelemetry(telemetry) });
    await ctx.restorePersisted();
  });

  afterEach(async () => {
    await ctx.dispose();
  });

  async function seed(todos: readonly TodoItem[]): Promise<void> {
    await ctx.get(IAgentTodoService).replace(todos);
  }

  function todos(): readonly TodoItem[] {
    return ctx.get(IAgentTodoService).get();
  }

  it('has name, description, and parameters from the current schema', () => {
    const tool = ctx.get(ITodoListTool);

    expect(TODO_LIST_TOOL_NAME).toBe('TodoList');
    expect(tool.name).toBe(TODO_LIST_TOOL_NAME);
    expect(tool.description.length).toBeGreaterThan(0);
    expect(TodoListInputSchema.safeParse({}).success).toBe(true);
    expect(
      TodoListInputSchema.safeParse({ todos: [{ title: 'x', status: 'wip' }] }).success,
    ).toBe(false);
    expect(tool.parameters).toMatchObject({
      type: 'object',
      additionalProperties: false,
      properties: {
        todos: { type: 'array' },
      },
    });
  });

  it('query mode renders the current list without mutating it', async () => {
    await seed([{ title: 'existing', status: 'in_progress' }]);
    const tool = ctx.get(ITodoListTool);

    const result = await executeTool(tool, {
      turnId: 1,
      toolCallId: 'call_1',
      args: {},
      signal,
    });

    expect(result.outcome).toEqual({ type: 'success' });
    const output = toolResultText(result);
    expect(output).toContain('Current todo list');
    expect(output).toContain('[in_progress] existing');
    expect(todos()).toEqual([{ title: 'existing', status: 'in_progress' }]);
  });

  it('write mode replaces the list and defensively copies todos', async () => {
    const tool = ctx.get(ITodoListTool);
    const input: TodoItem[] = [
      { title: 'first', status: 'pending' },
      { title: 'second', status: 'in_progress' },
    ];

    const result = await executeTool(tool, {
      turnId: 1,
      toolCallId: 'call_1',
      args: { todos: input },
      signal,
    });
    input[0] = { title: 'leaked', status: 'done' };

    expect(result.outcome).toEqual({ type: 'success' });
    const output = toolResultText(result);
    expect(output).toContain('Todo list updated');
    expect(output).toContain('[pending] first');
    expect(output).toContain('[in_progress] second');
    expect(todos()).toEqual([
      { title: 'first', status: 'pending' },
      { title: 'second', status: 'in_progress' },
    ]);
  });

  it('follows the written list with a next step that names the item in progress', async () => {
    const tool = ctx.get(ITodoListTool);
    const write = async (callId: string, list: TodoItem[]) =>
      toolResultText(await executeTool(tool, { turnId: 1, toolCallId: callId, args: { todos: list }, signal }));

    const midway = await write('call_1', [
      { title: 'parse config', status: 'in_progress' },
      { title: 'update callers', status: 'pending' },
    ]);
    const lastItem = await write('call_2', [
      { title: 'parse config', status: 'done' },
      { title: 'update callers', status: 'in_progress' },
    ]);
    const nothingStarted = await write('call_3', [
      { title: 'parse config', status: 'done' },
      { title: 'update callers', status: 'pending' },
    ]);
    const finished = await write('call_4', [
      { title: 'parse config', status: 'done' },
      { title: 'update callers', status: 'done' },
    ]);

    expect(paragraphs(midway)).toHaveLength(2);
    expect(paragraphs(midway)[1]).toContain('"parse config"');
    expect(paragraphs(lastItem)).toHaveLength(2);
    expect(paragraphs(lastItem)[1]).toContain('"update callers"');
    expect(paragraphs(lastItem)[1]).not.toBe(paragraphs(midway)[1]);
    expect(paragraphs(nothingStarted)).toHaveLength(2);
    expect(paragraphs(finished)).toHaveLength(1);
  });

  it('tracks each write with the resulting open item count', async () => {
    const tool = ctx.get(ITodoListTool);

    await executeTool(tool, {
      turnId: 3,
      toolCallId: 'call_1',
      args: {
        todos: [
          { title: 'parse config', status: 'done' },
          { title: 'update callers', status: 'in_progress' },
        ],
      },
      signal,
    });

    expect(telemetry.filter((record) => record.event === 'todo_list_written')).toEqual([
      {
        event: 'todo_list_written',
        properties: expect.objectContaining({
          turn_id: 3,
          item_count: 2,
          open_count: 1,
          after_reminder: false,
        }),
      },
    ]);
  });

  it('renders a done todo with a marker matching the status enum value', async () => {
    await seed([{ title: 'shipped', status: 'done' }]);
    const tool = ctx.get(ITodoListTool);

    const result = await executeTool(tool, {
      turnId: 1,
      toolCallId: 'call_1',
      args: {},
      signal,
    });

    expect(result.outcome).toEqual({ type: 'success' });
    const output = toolResultText(result);
    expect(output).toContain('[done] shipped');
    expect(output).not.toContain('[completed]');
  });

  it('clear mode empties the list without adding the progress-tracking reminder', async () => {
    await seed([{ title: 'x', status: 'pending' }]);
    const tool = ctx.get(ITodoListTool);

    const result = await executeTool(tool, {
      turnId: 1,
      toolCallId: 'call_1',
      args: { todos: [] },
      signal,
    });

    expect(result.outcome).toEqual({ type: 'success' });
    expect(toolResultText(result)).toBe('Todo list cleared.');
    expect(todos()).toEqual([]);
  });

  it('prepare description reflects the mode', async () => {
    const tool = ctx.get(ITodoListTool);
    const readPreparation = await prepareNativeTool(tool, {});
    const clearPreparation = await prepareNativeTool(tool, { todos: [] });
    const updatePreparation = await prepareNativeTool(tool, {
      todos: [{ title: 'x', status: 'pending' }],
    });

    if (
      readPreparation?.type !== 'execute' ||
      clearPreparation?.type !== 'execute' ||
      updatePreparation?.type !== 'execute'
    ) {
      throw new TypeError('expected executable preparations');
    }
    expect(readPreparation.prepared.description).toBe('Reading todo list');
    expect(clearPreparation.prepared.description).toBe('Clearing todo list');
    expect(updatePreparation.prepared.description).toBe('Updating todo list');
  });
});
