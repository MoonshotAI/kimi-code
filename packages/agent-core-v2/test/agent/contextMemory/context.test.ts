import {
  TOOL_LIFECYCLE_PART_KIND,
  type Message,
  type ToolCall,
  type ToolDescription,
} from '@moonshot-ai/core/llm/message';
import { skillActivationPart } from '@moonshot-ai/core/llm/origin';
import { appendContext } from './stubs';
import { say } from '@moonshot-ai/testkit/model';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  estimateMessageTokens,
  estimateMessagesTokens as estimateTokensForMessages,
  estimateTextTokens as estimateTokens,
} from '@moonshot-ai/core/llm/context-usage';
import { grandTotal } from '@moonshot-ai/core/llm/usage';
import { buildImageCompressionCaption } from '#/agent/media/image-compress';
import {
  buildCompactionSummaryText,
  buildContextCompactionShape,
  COMPACT_USER_MESSAGE_HEAD_TOKENS,
  COMPACT_USER_MESSAGE_MAX_TOKENS,
  COMPACTION_ELISION_VARIANT,
  COMPACTION_SUFFIX_ELISION_VARIANT,
  createCompactionContinuationMessage,
  createCompactionSummaryMessage,
  HEAD_TAIL_RETENTION_STRATEGY_ID,
  HEAD_TAIL_V1_RETENTION_STRATEGY_ID,
  MAX_PRESERVED_TAIL_SUMMARY_RESERVE_TOKENS,
  planCompactionCut,
  POST_COMPACT_PRESERVED_TAIL_NOTE,
  selectCompactionUserMessages,
  truncatePendingUserMessage,
  type CompactionRetentionInput,
  type CompactionRetentionStrategy,
  type TokenEstimate,
} from '#/agent/contextMemory/compactionHandoff';
import { ErrorCodes, isError2 } from '#/errors';
import { userPromptSubmitHookPart } from '#/agent/contextMemory/hookParts';
import {
  applyContextCompactionRecord,
  readContextCompactionShapeInput,
} from '#/agent/contextMemory/contextOps';
import { type ContextMessage } from '#/agent/contextMemory/types';
import {
  closeTrailingOpenToolExchange,
  INHERITED_IN_FLIGHT_TOOL_OUTPUT,
} from '#/agent/contextMemory/openToolExchange';
import { IWireService } from '#/wire/wire';
import { IAgentLoopService } from '#/index';

import { createTestAgent, lastModelInput, useTestkitModel, type TestAgentContext } from '../../harness';

describe('Agent context', () => {
  let ctx: TestAgentContext;
  let context: IAgentLoopService;
  let tokenCounting: TestAgentContext['tokenCounting'];
  let profile: IAgentLoopService;
  let wire: IWireService;

  const model = useTestkitModel();

  beforeEach(async () => {
    ctx = createTestAgent({ model: model() });
    await ctx.open();
    context = ctx.get(IAgentLoopService);
    tokenCounting = ctx.tokenCounting;
    profile = ctx.get(IAgentLoopService);
    wire = ctx.get(IWireService);
    await ctx.restorePersisted();
  });

  afterEach(async () => {
    try {
      await ctx.expectResumeMatches();
    } finally {
      await ctx.dispose();
    }
  });

  it('stores prompt origins without leaking them to LLM projection', () => {
    ctx.appendUserMessage([{ type: 'text', text: 'hello' }]);
    ctx.appendSystemReminder('Remember this.', { kind: 'injection', variant: 'host' });
    appendContext(context,
      {
        role: 'assistant',
        content: [],
        toolCalls: [{ type: 'function', id: 'call_origin', name: 'Run', arguments: '{}' }],
      },
    );
    appendContext(context,
      {
        role: 'tool',
        content: [{ type: 'text', text: 'tool output' }],
        toolCallId: 'call_origin',
      },
    );

    expect(context.history().map(({ role, origin }) => ({ role, origin }))).toEqual([
      { role: 'user', origin: { kind: 'user' } },
      { role: 'user', origin: { kind: 'injection', variant: 'host' } },
      { role: 'assistant', origin: undefined },
      { role: 'tool', origin: undefined },
    ]);
    expect(ctx.project().some((message) => 'origin' in message)).toBe(false);
  });

  it('renders tool error and empty-output status as model-visible text', () => {
    appendContext(context,
      {
        role: 'assistant',
        content: [],
        toolCalls: [
          { type: 'function', id: 'call_error', name: 'Run', arguments: '{}' },
          { type: 'function', id: 'call_empty', name: 'Run', arguments: '{}' },
        ],
      },
    );
    appendContext(context,
      {
        role: 'tool',
        content: [
          {
            type: 'text',
            text: '<system>ERROR: Tool execution failed.</system>\npermission denied',
          },
        ],
        toolCallId: 'call_error',
      },
    );
    appendContext(context,
      {
        role: 'tool',
        content: [{ type: 'text', text: '<system>Tool output is empty.</system>' }],
        toolCallId: 'call_empty',
      },
    );

    expect(ctx.project()).toMatchObject([
      { role: 'assistant', toolCalls: [{ id: 'call_error' }, { id: 'call_empty' }] },
      {
        role: 'tool',
        content: [
          {
            type: 'text',
            text: '<system>ERROR: Tool execution failed.</system>\npermission denied',
          },
        ],
        toolCallId: 'call_error',
      },
      {
        role: 'tool',
        content: [{ type: 'text', text: '<system>Tool output is empty.</system>' }],
        toolCallId: 'call_empty',
      },
    ]);
  });

  it('drops empty text parts only in LLM projection', () => {
    const history: ContextMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: '' },
          { type: 'text', text: 'Run the tool' },
        ],
      },
      {
        role: 'assistant',
        content: [{ type: 'text', text: '' }],
        toolCalls: [],
      },
      {
        role: 'assistant',
        content: [{ type: 'text', text: '' }],
        toolCalls: [{ type: 'function', id: 'call_empty', name: 'empty', arguments: '{}' }],
      },
      {
        role: 'tool',
        content: [{ type: 'text', text: 'done' }],
        toolCallId: 'call_empty',
      },
      {
        role: 'assistant',
        content: [{ type: 'think', think: '', encrypted: 'enc_empty_thinking' }],
        toolCalls: [],
      },
      {
        role: 'user',
        content: [{ type: 'text', text: '   ' }],
      },
    ];

    expect(ctx.project(history)).toEqual([
      {
        role: 'user',
        content: [{ type: 'text', text: 'Run the tool' }],
      },
      {
        role: 'assistant',
        content: [],
        toolCalls: [{ type: 'function', id: 'call_empty', name: 'empty', arguments: '{}' }],
      },
      {
        role: 'tool',
        content: [{ type: 'text', text: 'done' }],
        toolCallId: 'call_empty',
      },
      {
        role: 'assistant',
        content: [{ type: 'think', think: '', encrypted: 'enc_empty_thinking' }],
        toolCalls: [],
      },
    ]);
    expect(history[0]?.content).toEqual([
      { type: 'text', text: '' },
      { type: 'text', text: 'Run the tool' },
    ]);
    expect(history[1]?.content).toEqual([{ type: 'text', text: '' }]);
  });

  it('renders tool result messages left empty by LLM projection cleanup as empty output', () => {
    const history: ContextMessage[] = [
      {
        role: 'assistant',
        content: [],
        toolCalls: [{ type: 'function', id: 'call_empty', name: 'empty', arguments: '{}' }],
      },
      {
        role: 'tool',
        content: [{ type: 'text', text: '' }],
        toolCallId: 'call_empty',
      },
    ];

    expect(ctx.project(history)).toEqual([
      {
        role: 'assistant',
        content: [],
        toolCalls: [{ type: 'function', id: 'call_empty', name: 'empty', arguments: '{}' }],
      },
      {
        role: 'tool',
        content: [{ type: 'text', text: '<system>Tool output is empty.</system>' }],
        toolCallId: 'call_empty',
      },
    ]);
  });

  it('projects hook result messages into LLM projection', async () => {
    ctx.appendUserMessage([{ type: 'text', text: 'hooked input' }]);
    appendContext(context,
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: '<hook_result hook_event="UserPromptSubmit">\nhook response\n</hook_result>',
          },
        ],
        origin: { kind: 'hook_result', event: 'UserPromptSubmit' },
      },
    );
    appendContext(context,
      {
        role: 'assistant',
        content: [
          {
            type: 'text',
            text: '<hook_result hook_event="UserPromptSubmit">\nblocked reason\n</hook_result>',
          },
        ],
        toolCalls: [],
        origin: { kind: 'hook_result', event: 'UserPromptSubmit', blocked: true },
      },
    );
    appendContext(context,
      {
        role: 'user',
        content: [{ type: 'text', text: 'continue from stop hook' }],
        origin: { kind: 'hook_result', event: 'Stop' },
      },
    );

    expect(context.history()).toHaveLength(4);
    expect(ctx.project()).toEqual([
      {
        role: 'user',
        content: [{ type: 'text', text: 'hooked input' }],
      },
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: '<hook_result hook_event="UserPromptSubmit">\nhook response\n</hook_result>',
          },
        ],
      },
      {
        role: 'assistant',
        content: [
          {
            type: 'text',
            text: '<hook_result hook_event="UserPromptSubmit">\nblocked reason\n</hook_result>',
          },
        ],
        toolCalls: [],
      },
      {
        role: 'user',
        content: [{ type: 'text', text: 'continue from stop hook' }],
      },
    ]);
  });

  it('projects blocked UserPromptSubmit prompts into LLM projection', async () => {
    ctx.appendUserMessage([{ type: 'text', text: 'blocked prompt' }]);
    appendContext(context,
      {
        role: 'assistant',
        content: [
          {
            type: 'text',
            text: '<hook_result hook_event="UserPromptSubmit">\nblocked reason\n</hook_result>',
          },
        ],
        toolCalls: [],
        origin: { kind: 'hook_result', event: 'UserPromptSubmit', blocked: true },
      },
    );
    ctx.appendUserMessage([{ type: 'text', text: 'safe followup' }]);

    expect(context.history()).toHaveLength(3);
    expect(ctx.project()).toEqual([
      {
        role: 'user',
        content: [{ type: 'text', text: 'blocked prompt' }],
      },
      {
        role: 'assistant',
        content: [
          {
            type: 'text',
            text: '<hook_result hook_event="UserPromptSubmit">\nblocked reason\n</hook_result>',
          },
        ],
        toolCalls: [],
      },
      {
        role: 'user',
        content: [{ type: 'text', text: 'safe followup' }],
      },
    ]);
  });

  it('projects user, assistant, tool call, and tool result records into LLM history', async () => {
    profile.update({ activeToolNames: [] });
    ctx.appendAssistantText(1, 'earlier assistant');
    ctx.appendToolExchange();

    model().script(say('done'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'continue' }] });

    await ctx.untilTurnEnd();
    expect(lastModelInput(model())).toMatchInlineSnapshot(`
      system: <system-prompt>
      tools: Agent, AgentSwarm, AskUserQuestion, Bash, CreateGoal, CronCreate, CronDelete, CronList, Edit, ExitPlanMode, FetchURL, GetGoal, Glob, Grep, Read, SetGoalBudget, Skill, TaskList, TaskOutput, TaskStop, TodoList, UpdateGoal, Write
      messages:
        user: text "user before step 1"
        assistant: text "earlier assistant"
        user: text "lookup something"
        assistant: text "I will call Lookup."  calls call_lookup:Lookup { "query": "moon" }
        tool[call_lookup]: text "lookup result"
        user: text "continue"
    `);
  });

  it('keeps reminder history separate from real user prompts', async () => {
    profile.update({ activeToolNames: [] });
    ctx.appendSystemReminder('Remember the previous environment.', {
      kind: 'injection',
      variant: 'environment_binding',
    });
    ctx.appendSystemReminder('Remember the current environment.', {
      kind: 'injection',
      variant: 'environment_binding',
    });

    model().script(say('noted'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Real user prompt' }] });

    await ctx.untilTurnEnd();
    expect(lastModelInput(model())).toMatchInlineSnapshot(`
      system: <system-prompt>
      tools: Agent, AgentSwarm, AskUserQuestion, Bash, CreateGoal, CronCreate, CronDelete, CronList, Edit, ExitPlanMode, FetchURL, GetGoal, Glob, Grep, Read, SetGoalBudget, Skill, TaskList, TaskOutput, TaskStop, TodoList, UpdateGoal, Write
      messages:
        user: text "<system-reminder>\\nRemember the previous environment.\\n</system-reminder>"
        user: text "<system-reminder>\\nRemember the current environment.\\n</system-reminder>"
        user: text "Real user prompt"
    `);
  });

  it('defers system reminders until pending tool results are recorded and resumed', async () => {
    ctx.appendUserMessage([{ type: 'text', text: 'load a skill' }]);
    appendContext(context,
      {
        role: 'assistant',
        content: [],
        toolCalls: [
          { type: 'function', id: 'call_write', name: 'Write', arguments: '{}' },
          { type: 'function', id: 'call_skill', name: 'Skill', arguments: '{}' },
        ],
      },
    );
    appendContext(context,
      {
        role: 'user',
        content: [{ type: 'text', text: '<system-reminder>\nskill body\n</system-reminder>' }],
        origin: {
          kind: 'skill_activation',
          activationId: 'act_skill',
          skillName: 'demo',
          trigger: 'model-tool',
        },
      },
    );

    expect(context.history().map((message) => message.role)).toEqual(['user', 'assistant', 'user']);
    expect(ctx.project().map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'tool',
      'user',
    ]);

    appendContext(context,
      {
        role: 'tool',
        content: [{ type: 'text', text: 'wrote file' }],
        toolCallId: 'call_write',
      },
    );
    expect(ctx.project().map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'tool',
      'user',
    ]);

    appendContext(context,
      {
        role: 'tool',
        content: [{ type: 'text', text: 'skill loaded' }],
        toolCallId: 'call_skill',
      },
    );

    expect(ctx.project().map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'tool',
      'user',
    ]);
    expect(ctx.project()[4]?.content).toEqual([
      { type: 'text', text: '<system-reminder>\nskill body\n</system-reminder>' },
    ]);
  });

  it('clears context before the next LLM request', async () => {
    profile.update({ activeToolNames: [] });
    ctx.appendUserMessage([{ type: 'text', text: 'stale user message' }]);
    const dispatched = vi.spyOn(ctx.dispatcher, 'dispatch');
    try {
      await ctx.rpc.clearContext({});
      expect(context.history()).toEqual([]);
      expect(tokenCounting.get()).toMatchObject({ size: 0, measured: 0 });
      expect(dispatched.mock.calls.map(([event]) => event.type)).toEqual([
        'context.clear',
        'agent.status.updated',
        'context.spliced',
      ]);
    } finally {
      dispatched.mockRestore();
    }
    await ctx.expectResumeMatches();

    model().script(say('fresh'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'fresh prompt' }] });

    await ctx.untilTurnEnd();
    expect(lastModelInput(model())).toMatchInlineSnapshot(`
      system: <system-prompt>
      tools: Agent, AgentSwarm, AskUserQuestion, Bash, CreateGoal, CronCreate, CronDelete, CronList, Edit, ExitPlanMode, FetchURL, GetGoal, Glob, Grep, Read, SetGoalBudget, Skill, TaskList, TaskOutput, TaskStop, TodoList, UpdateGoal, Write
      messages:
        user: text "fresh prompt"
    `);
  });

  it('includes new user messages as pending until the next usage update', () => {
    ctx.appendAssistantTextWithUsage(1, 'previous answer', 1_000);
    expect(tokenCounting.get().measured).toBe(1_000);

    ctx.appendUserMessage([{ type: 'text', text: 'next user prompt'.repeat(20) }]);

    const pendingMessages = context.history().slice(-1);
    expect(tokenCounting.get().size).toBe(
      tokenCounting.get().measured + estimateTokensForMessages(pendingMessages),
    );
  });

  it('keeps tool results pending when step usage covers only through the assistant message', () => {
    ctx.appendUserMessage([{ type: 'text', text: 'lookup pending tokens' }]);
    appendContext(context,
      {
        role: 'assistant',
        content: [],
        toolCalls: [
          { type: 'function', id: 'call_pending_tokens', name: 'Lookup', arguments: '{}' },
        ],
        usage: {
          inputCacheRead: 0,
          inputCacheCreation: 0,
          inputOther: 1_280,
          output: 0,
        },
      },
    );
    appendContext(context,
      {
        role: 'tool',
        content: [{ type: 'text', text: 'large tool result '.repeat(50) }],
        toolCallId: 'call_pending_tokens',
      },
    );

    const pendingMessages = context.history().slice(-1);
    expect(tokenCounting.get().measured).toBe(1_280);
    expect(tokenCounting.get().size).toBe(
      1_280 + estimateTokensForMessages(pendingMessages),
    );
  });

  it('keeps zero-usage steps pending instead of zeroing tokenCount', () => {
    ctx.appendAssistantTextWithUsage(1, 'previous answer', 1_000);
    expect(tokenCounting.get().measured).toBe(1_000);

    ctx.appendUserMessage([{ type: 'text', text: 'next prompt' }]);

    expect(tokenCounting.get().measured).toBe(1_000);
    expect(tokenCounting.get().size).toBeGreaterThanOrEqual(
      tokenCounting.get().measured,
    );
  });

  it('get(start, end) returns the size of a context-message range', () => {
    ctx.appendAssistantTextWithUsage(1, 'previous answer', 1_000);
    expect(tokenCounting.get()).toEqual({ size: 1_000, measured: 1_000, estimated: 0 });

    ctx.appendUserMessage([{ type: 'text', text: 'pending one'.repeat(20) }]);
    ctx.appendUserMessage([{ type: 'text', text: 'pending two'.repeat(20) }]);

    const messages = context.history();
    const tailEstimate = estimateTokensForMessages(messages.slice(2));

    expect(tokenCounting.get()).toEqual({
      size: 1_000 + tailEstimate,
      measured: 1_000,
      estimated: tailEstimate,
    });

    const firstPending = estimateTokensForMessages(messages.slice(2, 3));
    expect(tokenCounting.get(2, 3)).toEqual({
      size: firstPending,
      measured: 0,
      estimated: firstPending,
    });

    expect(tokenCounting.get(0, 2)).toEqual({ size: 1_000, measured: 1_000, estimated: 0 });

    const prefixHead = estimateTokensForMessages(messages.slice(0, 1));
    expect(tokenCounting.get(0, 1)).toEqual({
      size: prefixHead,
      measured: prefixHead,
      estimated: 0,
    });

    const assistant = estimateTokensForMessages(messages.slice(1, 2));
    expect(tokenCounting.get(1, 3)).toEqual({
      size: assistant + firstPending,
      measured: assistant,
      estimated: firstPending,
    });

    expect(tokenCounting.get(-2)).toEqual({
      size: tailEstimate,
      measured: 0,
      estimated: tailEstimate,
    });
    expect(tokenCounting.get(0, -2)).toEqual({ size: 1_000, measured: 1_000, estimated: 0 });
    expect(tokenCounting.get(-3, -1)).toEqual({
      size: assistant + firstPending,
      measured: assistant,
      estimated: firstPending,
    });

    expect(tokenCounting.get(-1, -3)).toEqual({ size: 0, measured: 0, estimated: 0 });
  });

  it('resets the measured context size when the context is cleared', () => {
    ctx.appendAssistantTextWithUsage(1, 'answer', 1_000);
    expect(tokenCounting.get().measured).toBe(1_000);

    context.replaceHistory([], 'clear');

    expect(tokenCounting.get()).toEqual({ size: 0, measured: 0, estimated: 0 });
  });

  it('restores the real measured anchor when undo truncates the ledger', async () => {
    ctx.appendTurnExchange('u1', 'a1', 1_000);
    ctx.appendTurnExchange('u2', 'a2', 2_000);
    expect(tokenCounting.get().measured).toBe(2_000);

    await ctx.undoHistory(1);

    const surviving = context.history();
    expect(surviving.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(tokenCounting.get()).toEqual({ size: 1_000, measured: 1_000, estimated: 0 });
  });

  it('keeps the measured prefix when undo removes only the unmeasured tail', async () => {
    ctx.appendTurnExchange('u1', 'a1', 1_000);
    ctx.appendTurnExchange('u2', 'a2');
    expect(tokenCounting.get().measured).toBe(1_000);

    await ctx.undoHistory(1);

    expect(context.history().map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(tokenCounting.get()).toEqual({ size: 1_000, measured: 1_000, estimated: 0 });
  });

  it('undo only counts real user prompts, skipping task notifications', async () => {
    ctx.appendTurnExchange('u1', 'first response');
    ctx.appendTurnExchange('u2', 'second response');

    appendContext(context,
      {
        role: 'user',
        content: [{ type: 'text', text: 'background task completed' }],
        origin: {
          kind: 'task',
          taskId: 'bash-001',
          status: 'completed',
          notificationId: 'task:bash-001:completed',
        },
      },
    );

    expect(context.history().map((m) => m.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
      'user',
    ]);

    await ctx.undoHistory(1);

    expect(context.history().map((m) => m.role)).toEqual(['user', 'assistant']);
  });

  it('keeps un-owned injection messages from the undone turn in the rebuilt context', async () => {
    ctx.appendUserTurn('earlier question');
    ctx.appendUserTurn('do the work');
    appendContext(context,
      userMessage('Plan mode is active', {
        kind: 'injection',
        variant: 'plan_mode',
      }),
    );
    appendContext(context,
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'work done' }],
        toolCalls: [],
        origin: undefined,
      },
    );

    await ctx.undoHistory(1);

    expect(context.history()).toEqual([
      expect.objectContaining({
        role: 'user',
        content: [{ type: 'text', text: 'earlier question' }],
        origin: { kind: 'user' },
      }),
      expect.objectContaining({
        role: 'user',
        content: [{ type: 'text', text: 'Plan mode is active' }],
        origin: { kind: 'injection', variant: 'plan_mode' },
      }),
    ]);
  });

  it('keeps the image compression caption inline and removes it with its prompt on undo', async () => {
    ctx.expectResumeBreak('narrowing the active tools after the loop starts changes the tools sent only after a resume');
    profile.update({ activeToolNames: [] });
    const caption = buildImageCompressionCaption({
      original: { width: 3264, height: 666, byteLength: 344 * 1024, mimeType: 'image/png' },
      final: { width: 2000, height: 408, byteLength: 282 * 1024, mimeType: 'image/png' },
      originalPath: '/tmp/originals/shot.png',
    });
    model().script(say('done'));
    await ctx.rpc.prompt({
      input: [{ type: 'text', text: `inspect this image ${caption}` }],
    });
    await ctx.untilTurnEnd();

    expect(context.history()).toMatchObject([
      {
        origin: { kind: 'user' },
        id: expect.any(String),
        content: [{ type: 'text', text: `inspect this image ${caption}` }],
      },
      { role: 'assistant' },
    ]);

    await ctx.undoHistory(1);

    expect(context.history()).toEqual([]);
  });

  describe('notification projection', () => {
    it('does not merge a cron-fire envelope into an adjacent user message', () => {
      const cronEnvelope =
        '<cron-fire jobId="deadbeef" cron="*/5 * * * *" recurring="true" coalescedCount="1" stale="false">\n<prompt>\ncheck the deploy\n</prompt>\n</cron-fire>';
      const messages = ctx.project([
        userMessage(cronEnvelope, {
          kind: 'cron_job',
          jobId: 'deadbeef',
          cron: '*/5 * * * *',
          recurring: true,
          coalescedCount: 1,
          stale: false,
        }),
        userMessage('Actual follow-up from the user', { kind: 'user' }),
      ]);
      expect(messages).toHaveLength(2);
      expect(textOf(messages[0]!)).toBe(cronEnvelope);
      expect(textOf(messages[1]!)).toBe('Actual follow-up from the user');
    });

    it('uses message origin to keep non-user-origin messages separate', () => {
      const messages = ctx.project([
        userMessage('Host reminder without an XML prefix', {
          kind: 'injection',
          variant: 'host',
        }),
        userMessage('Actual follow-up from the user', { kind: 'user' }),
      ]);

      expect(messages).toHaveLength(2);
      expect(textOf(messages[0]!)).toBe('Host reminder without an XML prefix');
      expect(textOf(messages[1]!)).toBe('Actual follow-up from the user');
    });

    it('keeps every user-role message separate', () => {
      const messages = ctx.project([
        userMessage('First real prompt', { kind: 'user' }),
        userMessage('Second real prompt', { kind: 'user' }),
        userMessage('No origin prompt'),
        userMessage('Third real prompt', { kind: 'user' }),
      ]);

      expect(messages).toHaveLength(4);
      expect(textOf(messages[0]!)).toBe('First real prompt');
      expect(textOf(messages[1]!)).toBe('Second real prompt');
      expect(textOf(messages[2]!)).toBe('No origin prompt');
      expect(textOf(messages[3]!)).toBe('Third real prompt');
    });
  });

  describe('compaction handoff under a zero estimator', () => {
    const zero: TokenEstimate = { text: () => 0, message: () => 0, messages: () => 0 };

    it('keeps every user message without elision', () => {
      const messages = Array.from({ length: 300 }, (_, i) =>
        userMessage(`user ${i} ${'x'.repeat(400)}`),
      );

      const zeroed = selectCompactionUserMessages(
        messages,
        COMPACT_USER_MESSAGE_MAX_TOKENS,
        COMPACT_USER_MESSAGE_HEAD_TOKENS,
        zero.message,
      );
      expect(zeroed.elided).toBe(false);
      expect(zeroed.head).toHaveLength(0);
      expect(zeroed.tail).toHaveLength(messages.length);

      expect(selectCompactionUserMessages(messages).elided).toBe(true);

      const hooked: ContextMessage = {
        role: 'user',
        content: [
          {
            type: 'text',
            text: '<hook_result hook_event="UserPromptSubmit">\nhook note\n</hook_result>',
            meta: { contentType: 'text/xml', source: 'user prompt submit hook' },
          },
          { type: 'text', text: 'x'.repeat(4000) },
        ],
      };
      const first = userMessage('first', { kind: 'user' });
      const selection = selectCompactionUserMessages([first, hooked], 10, 10);
      expect(selection.head).toEqual([first]);
      expect(selection.tail).toEqual([]);
      expect(selection.elided).toBe(true);
      expect(selection.omittedTokens).toBeGreaterThan(0);
      expect(hooked.content).toHaveLength(2);
    });

    it('falls back to a zero tokensAfter', () => {
      const history = [userMessage('u1'), {
        role: 'assistant',
        content: [{ type: 'text', text: 'a1' }],
      } as ContextMessage];

      const shape = buildContextCompactionShape(
        history,
        { summary: 'summary', compactedCount: 2, tokensBefore: 0 },
        zero,
      );

      expect(shape.tokensAfter).toBe(0);
      expect(shape.messages.map((m) => m.role)).toEqual(['user', 'user', 'user']);
      expect(shape.messages[1]?.origin?.kind).toBe('compaction_summary');
      expect(shape.messages[2]?.origin).toEqual({ kind: 'injection', variant: 'compaction_continuation' });
    });

    it('projects tokensAfter from the compacted message history', () => {
      const history = [userMessage('u1'), {
        role: 'assistant',
        content: [{ type: 'text', text: 'a1' }],
        toolCalls: [],
      } as ContextMessage];

      const shape = buildContextCompactionShape(history, {
        summary: 'summary',
        compactedCount: 2,
        tokensBefore: 0,
      });

      expect(shape.tokensAfter).toBe(estimateTokensForMessages(shape.messages));
      expect(shape.tokensAfter).toBeGreaterThan(estimateTokens('summary'));
    });

    it('uses a post-cut assistant usage anchor on legacy unversioned records while clearing pre-compaction usage under head-tail-v2', () => {
      const anchor: ContextMessage = {
        role: 'assistant',
        content: [{ type: 'text', text: 'post-cut reply' }],
        toolCalls: [],
        usage: { inputOther: 4_000, output: 100, inputCacheCreation: 0 },
      };
      const history = [userMessage('u1'), userMessage('u2'), anchor, userMessage('pending')];

      const unversioned = buildContextCompactionShape(history, {
        summary: 'summary',
        compactedCount: 2,
        tokensBefore: 0,
      });
      expect(unversioned.messages).toHaveLength(5);
      expect(unversioned.messages[3]).toBe(anchor);
      expect(unversioned.tokensAfter).toBe(
        grandTotal(anchor.usage!) + estimateTokensForMessages(unversioned.messages.slice(4)),
      );

      const v2 = buildContextCompactionShape(history, {
        summary: 'summary',
        compactedCount: 2,
        tokensBefore: 0,
        retentionStrategy: HEAD_TAIL_RETENTION_STRATEGY_ID,
      });
      expect(v2.messages).toHaveLength(5);
      expect(v2.messages[3]).toEqual({
        role: 'assistant',
        content: [{ type: 'text', text: 'post-cut reply' }],
        toolCalls: [],
      });
      expect(v2.messages[3]?.usage).toBeUndefined();
      expect(v2.tokensAfter).toBe(estimateTokensForMessages(v2.messages));
    });

    it('uses an exempt post-cut assistant usage anchor appended after protectedTailStart', () => {
      const anchor: ContextMessage = {
        role: 'assistant',
        content: [{ type: 'text', text: 'post-cut reply' }],
        toolCalls: [],
        usage: { inputOther: 4_000, output: 100, inputCacheCreation: 0 },
      };
      const history = [userMessage('u1'), userMessage('u2'), anchor, userMessage('pending')];

      const shape = buildContextCompactionShape(history, {
        summary: 'summary',
        compactedCount: 2,
        protectedTailStart: 2,
        tokensBefore: 0,
      });

      expect(shape.messages).toHaveLength(5);
      expect(shape.messages[3]).toBe(anchor);
      expect(shape.tokensAfter).toBe(
        grandTotal(anchor.usage!) + estimateTokensForMessages(shape.messages.slice(4)),
      );
    });

    it('keeps messages appended after the compacted prefix verbatim and drops reminders inside it', () => {
      const history = [
        userMessage('u1'),
        userMessage('old reminder', { kind: 'injection', variant: 'host' }),
        {
          role: 'assistant',
          content: [{ type: 'text', text: 'a1' }],
        } as ContextMessage,
        userMessage('new reminder', { kind: 'injection', variant: 'tool_update_pending' }),
        userMessage('new user'),
      ];

      const shape = buildContextCompactionShape(history, {
        summary: 'summary',
        compactedCount: 3,
        tokensBefore: 0,
      });

      expect(shape.messages).toHaveLength(4);
      expect(textOf(shape.messages[0]!)).toBe('u1');
      expect(shape.messages[1]?.origin?.kind).toBe('compaction_summary');
      expect(shape.messages[2]).toBe(history[3]);
      expect(shape.messages[3]).toBe(history[4]);
      expect(shape.messages.map(textOf)).not.toContain('old reminder');
      expect(shape.appendedInjectionCount).toBe(1);
    });

    it('counts injections appended after the compacted prefix into tokensAfter', () => {
      const base = [userMessage('u1'), {
        role: 'assistant',
        content: [{ type: 'text', text: 'a1' }],
      } as ContextMessage];
      const appended = userMessage('new reminder', { kind: 'injection', variant: 'host' });

      const without = buildContextCompactionShape(base, {
        summary: 'summary',
        compactedCount: 2,
        tokensBefore: 0,
      });
      const withInjection = buildContextCompactionShape([...base, appended], {
        summary: 'summary',
        compactedCount: 2,
        tokensBefore: 0,
      });

      expect(withInjection.tokensAfter).toBe(
        without.tokensAfter + estimateTokensForMessages([appended]),
      );
    });
  });

  describe('compaction handoff with an inclusive cut point', () => {
    const anchor: ContextMessage = {
      role: 'assistant',
      content: [{ type: 'text', text: 'latest reply' }],
      toolCalls: [],
      usage: { inputOther: 899_000, output: 1_000, inputCacheRead: 0, inputCacheCreation: 0 },
    };
    const prefix: ContextMessage[] = [
      userMessage('u1'),
      { role: 'assistant', content: [{ type: 'text', text: 'a1' }], toolCalls: [] },
      userMessage('u2'),
    ];
    const cutInput = {
      summary: 'summary',
      compactedCount: prefix.length + 1,
      tokensBefore: 900_000,
    };

    it('summarizes the latest assistant reply instead of retaining it verbatim', () => {
      const shape = buildContextCompactionShape([...prefix, anchor], cutInput);

      expect(shape.messages.map(textOf).slice(0, 2)).toEqual(['u1', 'u2']);
      expect(shape.messages[2]?.origin?.kind).toBe('compaction_summary');
      expect(shape.messages[3]?.origin).toEqual({ kind: 'injection', variant: 'compaction_continuation' });
      expect(shape.messages).toHaveLength(4);
      expect(shape.messages.some((message) => message.role === 'assistant')).toBe(false);
      expect(shape.anchorInputTokens).toBeUndefined();
      expect(shape.tokensAfter).toBe(estimateTokensForMessages(shape.messages));
    });

    it('rebuilds the same shape on replay without anchorInputTokens', () => {
      const live = buildContextCompactionShape([...prefix, anchor], cutInput);
      const record = {
        type: 'context.apply_compaction',
        agentId: 'main',
        summary: 'summary',
        compactedCount: live.compactedCount,
        tokensBefore: live.tokensBefore,
        tokensAfter: live.tokensAfter,
        keptUserMessageCount: live.keptUserMessageCount,
      };
      expect(readContextCompactionShapeInput(record).anchorInputTokens).toBeUndefined();
      const replayed = applyContextCompactionRecord([...prefix, anchor], record);

      expect(replayed).toEqual(live.messages);
    });

    it('puts the continuation reminder before late injections and omits it before real user input', () => {
      const late = userMessage('late note', { kind: 'injection', variant: 'host' });
      const withInjection = buildContextCompactionShape([...prefix, anchor, late], cutInput);
      expect(withInjection.messages.slice(3).map((message) => message.origin)).toEqual([
        { kind: 'injection', variant: 'compaction_continuation' },
        { kind: 'injection', variant: 'host' },
      ]);

      const withUser = buildContextCompactionShape([...prefix, anchor, userMessage('new question')], cutInput);
      expect(withUser.messages.slice(3).map(textOf)).toEqual(['new question']);
    });

    it('keeps post-cut tool exchanges intact and never inserts continuation inside an open exchange', () => {
      const call: ToolCall = { type: 'function', id: 'call_post', name: 'Lookup', arguments: '{}' };
      const postAssistant: ContextMessage = { role: 'assistant', content: [], toolCalls: [call] };
      const postResult: ContextMessage = { role: 'tool', toolCallId: 'call_post', content: [{ type: 'text', text: 'done' }] };
      const late = userMessage('late note', { kind: 'injection', variant: 'host' });

      const postQuestion = userMessage('post question');
      const closed = buildContextCompactionShape(
        [...prefix, anchor, postQuestion, postAssistant, postResult, late],
        cutInput,
      );
      expect(closed.messages[3]).toBe(postQuestion);
      expect(closed.messages[4]).toBe(postAssistant);
      expect(closed.messages[5]).toBe(postResult);
      expect(closed.messages[6]?.origin).toEqual({ kind: 'injection', variant: 'compaction_continuation' });
      expect(closed.messages[7]).toBe(late);
      expect(closed.messages).toHaveLength(8);

      const open = buildContextCompactionShape(
        [...prefix, anchor, postQuestion, postAssistant, late],
        cutInput,
      );
      expect(open.messages.slice(3).map((message) => message.origin?.kind)).toEqual([
        undefined,
        undefined,
        'injection',
      ]);
      expect(open.messages[3]).toBe(postQuestion);
      expect(open.messages[4]).toBe(postAssistant);
      expect(open.messages[5]).toBe(late);
    });

    it('ignores in-flight empty assistant placeholders from journal replay so live and replay shapes match', () => {
      const pendingQuestion = userMessage('new question');
      const placeholder: ContextMessage = { role: 'assistant', content: [], toolCalls: [], partial: true };
      const live = buildContextCompactionShape([...prefix, anchor, pendingQuestion], cutInput);
      const replayed = buildContextCompactionShape([...prefix, anchor, pendingQuestion, placeholder], {
        ...cutInput,
        tokensAfter: live.tokensAfter,
      });

      expect(replayed.messages).toEqual(live.messages);
      expect(replayed.tokensAfter).toBe(live.tokensAfter);
    });
  });

  describe('compaction handoff with a preserved latest step (K = 1)', () => {
    const call: ToolCall = { type: 'function', id: 'call_recent', name: 'Read', arguments: '{"path":"notes.txt"}' };
    const preservedAssistant: ContextMessage = {
      role: 'assistant',
      content: [{ type: 'text', text: 'Checking notes.txt.' }],
      toolCalls: [call],
      usage: { inputOther: 180_000, output: 120, inputCacheRead: 0, inputCacheCreation: 0 },
    };
    const preservedTool: ContextMessage = {
      role: 'tool',
      toolCallId: 'call_recent',
      content: [{ type: 'text', text: 'launch on friday' }],
    };
    const prefix: ContextMessage[] = [
      userMessage('u1'),
      { role: 'assistant', content: [{ type: 'text', text: 'a1' }], toolCalls: [] },
      userMessage('u2'),
    ];

    it('appends the preserved-tail notice to contextSummary, strips stale usage, and replays identically', () => {
      const summary = 'Earlier work covered u1.';
      const contextSummary = buildCompactionSummaryText(summary, { hasPreservedTail: true });
      expect(contextSummary).toContain(POST_COMPACT_PRESERVED_TAIL_NOTE);
      expect(buildCompactionSummaryText(summary)).not.toContain(POST_COMPACT_PRESERVED_TAIL_NOTE);

      const history = [...prefix, preservedAssistant, preservedTool];
      const live = buildContextCompactionShape(history, {
        summary,
        contextSummary,
        compactedCount: prefix.length,
        tokensBefore: 180_120,
        protectedTailStart: history.length,
        retentionStrategy: HEAD_TAIL_RETENTION_STRATEGY_ID,
      });

      expect(live.messages.map((m) => m.role)).toEqual(['user', 'user', 'user', 'assistant', 'tool', 'user']);
      expect(live.messages.slice(0, 2).map(textOf)).toEqual(['u1', 'u2']);
      expect(live.messages[2]?.origin?.kind).toBe('compaction_summary');
      expect(textOf(live.messages[2]!)).toContain(POST_COMPACT_PRESERVED_TAIL_NOTE);
      expect(live.messages[3]?.usage).toBeUndefined();
      expect(live.messages[4]).toBe(preservedTool);
      expect(live.messages[5]?.origin).toEqual({ kind: 'injection', variant: 'compaction_continuation' });
      expect(live.tokensAfter).toBe(estimateTokensForMessages(live.messages));

      const replayed = applyContextCompactionRecord(history, {
        type: 'context.apply_compaction',
        agentId: 'main',
        summary: live.summary,
        contextSummary: live.contextSummary,
        compactedCount: live.compactedCount,
        tokensBefore: live.tokensBefore,
        tokensAfter: live.tokensAfter,
        keptUserMessageCount: live.keptUserMessageCount,
        protectedTailStart: live.protectedTailStart,
        retentionStrategy: live.retentionStrategy,
      });
      expect(replayed).toEqual(live.messages);
    });

    it('strips retained thinking signatures, drops redacted thinking parts, and carries only active dynamic tool schemas called by the preserved step', () => {
      const activeTool: ToolDescription = {
        name: 'mcp__db__query',
        description: 'Query database v2',
        parameters: { type: 'object', properties: { sql: { type: 'string' } } },
      };
      const staleTool: ToolDescription = {
        name: 'mcp__db__query',
        description: 'Query database v1',
        parameters: { type: 'object', properties: {} },
      };
      const unloadedTool: ToolDescription = {
        name: 'mcp__old__removed',
        description: 'Removed tool',
        parameters: { type: 'object', properties: {} },
      };
      const unusedTool: ToolDescription = {
        name: 'mcp__other__unused',
        description: 'Unused tool',
        parameters: { type: 'object', properties: {} },
      };
      const dynamicPrefix: ContextMessage[] = [
        userMessage('u1'),
        {
          role: 'system',
          content: [],
          tools: [staleTool, unloadedTool, unusedTool],
          origin: { kind: 'injection', variant: 'dynamic_tool_schema' },
        },
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: '<system-reminder><tools_removed>\nmcp__old__removed\n</tools_removed></system-reminder>',
              meta: { kind: TOOL_LIFECYCLE_PART_KIND, added: [], removed: ['mcp__old__removed'] },
            },
          ],
          origin: { kind: 'injection', variant: 'loadable-tools' },
        },
        {
          role: 'system',
          content: [],
          tools: [activeTool],
          origin: { kind: 'injection', variant: 'dynamic_tool_schema' },
        },
        { role: 'assistant', content: [{ type: 'text', text: 'earlier reply' }], toolCalls: [] },
      ];
      const stepAssistant: ContextMessage = {
        role: 'assistant',
        content: [
          { type: 'think', think: 'Querying db.', encrypted: 'sig_db' },
          { type: 'think', think: '', encrypted: 'sig_redacted', redacted: true },
          { type: 'text', text: 'Running query.' },
        ],
        toolCalls: [
          { type: 'function', id: 'call_db', name: 'mcp__db__query', arguments: '{"sql":"select 1"}' },
          { type: 'function', id: 'call_gone', name: 'mcp__old__removed', arguments: '{}' },
        ],
        usage: { inputOther: 50_000, output: 100, inputCacheRead: 0, inputCacheCreation: 0 },
      };
      const stepResults: ContextMessage[] = [
        { role: 'tool', toolCallId: 'call_db', content: [{ type: 'text', text: '1' }] },
        { role: 'tool', toolCallId: 'call_gone', content: [{ type: 'text', text: 'removed' }] },
      ];
      const history = [...dynamicPrefix, stepAssistant, ...stepResults];
      const summary = 'Compacted db exploration.';
      const contextSummary = buildCompactionSummaryText(summary, { hasPreservedTail: true });

      const live = buildContextCompactionShape(history, {
        summary,
        contextSummary,
        compactedCount: dynamicPrefix.length,
        tokensBefore: 50_100,
        protectedTailStart: history.length,
        retentionStrategy: HEAD_TAIL_RETENTION_STRATEGY_ID,
      });

      expect(live.messages.map((m) => m.role)).toEqual([
        'user',
        'user',
        'system',
        'assistant',
        'tool',
        'tool',
        'user',
      ]);
      expect(live.messages[2]).toEqual({
        role: 'system',
        content: [],
        tools: [activeTool],
        origin: { kind: 'injection', variant: 'dynamic_tool_schema' },
      });
      expect(live.messages[3]?.content).toEqual([
        { type: 'think', think: 'Querying db.' },
        { type: 'text', text: 'Running query.' },
      ]);

      const replayed = applyContextCompactionRecord(history, {
        type: 'context.apply_compaction',
        agentId: 'main',
        summary: live.summary,
        contextSummary: live.contextSummary,
        compactedCount: live.compactedCount,
        tokensBefore: live.tokensBefore,
        tokensAfter: live.tokensAfter,
        keptUserMessageCount: live.keptUserMessageCount,
        protectedTailStart: live.protectedTailStart,
        retentionStrategy: live.retentionStrategy,
      });
      expect(replayed).toEqual(live.messages);
    });

    it('respects legacy <tools_removed> announcements without lifecycle metadata when carrying dynamic tool schemas', () => {
      const removedTool: ToolDescription = {
        name: 'mcp__legacy__removed',
        description: 'Legacy removed tool',
        parameters: { type: 'object', properties: {} },
      };
      const keptTool: ToolDescription = {
        name: 'mcp__legacy__kept',
        description: 'Legacy kept tool',
        parameters: { type: 'object', properties: {} },
      };
      const prefix: ContextMessage[] = [
        userMessage('u1'),
        {
          role: 'system',
          content: [],
          tools: [removedTool, keptTool],
          origin: { kind: 'injection', variant: 'dynamic_tool_schema' },
        },
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: '<system-reminder>\nThe following deferred tools are no longer available:\n<tools_removed>\nmcp__legacy__removed\n</tools_removed>\n</system-reminder>',
            },
          ],
          origin: { kind: 'injection', variant: 'loadable-tools' },
        },
        { role: 'assistant', content: [{ type: 'text', text: 'earlier' }], toolCalls: [] },
      ];
      const suffix: ContextMessage[] = [
        {
          role: 'assistant',
          content: [{ type: 'text', text: 'calling both' }],
          toolCalls: [
            { type: 'function', id: 'c_removed', name: 'mcp__legacy__removed', arguments: '{}' },
            { type: 'function', id: 'c_kept', name: 'mcp__legacy__kept', arguments: '{}' },
          ],
        },
        { role: 'tool', toolCallId: 'c_removed', content: [{ type: 'text', text: 'gone' }] },
        { role: 'tool', toolCallId: 'c_kept', content: [{ type: 'text', text: 'ok' }] },
      ];
      const history = [...prefix, ...suffix];
      const shape = buildContextCompactionShape(history, {
        summary: 'legacy tools summary',
        compactedCount: prefix.length,
        tokensBefore: 10_000,
        protectedTailStart: history.length,
        retentionStrategy: HEAD_TAIL_RETENTION_STRATEGY_ID,
      });

      const carried = shape.messages.filter((m) => m.role === 'system');
      expect(carried).toEqual([
        {
          role: 'system',
          content: [],
          tools: [keptTool],
          origin: { kind: 'injection', variant: 'dynamic_tool_schema' },
        },
      ]);
    });

    it('replays sequential head-tail-v1 compaction records without inserting dynamic tool schemas or shifting compactedCount', () => {
      const dynamicTool: ToolDescription = {
        name: 'mcp__v1__query',
        description: 'V1 dynamic tool',
        parameters: { type: 'object', properties: {} },
      };
      const initialHistory: ContextMessage[] = [
        userMessage('u1'),
        {
          role: 'system',
          content: [],
          tools: [dynamicTool],
          origin: { kind: 'injection', variant: 'dynamic_tool_schema' },
        },
        { role: 'assistant', content: [{ type: 'text', text: 'a1' }], toolCalls: [] },
        userMessage('u2'),
        {
          role: 'assistant',
          content: [{ type: 'think', think: 'v1 signed reasoning', encrypted: 'sig_v1' }],
          toolCalls: [{ type: 'function', id: 'call_v1', name: 'mcp__v1__query', arguments: '{}' }],
        },
        { role: 'tool', toolCallId: 'call_v1', content: [{ type: 'text', text: 'v1-result' }] },
      ];

      const afterFirst = applyContextCompactionRecord(initialHistory, {
        type: 'context.apply_compaction',
        agentId: 'main',
        summary: 'first v1 summary',
        compactedCount: 4,
        tokensBefore: 20_000,
        tokensAfter: 1_000,
        protectedTailStart: initialHistory.length,
        retentionStrategy: HEAD_TAIL_V1_RETENTION_STRATEGY_ID,
      });

      expect(afterFirst.some((m) => m.role === 'system')).toBe(false);
      const retainedV1Assistant = afterFirst.find((m) => m.role === 'assistant');
      expect(retainedV1Assistant?.content).toEqual([
        { type: 'think', think: 'v1 signed reasoning', encrypted: 'sig_v1' },
      ]);

      const beforeSecond: ContextMessage[] = [
        ...afterFirst,
        userMessage('u3'),
        { role: 'assistant', content: [{ type: 'text', text: 'a2-summarized-in-v1' }], toolCalls: [] },
        userMessage('u4-pending'),
      ];
      const originalSecondCompactedCount = afterFirst.length + 2;

      const afterSecond = applyContextCompactionRecord(beforeSecond, {
        type: 'context.apply_compaction',
        agentId: 'main',
        summary: 'second v1 summary',
        compactedCount: originalSecondCompactedCount,
        tokensBefore: 30_000,
        tokensAfter: 1_200,
        protectedTailStart: beforeSecond.length,
        retentionStrategy: HEAD_TAIL_V1_RETENTION_STRATEGY_ID,
      });

      expect(afterSecond.map(textOf).join('\n')).not.toContain('a2-summarized-in-v1');
      expect(afterSecond.map(textOf)).toContain('u4-pending');
    });

    it('keeps a preserved pre-cut assistant step ahead of summarized later user prompts when the post-compaction budget is tight', () => {
      const first = userMessage(`first ${'a'.repeat(1_600)}`, { kind: 'user' });
      const earlier: ContextMessage = {
        role: 'assistant',
        content: [{ type: 'text', text: 'earlier reply' }],
        toolCalls: [],
      };
      const laterUser = userMessage(`later ${'b'.repeat(1_800)}`, { kind: 'user' });
      const preservedAssistant: ContextMessage = {
        role: 'assistant',
        content: [{ type: 'text', text: 'preserved latest step' }],
        toolCalls: [{ type: 'function', id: 'call_keep', name: 'Read', arguments: '{}' }],
      };
      const preservedTool: ContextMessage = {
        role: 'tool',
        toolCallId: 'call_keep',
        content: [{ type: 'text', text: `preserved tool output ${'p'.repeat(600)}` }],
      };
      const history = [first, earlier, laterUser, preservedAssistant, preservedTool];
      const budget =
        estimateMessageTokens(first) +
        estimateTokensForMessages([preservedAssistant, preservedTool]) +
        250;

      const shape = buildContextCompactionShape(history, {
        summary: 'condensed prefix',
        compactedCount: 3,
        preservedStepCount: 1,
        tokensBefore: 40_000,
        postCompactionBudget: budget,
        protectedTailStart: history.length,
        retentionStrategy: HEAD_TAIL_RETENTION_STRATEGY_ID,
      });

      expect(shape.messages.some((m) => m.role === 'assistant' && textOf(m) === 'preserved latest step')).toBe(true);
      expect(shape.messages.some((m) => m.role === 'tool' && textOf(m).startsWith('preserved tool output'))).toBe(true);
      expect(shape.messages.map(textOf).join('\n')).not.toContain('later bbb');
      expect(
        shape.messages.some(
          (m) => m.origin?.kind === 'injection' && m.origin.variant === COMPACTION_ELISION_VARIANT,
        ),
      ).toBe(true);
      expect(
        shape.messages.some(
          (m) => m.origin?.kind === 'injection' && m.origin.variant === COMPACTION_SUFFIX_ELISION_VARIANT,
        ),
      ).toBe(false);
    });

    it('clears Gemini text and tool-call thought signatures under head-tail-v2, excludes carried schemas from appendedInjectionCount, and keeps legacy-unversioned records untouched', () => {
      const schemaTool: ToolDescription = {
        name: 'mcp__gemini__query',
        description: 'Gemini MCP query',
        parameters: { type: 'object', properties: {} },
      };
      const geminiAssistant: ContextMessage = {
        role: 'assistant',
        content: [
          { type: 'think', think: 'Gemini thought.', encrypted: 'sig_think' },
          { type: 'text', text: 'Calling tool.', meta: { thought_signature_b64: 'sig_text' } },
        ],
        toolCalls: [
          {
            type: 'function',
            id: 'call_gem',
            name: 'mcp__gemini__query',
            arguments: '{}',
            extras: { thought_signature_b64: 'sig_call' },
          },
        ],
        usage: { inputOther: 12_000, output: 100, inputCacheRead: 0, inputCacheCreation: 0 },
      };
      const geminiResult: ContextMessage = {
        role: 'tool',
        toolCallId: 'call_gem',
        content: [{ type: 'text', text: 'gemini-ok' }],
      };
      const history: ContextMessage[] = [
        userMessage('u1'),
        {
          role: 'system',
          content: [],
          tools: [schemaTool],
          origin: { kind: 'injection', variant: 'dynamic_tool_schema' },
        },
        { role: 'assistant', content: [{ type: 'text', text: 'earlier' }], toolCalls: [] },
        geminiAssistant,
        geminiResult,
      ];

      const v2 = buildContextCompactionShape(history, {
        summary: 'gemini summary',
        compactedCount: 3,
        tokensBefore: 12_100,
        protectedTailStart: history.length,
        retentionStrategy: HEAD_TAIL_RETENTION_STRATEGY_ID,
      });

      expect(v2.appendedInjectionCount).toBe(0);
      const retainedV2 = v2.messages.find((m) => m.role === 'assistant');
      expect(retainedV2?.usage).toBeUndefined();
      expect(retainedV2?.content).toEqual([
        { type: 'think', think: 'Gemini thought.' },
        { type: 'text', text: 'Calling tool.' },
      ]);
      expect(retainedV2?.role === 'assistant' ? retainedV2.toolCalls[0]?.extras : undefined).toBeUndefined();

      const legacyUnversioned = applyContextCompactionRecord(history, {
        type: 'context.apply_compaction',
        agentId: 'main',
        summary: 'unversioned summary',
        compactedCount: 3,
        tokensBefore: 12_100,
        keptUserMessageCount: 1,
      });
      const retainedLegacy = legacyUnversioned.find((m) => m.role === 'assistant');
      expect(retainedLegacy?.usage).toEqual(geminiAssistant.usage);
      expect(retainedLegacy?.content).toEqual(geminiAssistant.content);
      expect(retainedLegacy?.role === 'assistant' ? retainedLegacy.toolCalls[0]?.extras : undefined).toEqual({
        thought_signature_b64: 'sig_call',
      });
    });

    it('strips encrypted thinking before retention budgeting and replays keepThinking deterministically', () => {
      const first = userMessage('first prompt', { kind: 'user' });
      const earlier: ContextMessage = { role: 'assistant', content: [{ type: 'text', text: 'a1' }], toolCalls: [] };
      const recentUser = userMessage(`keep-me ${'u'.repeat(800)}`, { kind: 'user' });
      const signedThinkingStep: ContextMessage = {
        role: 'assistant',
        content: [
          { type: 'think', think: `discarded-signed-thinking ${'t'.repeat(12_000)}`, encrypted: 'sig_heavy' },
          { type: 'text', text: 'concise retained reply' },
        ],
        toolCalls: [],
      };
      const signedHistory = [first, earlier, recentUser, signedThinkingStep];
      const summary = 'summary';
      const contextSummary = buildCompactionSummaryText(summary, { hasPreservedTail: true });
      const tightBudget =
        estimateMessageTokens(first) +
        estimateMessageTokens(recentUser) +
        estimateTokens(contextSummary) +
        400;

      const signedShape = buildContextCompactionShape(signedHistory, {
        summary,
        contextSummary,
        compactedCount: 3,
        preservedStepCount: 1,
        tokensBefore: 20_000,
        postCompactionBudget: tightBudget,
        protectedTailStart: signedHistory.length,
        retentionStrategy: HEAD_TAIL_RETENTION_STRATEGY_ID,
      });
      expect(signedShape.messages.map(textOf)).toContain(textOf(recentUser));

      const unsignedThinkingStep: ContextMessage = {
        role: 'assistant',
        content: [
          { type: 'think', think: `retained-unsigned-thinking ${'r'.repeat(1_400)}` },
          { type: 'text', text: 'concise retained reply' },
        ],
        toolCalls: [],
      };
      const unsignedHistory = [first, earlier, recentUser, unsignedThinkingStep];
      const liveKeepThinking = buildContextCompactionShape(unsignedHistory, {
        summary,
        contextSummary,
        compactedCount: 3,
        preservedStepCount: 1,
        tokensBefore: 20_000,
        postCompactionBudget: tightBudget,
        protectedTailStart: unsignedHistory.length,
        retentionStrategy: HEAD_TAIL_RETENTION_STRATEGY_ID,
        keepThinking: true,
      });
      expect(liveKeepThinking.keepThinking).toBe(true);
      expect(liveKeepThinking.messages.some((m) => m.role === 'assistant')).toBe(true);
      expect(liveKeepThinking.messages.map(textOf)).not.toContain(textOf(recentUser));

      const replayedKeepThinking = applyContextCompactionRecord(unsignedHistory, {
        type: 'context.apply_compaction',
        agentId: 'main',
        summary: liveKeepThinking.summary,
        contextSummary: liveKeepThinking.contextSummary,
        compactedCount: liveKeepThinking.compactedCount,
        preservedStepCount: liveKeepThinking.preservedStepCount,
        tokensBefore: liveKeepThinking.tokensBefore,
        tokensAfter: liveKeepThinking.tokensAfter,
        keptUserMessageCount: liveKeepThinking.keptUserMessageCount,
        keptHeadUserMessageCount: liveKeepThinking.keptHeadUserMessageCount,
        postCompactionBudget: liveKeepThinking.postCompactionBudget,
        protectedTailStart: liveKeepThinking.protectedTailStart,
        retentionStrategy: liveKeepThinking.retentionStrategy,
        keepThinking: liveKeepThinking.keepThinking,
      });
      expect(replayedKeepThinking).toEqual(liveKeepThinking.messages);
    });

    it('replaces a stale continuation once when the latest step is summarized again', () => {
      const first = userMessage('initial prompt', { kind: 'user' });
      const step: ContextMessage = { role: 'assistant', content: [{ type: 'text', text: 'recent reply' }], toolCalls: [] };
      const summary = 'updated summary';
      const contextSummary = buildCompactionSummaryText(summary);
      const expected = [
        first,
        createCompactionSummaryMessage(contextSummary),
        createCompactionContinuationMessage(),
      ];
      const history = [first, step, createCompactionContinuationMessage()];
      const shape = buildContextCompactionShape(history, {
        summary,
        contextSummary,
        compactedCount: 2,
        preservedStepCount: 0,
        tokensBefore: 1_000,
        postCompactionBudget: estimateTokensForMessages(expected),
        retentionStrategy: HEAD_TAIL_RETENTION_STRATEGY_ID,
      });
      expect(shape.messages).toEqual(expected);
      expect(applyContextCompactionRecord(history, { ...shape })).toEqual(expected);
    });

    it('counts the continuation reminder when deciding whether a preserved step fits', () => {
      const first = userMessage('a'.repeat(40_000), { kind: 'user' });
      const earlier: ContextMessage = { role: 'assistant', content: [{ type: 'text', text: 'earlier' }], toolCalls: [] };
      const step: ContextMessage = { role: 'assistant', content: [{ type: 'text', text: 'recent reply' }], toolCalls: [] };
      const history = [first, earlier, step];
      const baseCost = estimateTokensForMessages([first, step]) + MAX_PRESERVED_TAIL_SUMMARY_RESERVE_TOKENS;
      expect(planCompactionCut(history, { postCompactionBudget: baseCost }).preservedStepCount).toBe(0);
      expect(
        planCompactionCut(history, {
          postCompactionBudget: baseCost + estimateMessageTokens(createCompactionContinuationMessage()),
        }).preservedStepCount,
      ).toBe(1);
    });

    it('drives retention solely from structured preservedStepCount (insensitive to prompt wording) and prioritizes pending user input over the preserved step when budget is tight', () => {
      const first = userMessage(`first ${'a'.repeat(800)}`, { kind: 'user' });
      const earlier: ContextMessage = { role: 'assistant', content: [{ type: 'text', text: 'a1' }], toolCalls: [] };
      const laterUser = userMessage(`later ${'b'.repeat(1_200)}`, { kind: 'user' });
      const preservedAssistant: ContextMessage = {
        role: 'assistant',
        content: [{ type: 'text', text: 'preserved reply' }],
        toolCalls: [{ type: 'function', id: 'call_p', name: 'Read', arguments: '{}' }],
      };
      const preservedTool: ContextMessage = {
        role: 'tool',
        toolCallId: 'call_p',
        content: [{ type: 'text', text: `tool-payload ${'p'.repeat(1_800)}` }],
      };
      const pendingUser = userMessage(`pending question ${'q'.repeat(1_200)}`, { kind: 'user' });
      const history = [first, earlier, laterUser, preservedAssistant, preservedTool, pendingUser];

      const summaryWithPeriod = buildCompactionSummaryText('summary', { hasPreservedTail: true });
      const summaryWithBang = summaryWithPeriod.replace(/\.$/, '!');
      expect(estimateTokens(summaryWithPeriod)).toBe(estimateTokens(summaryWithBang));

      const shapePeriod = buildContextCompactionShape(history, {
        summary: 'summary',
        contextSummary: summaryWithPeriod,
        compactedCount: 3,
        preservedStepCount: 1,
        tokensBefore: 40_000,
        postCompactionBudget: 5_000,
        protectedTailStart: history.length,
        retentionStrategy: HEAD_TAIL_RETENTION_STRATEGY_ID,
      });
      const shapeBang = buildContextCompactionShape(history, {
        summary: 'summary',
        contextSummary: summaryWithBang,
        compactedCount: 3,
        preservedStepCount: 1,
        tokensBefore: 40_000,
        postCompactionBudget: 5_000,
        protectedTailStart: history.length,
        retentionStrategy: HEAD_TAIL_RETENTION_STRATEGY_ID,
      });
      expect(shapeBang.messages.map((m) => (m === shapeBang.messages.find((x) => x.origin?.kind === 'compaction_summary') ? 'SUMMARY' : textOf(m)))).toEqual(
        shapePeriod.messages.map((m) => (m === shapePeriod.messages.find((x) => x.origin?.kind === 'compaction_summary') ? 'SUMMARY' : textOf(m))),
      );

      expect(planCompactionCut(history, { postCompactionBudget: 2_200 }).preservedStepCount).toBe(0);

      const longSummaryBody = `long summary ${'s '.repeat(4_800)}`;
      const tightShape = buildContextCompactionShape(history, {
        summary: longSummaryBody,
        contextSummary: buildCompactionSummaryText(longSummaryBody, { hasPreservedTail: true }),
        compactedCount: 3,
        preservedStepCount: 1,
        tokensBefore: 40_000,
        postCompactionBudget: 4_096,
        protectedTailStart: history.length,
        retentionStrategy: HEAD_TAIL_RETENTION_STRATEGY_ID,
      });
      expect(tightShape.messages.some((m) => m.role === 'assistant')).toBe(true);
      expect(tightShape.messages.some((m) => textOf(m).includes('pending question'))).toBe(true);
    });
  });

  describe('compaction handoff replaying dev records with anchorInputTokens', () => {
    const anchor: ContextMessage = {
      role: 'assistant',
      content: [{ type: 'text', text: 'latest reply' }],
      toolCalls: [],
      usage: { inputOther: 899_000, output: 1_000, inputCacheRead: 0, inputCacheCreation: 0 },
    };
    const prefix: ContextMessage[] = [
      userMessage('u1'),
      { role: 'assistant', content: [{ type: 'text', text: 'a1' }], toolCalls: [] },
      userMessage('u2'),
    ];

    it('rebuilds the retained anchor usage from a persisted dev record', () => {
      const anchorInputTokens = 14_500;
      const record = {
        type: 'context.apply_compaction',
        agentId: 'main',
        summary: 'summary',
        compactedCount: prefix.length,
        tokensBefore: 900_000,
        tokensAfter: anchorInputTokens + 1_000,
        summaryOutputTokens: 500,
        anchorInputTokens,
        keptUserMessageCount: 2,
      };
      const input = readContextCompactionShapeInput(record);
      expect(input.anchorInputTokens).toBe(anchorInputTokens);
      const replayed = applyContextCompactionRecord([...prefix, anchor], record);

      expect(replayed.map(textOf).slice(0, 2)).toEqual(['u1', 'u2']);
      expect(replayed[2]?.origin?.kind).toBe('compaction_summary');
      expect(replayed[3]).toEqual({
        ...anchor,
        usage: { inputOther: anchorInputTokens, output: 1_000, inputCacheCreation: 0, source: 'partial' },
      });
      expect(replayed[4]?.origin).toEqual({ kind: 'injection', variant: 'compaction_continuation' });
    });

    it('keeps a fully estimated dev anchor marked as estimated during replay', () => {
      const estimated: ContextMessage = { ...anchor, usage: { ...anchor.usage!, source: 'estimated' } };
      const shape = buildContextCompactionShape([...prefix, estimated], {
        summary: 'summary',
        compactedCount: prefix.length,
        tokensBefore: 900_000,
        anchorInputTokens: 14_500,
      });

      expect(shape.messages[3]?.usage?.source).toBe('estimated');
      expect(shape.messages[3]?.usage?.output).toBe(1_000);
    });
  });

  it('preserves surrogate pairs and marks omitted text when truncating an oversized pending input', () => {
    const original = userMessage(`start ${'x😀'.repeat(2_000)} end`);
    const truncated = truncatePendingUserMessage(original, 600);

    expect(truncated).toBeDefined();
    expect(estimateMessageTokens(truncated!)).toBeLessThanOrEqual(600);
    const text = textOf(truncated!);
    expect(text).toContain('start ');
    expect(text).toContain(' end');
    expect(text).toContain('Treat this as an excerpt, not the complete input');
    expect(text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u);
  });

  describe('compaction retention strategy', () => {
    const summary = 'condensed work';
    const summaryTokens = (s: ReturnType<typeof buildContextCompactionShape>) =>
      estimateTokensForMessages(s.messages.filter((message) => message.origin?.kind === 'compaction_summary'));
    const nonExemptTokens = (messages: readonly ContextMessage[], protectedTailStart?: number) => {
      const committed = messages.filter((message) => message.partial !== true);
      const end = protectedTailStart ?? committed.length;
      return estimateTokensForMessages(committed.slice(0, end));
    };
    const anchor = (tokens: number): ContextMessage => ({
      role: 'assistant',
      content: [{ type: 'text', text: 'reply' }],
      toolCalls: [],
      usage: { inputOther: tokens - 50, output: 50, inputCacheCreation: 0 },
    });

    it('matches the unbounded shape when the budget comfortably fits the kept prefix and suffix', () => {
      const history = [userMessage('u1'), anchor(10_000), userMessage('pending')];
      const input = { summary, compactedCount: 2, tokensBefore: 10_000 };
      const unbounded = buildContextCompactionShape(history, input);
      const bounded = buildContextCompactionShape(history, {
        ...input,
        postCompactionBudget: 60_000,
        protectedTailStart: 3,
        retentionStrategy: HEAD_TAIL_RETENTION_STRATEGY_ID,
      });

      expect(bounded.messages).toEqual(unbounded.messages);
    });

    it('keeps the first user message pinned while trimming the tail and older post-cut inputs', () => {
      const first = userMessage(`first ${'a'.repeat(2_000)}`, { kind: 'user' });
      const mid = userMessage(`mid ${'b'.repeat(12_000)}`, { kind: 'user' });
      const tailUser = userMessage(`tail ${'c'.repeat(12_000)}`, { kind: 'user' });
      const oldPending = userMessage(`older pending ${'d'.repeat(12_000)}`, { kind: 'user' });
      const newPending = userMessage('newest pending question', { kind: 'user' });
      const history = [first, anchor(10_000), mid, anchor(30_000), tailUser, anchor(60_000), oldPending, newPending];
      const budget = 4_000;

      const shape = buildContextCompactionShape(history, {
        summary,
        compactedCount: 6,
        tokensBefore: 60_000,
        postCompactionBudget: budget,
        protectedTailStart: history.length,
        retentionStrategy: HEAD_TAIL_RETENTION_STRATEGY_ID,
      });

      expect(shape.messages[0]).toBe(first);
      expect(shape.messages.map(textOf)).toContain('newest pending question');
      expect(shape.messages.map(textOf).join('\n')).not.toContain('older pending');
      expect(shape.messages.map(textOf).join('\n')).not.toContain('mid bbb');
      expect(shape.messages.some((message) => message.origin?.kind === 'injection' && message.origin.variant === COMPACTION_ELISION_VARIANT)).toBe(true);
      expect(shape.messages.some((message) => message.origin?.kind === 'injection' && message.origin.variant === COMPACTION_SUFFIX_ELISION_VARIANT)).toBe(true);
      expect(nonExemptTokens(shape.messages)).toBeLessThanOrEqual(budget);
      expect(summaryTokens(shape)).toBeGreaterThan(0);
    });

    it('pins an oversized first user message verbatim across both normal and tight budgets', () => {
      const hugeFirst = userMessage(`huge-first-marker ${'x'.repeat(20_000)}`, { kind: 'user' });
      const middle = userMessage(`middle ${'y'.repeat(80_000)}`, { kind: 'user' });
      const recent = userMessage('recent short question', { kind: 'user' });
      const history = [hugeFirst, anchor(30_000), middle, anchor(50_000), recent, anchor(60_000)];

      for (const postCompactionBudget of [undefined, 5_000]) {
        const shape = buildContextCompactionShape(history, {
          summary,
          compactedCount: history.length,
          tokensBefore: 60_000,
          ...(postCompactionBudget === undefined ? {} : { postCompactionBudget }),
          retentionStrategy: HEAD_TAIL_RETENTION_STRATEGY_ID,
        });

        expect(shape.messages[0]).toBe(hugeFirst);
        expect(shape.messages.map(textOf)).not.toContain(textOf(middle));
        const elision = shape.messages.find((message) => message.origin?.kind === 'injection' && message.origin.variant === COMPACTION_ELISION_VARIANT);
        expect(elision).toBeDefined();
        expect(textOf(elision!)).toContain('the messages above this note are the oldest user input');
        expect(textOf(elision!)).toContain('covered by the compaction summary');
      }
    });

    it('prioritizes user messages dropped before summarization over summarized tail messages', () => {
      const unsummarizedFirst = userMessage(`unsummarized-first ${'u'.repeat(2_000)}`, { kind: 'user' });
      const summarizedLater = userMessage(`summarized-later ${'s'.repeat(10_000)}`, { kind: 'user' });
      const history = [unsummarizedFirst, anchor(10_000), summarizedLater, anchor(30_000)];
      const shape = buildContextCompactionShape(history, {
        summary,
        compactedCount: 4,
        droppedCount: 2,
        tokensBefore: 30_000,
        postCompactionBudget: 3_000,
        retentionStrategy: HEAD_TAIL_RETENTION_STRATEGY_ID,
      });

      expect(shape.messages[0]).toBe(unsummarizedFirst);
      expect(shape.messages.map(textOf).join('\n')).not.toContain('summarized-later');
      const elision = shape.messages.find((message) => message.origin?.kind === 'injection' && message.origin.variant === COMPACTION_ELISION_VARIANT);
      expect(textOf(elision!)).toContain('covered by the compaction summary');
    });

    it('drops legacy post-cut tool exchanges as atomic units without leaving orphan tool results', () => {
      const calls: ToolCall[] = [
        { type: 'function', id: 'call_1', name: 'Read', arguments: '{}' },
        { type: 'function', id: 'call_2', name: 'Read', arguments: '{}' },
      ];
      const legacyAssistant: ContextMessage = { role: 'assistant', content: [], toolCalls: calls };
      const legacyTools: ContextMessage[] = calls.map((call) => ({
        role: 'tool',
        toolCallId: call.id,
        content: [{ type: 'text', text: 'y'.repeat(8_000) }],
      }));
      const pending = userMessage('continue after legacy tools', { kind: 'user' });
      const first = userMessage('first prompt', { kind: 'user' });
      const shape = buildContextCompactionShape([first, anchor(50_000), legacyAssistant, ...legacyTools, pending], {
        summary,
        compactedCount: 2,
        tokensBefore: 50_000,
        postCompactionBudget: 3_000,
        retentionStrategy: HEAD_TAIL_RETENTION_STRATEGY_ID,
      });

      expect(shape.messages[0]).toBe(first);
      expect(shape.messages.some((message) => message.role === 'assistant')).toBe(false);
      expect(shape.messages.some((message) => message.role === 'tool')).toBe(false);
      expect(shape.messages.at(-1)).toBe(pending);
      expect(nonExemptTokens(shape.messages)).toBeLessThanOrEqual(3_000);
    });

    it('drops a trailing legacy tool exchange whole when no pending user input exists and budget is tight', () => {
      const call: ToolCall = { type: 'function', id: 'call_only', name: 'Read', arguments: '{}' };
      const legacyAssistant: ContextMessage = { role: 'assistant', content: [{ type: 'text', text: 'reading file' }], toolCalls: [call] };
      const legacyTool: ContextMessage = { role: 'tool', toolCallId: 'call_only', content: [{ type: 'text', text: 'w'.repeat(8_000) }] };
      const first = userMessage('first prompt', { kind: 'user' });
      const shape = buildContextCompactionShape([first, anchor(50_000), legacyAssistant, legacyTool], {
        summary,
        compactedCount: 2,
        tokensBefore: 50_000,
        postCompactionBudget: 2_000,
        retentionStrategy: HEAD_TAIL_RETENTION_STRATEGY_ID,
      });

      expect(shape.messages[0]).toBe(first);
      expect(shape.messages.some((message) => message.role === 'assistant')).toBe(false);
      expect(shape.messages.some((message) => message.role === 'tool')).toBe(false);
      const suffixElision = shape.messages.find((message) => message.origin?.kind === 'injection' && message.origin.variant === COMPACTION_SUFFIX_ELISION_VARIANT);
      expect(textOf(suffixElision!)).toContain('no post-cut messages could be retained');
    });

    it('bounds a single oversized pending input with an explicit notice and media placeholders', () => {
      const pending: ContextMessage = {
        role: 'user',
        origin: { kind: 'user' },
        content: [
          { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAAA' } },
          { type: 'text', text: `analyze this log: ${'z'.repeat(60_000)} END_OF_LOG` },
        ],
      };
      const first = userMessage('first prompt', { kind: 'user' });
      const shape = buildContextCompactionShape([first, anchor(80_000), pending], {
        summary,
        compactedCount: 2,
        tokensBefore: 80_000,
        postCompactionBudget: 3_000,
        retentionStrategy: HEAD_TAIL_RETENTION_STRATEGY_ID,
      });

      const trimmed = shape.messages.at(-1)!;
      expect(trimmed).not.toBe(pending);
      const text = textOf(trimmed);
      expect(text).toContain('[image omitted: dropped to fit the request media budget]');
      expect(text).toContain('analyze this log:');
      expect(text).toContain('END_OF_LOG');
      expect(text).toContain('Treat this as an excerpt, not the complete input');
      expect(nonExemptTokens(shape.messages)).toBeLessThanOrEqual(3_000);
    });

    it('exempts in-flight arrivals after protectedTailStart and replays the exact same shape', () => {
      const first = userMessage('first prompt', { kind: 'user' });
      const pending = userMessage(`pending ${'p'.repeat(30_000)}`, { kind: 'user' });
      const steer = userMessage('steer arrived mid-compaction', { kind: 'user' });
      const lateNote = userMessage('late background note', { kind: 'injection', variant: 'host' });
      const history = [first, anchor(80_000), pending, steer, lateNote];
      const input = {
        summary,
        compactedCount: 2,
        tokensBefore: 80_000,
        postCompactionBudget: 2_500,
        protectedTailStart: 3,
        retentionStrategy: HEAD_TAIL_RETENTION_STRATEGY_ID,
      };

      const live = buildContextCompactionShape(history, input);
      expect(live.messages.at(-2)).toBe(steer);
      expect(live.messages.at(-1)).toBe(lateNote);
      expect(nonExemptTokens(live.messages, live.protectedTailStart)).toBeLessThanOrEqual(2_500);

      const record = {
        type: 'context.apply_compaction',
        agentId: 'main',
        summary: live.summary,
        contextSummary: live.contextSummary,
        compactedCount: live.compactedCount,
        tokensBefore: live.tokensBefore,
        tokensAfter: live.tokensAfter,
        keptUserMessageCount: live.keptUserMessageCount,
        keptHeadUserMessageCount: live.keptHeadUserMessageCount,
        postCompactionBudget: live.postCompactionBudget,
        protectedTailStart: live.protectedTailStart,
        retentionStrategy: live.retentionStrategy,
      };
      expect(readContextCompactionShapeInput(record)).toMatchObject(input);
      const placeholder: ContextMessage = { role: 'assistant', content: [], toolCalls: [], partial: true };
      expect(applyContextCompactionRecord([...history, placeholder], record)).toEqual(live.messages);
    });

    it('delegates retention to the injected strategy with the full committed history', () => {
      const first = userMessage('first', { kind: 'user' });
      const pending = userMessage('pending', { kind: 'user' });
      let seen: CompactionRetentionInput | undefined;
      const custom: CompactionRetentionStrategy = {
        id: 'custom-test',
        retain: (input) => {
          seen = input;
          return { beforeSummary: [], afterSummary: [], keptUserMessageCount: 0 };
        },
      };
      const shape = buildContextCompactionShape([first, anchor(10_000), pending], {
        summary,
        compactedCount: 2,
        droppedCount: 1,
        tokensBefore: 10_000,
        postCompactionBudget: 1_234,
      }, undefined, custom);

      expect(seen?.history).toHaveLength(3);
      expect(seen?.compactedCount).toBe(2);
      expect(seen?.droppedCount).toBe(1);
      expect(seen?.maxTokens).toBe(1_234);
      expect(shape.messages.map((message) => message.origin?.kind)).toEqual(['compaction_summary', 'injection']);
    });

    it('replays unversioned pre-strategy records with the original truncated fragments so later cut points stay aligned', () => {
      const first = userMessage(`FIRST ${'a'.repeat(4_000)}`, { kind: 'user' });
      const middle = userMessage('b'.repeat(88_000), { kind: 'user' });
      const last = userMessage(`LAST ${'c'.repeat(4_000)}`, { kind: 'user' });
      const history = [first, middle, last];
      const unversionedRecord = {
        type: 'context.apply_compaction',
        agentId: 'main',
        summary: 'sum',
        compactedCount: 3,
        tokensBefore: 40_000,
        tokensAfter: 20_000,
        keptUserMessageCount: 4,
        keptHeadUserMessageCount: 2,
      };

      const replayed = applyContextCompactionRecord(history, unversionedRecord);
      const texts = replayed.map(textOf);
      expect(replayed).toHaveLength(7);
      expect(texts[0]).toBe(textOf(first));
      expect(/^b+$/.test(texts[1]!)).toBe(true);
      expect(textOf(middle).startsWith(texts[1]!)).toBe(true);
      expect(replayed[2]?.origin).toEqual({ kind: 'injection', variant: COMPACTION_ELISION_VARIANT });
      expect(/^b+$/.test(texts[3]!)).toBe(true);
      expect(textOf(middle).endsWith(texts[3]!)).toBe(true);
      expect(texts[4]).toBe(textOf(last));
      expect(replayed[5]?.origin?.kind).toBe('compaction_summary');

      const laterUser = userMessage('follow-up after upgrade', { kind: 'user' });
      const laterAnchor = anchor(25_000);
      const afterSecond = applyContextCompactionRecord([...replayed, laterUser, laterAnchor], {
        type: 'context.apply_compaction',
        agentId: 'main',
        summary: 'second sum',
        compactedCount: replayed.length + 2,
        keptUserMessageCount: 2,
        retentionStrategy: HEAD_TAIL_RETENTION_STRATEGY_ID,
      });
      expect(afterSecond.map(textOf)).toContain('follow-up after upgrade');
      expect(afterSecond.some((message) => message.role === 'assistant')).toBe(false);
    });

    it('retains unsummarized user messages above the 2k head cap when they fit the available budget', () => {
      const originalTask = userMessage(`original-task ${'t'.repeat(8_000)}`, { kind: 'user' });
      expect(estimateMessageTokens(originalTask)).toBeGreaterThan(COMPACT_USER_MESSAGE_HEAD_TOKENS);
      const later = userMessage('later summarized question', { kind: 'user' });
      const shape = buildContextCompactionShape([originalTask, anchor(10_000), later, anchor(20_000)], {
        summary,
        compactedCount: 4,
        droppedCount: 2,
        tokensBefore: 20_000,
        postCompactionBudget: 20_000,
        retentionStrategy: HEAD_TAIL_RETENTION_STRATEGY_ID,
      });

      expect(shape.messages[0]).toBe(originalTask);
      expect(shape.messages.some((message) => message.origin?.kind === 'injection' && message.origin.variant === COMPACTION_ELISION_VARIANT)).toBe(false);
    });

    it('spends the pending-input excerpt budget on user text instead of repeating preserved hook and skill parts', () => {
      const skill = skillActivationPart(`SKILL-BLOCK ${'s'.repeat(2_000)}`, 'act-1');
      const hook = userPromptSubmitHookPart('<hook_result hook_event="UserPromptSubmit">\nhook note\n</hook_result>');
      const pending: ContextMessage = {
        role: 'user',
        origin: { kind: 'user' },
        content: [skill, hook, { type: 'text', text: `ACTUAL-QUESTION ${'q'.repeat(8_000)} QUESTION-END` }],
      };

      const truncated = truncatePendingUserMessage(pending, 1_200);
      expect(truncated).toBeDefined();
      expect(estimateMessageTokens(truncated!)).toBeLessThanOrEqual(1_200);
      expect(truncated!.content[0]).toBe(skill);
      expect(truncated!.content[1]).toBe(hook);
      expect(truncated!.content).toHaveLength(3);
      const excerptPart = truncated!.content[2]!;
      const excerpt = excerptPart.type === 'text' ? excerptPart.text : '';
      expect(excerpt).toContain('ACTUAL-QUESTION');
      expect(excerpt).toContain('QUESTION-END');
      expect(excerpt).not.toContain('SKILL-BLOCK');
      expect(excerpt).not.toContain('hook note');
    });

    it('rejects unknown persisted retention strategies instead of silently diverging on replay', () => {
      const record = {
        type: 'context.apply_compaction',
        agentId: 'main',
        summary,
        compactedCount: 1,
        keptUserMessageCount: 0,
        retentionStrategy: 'missing-strategy',
      };
      let caught: unknown;
      try {
        applyContextCompactionRecord([userMessage('u1')], record);
      } catch (error) {
        caught = error;
      }
      expect(isError2(caught) && caught.code === ErrorCodes.STORAGE_DECODE_FAILED).toBe(true);
    });
  });

  describe('legacy compaction layout', () => {
    it('keeps the verbatim summary followed by the uncompacted tail', () => {
      const history = [userMessage('old'), userMessage('tail')];
      const legacySummary: ContextMessage = {
        role: 'assistant',
        content: [{ type: 'text', text: 'legacy summary' }],
        toolCalls: [],
        origin: { kind: 'compaction_summary' },
      };
      const input = {
        summary: 'legacy summary',
        legacySummaryMessage: legacySummary,
        compactedCount: 1,
        tokensBefore: 100,
        tokensAfter: 20,
        legacyTail: true,
      };

      const shape = buildContextCompactionShape(history, input);

      expect(shape.messages[0]).toBe(legacySummary);
      expect(shape.messages[1]).toBe(history[1]);
      expect(shape.messages.map(textOf)).toEqual(['legacy summary', 'tail']);
    });
  });
});

function userMessage(text: string, origin?: ContextMessage['origin']): ContextMessage {
  return {
    role: 'user',
    content: [{ type: 'text', text }],
    origin,
  };
}

function textOf(message: Message): string {
  return message.content
    .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
    .map((part) => part.text)
    .join('');
}

describe('closeTrailingOpenToolExchange', () => {
  const user: ContextMessage = {
    role: 'user',
    content: [{ type: 'text', text: 'hi' }],
  };
  const readCall: ToolCall = { type: 'function', id: 'call_read', name: 'Read', arguments: '{}' };
  const agentCall: ToolCall = { type: 'function', id: 'call_agent', name: 'Agent', arguments: '{}' };

  it('returns an empty seed for an empty history', () => {
    expect(closeTrailingOpenToolExchange([])).toEqual([]);
  });

  it('keeps a history without tool calls unchanged', () => {
    const history = [user];
    expect(closeTrailingOpenToolExchange(history)).toEqual(history);
  });

  it('keeps a fully answered trailing exchange unchanged', () => {
    const history: ContextMessage[] = [
      user,
      { role: 'assistant', content: [], toolCalls: [readCall] },
      {
        role: 'tool',
        toolCallId: 'call_read',
        content: [{ type: 'text', text: 'contents' }],
      },
    ];
    expect(closeTrailingOpenToolExchange(history)).toEqual(history);
  });

  it('closes an unanswered trailing call with a synthetic in-flight result', () => {
    const assistant: ContextMessage = {
      role: 'assistant',
      content: [{ type: 'text', text: 'delegating the follow-up' }],
      toolCalls: [agentCall],
    };
    const seed = closeTrailingOpenToolExchange([user, assistant]);

    expect(seed).toHaveLength(3);
    expect(seed.slice(0, 2)).toEqual([user, assistant]);
    expect(seed[2]).toEqual({
      role: 'tool',
      toolCallId: 'call_agent',
      content: [{ type: 'text', text: INHERITED_IN_FLIGHT_TOOL_OUTPUT }],
      });
  });

  it('seals a partial assistant when closing an unanswered trailing call', () => {
    const assistant: ContextMessage = {
      role: 'assistant',
      content: [{ type: 'text', text: 'delegating the follow-up' }],
      toolCalls: [agentCall],
      partial: true,
    };
    const seed = closeTrailingOpenToolExchange([user, assistant]);

    expect(seed[1]).toMatchObject({ role: 'assistant', partial: undefined });
    expect(seed[2]).toMatchObject({
      role: 'tool',
      toolCallId: 'call_agent',
      content: [{ type: 'text', text: INHERITED_IN_FLIGHT_TOOL_OUTPUT }],
    });
  });

  it('fills only the unanswered calls of a partially answered parallel batch', () => {
    const assistant: ContextMessage = {
      role: 'assistant',
      content: [],
      toolCalls: [readCall, agentCall],
    };
    const answered: ContextMessage = {
      role: 'tool',
      toolCallId: 'call_read',
      content: [{ type: 'text', text: 'contents' }],
      };
    const seed = closeTrailingOpenToolExchange([user, assistant, answered]);

    expect(seed).toHaveLength(4);
    expect(seed.slice(0, 3)).toEqual([user, assistant, answered]);
    expect(seed[3]).toMatchObject({
      role: 'tool',
      toolCallId: 'call_agent',
      content: [{ type: 'text', text: INHERITED_IN_FLIGHT_TOOL_OUTPUT }],
    });
  });
});
