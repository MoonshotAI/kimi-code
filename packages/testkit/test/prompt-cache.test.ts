import Anthropic from '@anthropic-ai/sdk';
import { GoogleGenAI, Type } from '@google/genai';
import OpenAI from 'openai';
import type { ChatCompletionCreateParamsNonStreaming, ChatCompletionMessageParam, ChatCompletionTool } from 'openai/resources/chat/completions';
import { afterEach, describe, expect, it } from 'vitest';

import { FakeModelVerificationError, TestkitError } from '#/errors';
import { createFakeModel, type FakeModel, type FakeModelOptions } from '#/model/fake-model';
import { held, httpError, say, withUsage } from '#/model/steps';

const models: FakeModel[] = [];

afterEach(async () => {
  await Promise.all(models.splice(0).map((model) => model.close()));
});

const CHECKED: FakeModelOptions = { checkPromptCache: true, reportCachedTokens: true };

function fakeModel(options: FakeModelOptions = CHECKED): FakeModel {
  const model = createFakeModel(options);
  model.route('every request', () => true).unscripted({ reply: say('ok') });
  models.push(model);
  return model;
}

function problemsOf(model: FakeModel): readonly string[] {
  try {
    model.verify();
    return [];
  } catch (error) {
    if (error instanceof FakeModelVerificationError) return error.problems;
    throw error;
  }
}

const SYSTEM: ChatCompletionMessageParam = { role: 'system', content: 'You are a careful agent.' };
const READ: ChatCompletionTool = {
  type: 'function',
  function: { name: 'Read', description: 'Read a file.', parameters: { type: 'object', properties: { path: { type: 'string' } } } },
};
const BASH: ChatCompletionTool = {
  type: 'function',
  function: { name: 'Bash', description: 'Run a command.', parameters: { type: 'object', properties: { command: { type: 'string' } } } },
};
const FIRST_TURN: ChatCompletionMessageParam[] = [SYSTEM, { role: 'user', content: 'Read notes.txt.' }];
const SECOND_TURN: ChatCompletionMessageParam[] = [...FIRST_TURN, { role: 'assistant', content: 'It says launch on friday.' }, { role: 'user', content: 'And then?' }];

interface Ask {
  readonly messages: ChatCompletionMessageParam[];
  readonly tools?: ChatCompletionTool[];
  readonly key?: string;
  readonly role?: 'main' | 'compaction' | 'subagent' | 'subagent-compaction';
  readonly step?: 'turn_start' | 'tool_results';
  readonly parent?: string;
  readonly model?: string;
}

function openai(model: FakeModel) {
  const client = new OpenAI({ apiKey: 'sk-test', baseURL: 'http://testkit.invalid/v1', fetch: model.fetch, maxRetries: 0 });
  return async ({ messages, tools = [READ, BASH], key = 'session-1', role, step = 'turn_start', parent = 'request-main', model: name = 'testkit-model' }: Ask) => {
    const body: ChatCompletionCreateParamsNonStreaming = { model: name, messages, tools, prompt_cache_key: key };
    const metadata = role === undefined
      ? undefined
      : role === 'subagent'
        ? { agent_role: 'explore', step_reason: step, parent_request_id: parent }
        : { agent_role: role === 'subagent-compaction' ? 'explore' : 'main', step_reason: role === 'main' ? 'tool_use' : 'compact' };
    return client.chat.completions.create(body, metadata === undefined ? {} : { headers: { 'x-msh-client-metadata': JSON.stringify(metadata) } });
  };
}

describe('prompt cache ledger', () => {
  it('counts the previous request as a cached prefix and reports it in usage', async () => {
    const model = fakeModel();
    const ask = openai(model);

    await ask({ messages: FIRST_TURN });
    const second = await ask({ messages: SECOND_TURN });

    const [first, next] = model.promptCache();
    expect(first).toMatchObject({ request: 0, role: 'main', cacheKey: 'session-1', reusedTokens: 0 });
    expect(first?.baseline).toBeUndefined();
    expect(next).toMatchObject({ request: 1, baseline: 0, reusedFrom: 0, reusedTokens: first?.totalTokens });
    expect(next?.break).toBeUndefined();
    expect(second.usage?.prompt_tokens_details?.cached_tokens).toBe(next?.reusedTokens);
    expect(problemsOf(model)).toEqual([]);
  });

  it('reports a request that stops offering a tool the previous request offered', async () => {
    const model = fakeModel();
    const ask = openai(model);

    await ask({ messages: FIRST_TURN });
    await ask({ messages: SECOND_TURN, tools: [READ] });

    expect(model.promptCache()[1]?.break).toMatchObject({ region: 'tools', part: 'header', previous: 'tools[1] Bash', next: 'messages[1] user' });
    expect(problemsOf(model)).toEqual([
      expect.stringMatching(/^request #1 \(every request\) does not extend request #0 under prompt cache key "session-1": tools\[1\] Bash is missing\. It reuses \d+ of \d+ estimated tokens\./),
    ]);
  });

  it('reports a tool schema serialized with its keys in another order', async () => {
    const model = fakeModel();
    const ask = openai(model);
    const reordered: ChatCompletionTool = {
      type: 'function',
      function: { name: 'Read', description: 'Read a file.', parameters: { properties: { path: { type: 'string' } }, type: 'object' } },
    };

    await ask({ messages: FIRST_TURN });
    await ask({ messages: SECOND_TURN, tools: [reordered, BASH] });

    expect(model.promptCache()[1]?.break).toMatchObject({ region: 'tools', previous: 'tools[0] Read', next: 'tools[0] Read' });
    expect(problemsOf(model)[0]).toContain('tools[0] Read changed from');
  });

  it('accepts a rewritten history only when the test declares the break', async () => {
    const model = fakeModel();
    const ask = openai(model);
    model.expectCacheBreak('undo rewrites the last answer', { at: 'history' });

    await ask({ messages: SECOND_TURN });
    await ask({ messages: [...FIRST_TURN, { role: 'assistant', content: 'It says launch on monday.' }, { role: 'user', content: 'Check again.' }] });

    expect(model.promptCache()[1]).toMatchObject({
      break: { region: 'messages', part: 'history', previous: 'messages[2] assistant' },
      explanation: 'undo rewrites the last answer',
    });
    expect(problemsOf(model)).toEqual([]);
  });

  it('fails on a declared break that did not happen and on a break the declaration does not cover', async () => {
    const model = fakeModel();
    const ask = openai(model);
    model.expectCacheBreak('switching models', { at: 'header' });

    await ask({ messages: SECOND_TURN });
    await ask({ messages: [SYSTEM, { role: 'user', content: 'Something else.' }] });

    expect(problemsOf(model)).toEqual([
      expect.stringContaining('request #1 (every request) does not extend request #0'),
      'expected a prompt cache break in the header (switching models), but no later request made one',
    ]);
  });

  it('lets a declared break explain only a request made after the declaration', async () => {
    const model = fakeModel();
    const ask = openai(model);
    const rewritten: ChatCompletionMessageParam[] = [SYSTEM, { role: 'user', content: 'Something else.' }];

    await ask({ messages: SECOND_TURN });
    await ask({ messages: rewritten });
    model.expectCacheBreak('undo rewrites the history', { at: 'history' });

    expect(model.promptCache()[1]?.explanation).toBeUndefined();
    expect(problemsOf(model)).toEqual([
      expect.stringContaining('request #1 (every request) does not extend request #0'),
      'expected a prompt cache break in the history (undo rewrites the history), but no later request made one',
    ]);
  });

  it('lets a declared break wait for a later request than the next one', async () => {
    const model = fakeModel();
    const ask = openai(model);
    model.expectCacheBreak('the retry drops the argument correction', { at: 'history' });

    await ask({ messages: FIRST_TURN });
    await ask({ messages: SECOND_TURN });
    await ask({ messages: [...FIRST_TURN, { role: 'user', content: 'Retry.' }] });

    expect(model.promptCache().map((entry) => entry.explanation)).toEqual([undefined, undefined, 'the retry drops the argument correction']);
    expect(problemsOf(model)).toEqual([]);
  });

  it('checks that a declared break keeps every history message before the one it names', async () => {
    const undone = 'And then?';
    const resent: ChatCompletionMessageParam[] = [...FIRST_TURN, { role: 'assistant', content: 'It says launch on friday.' }, { role: 'user', content: 'Check again.' }];
    const rewrittenEarlier: ChatCompletionMessageParam[] = [...FIRST_TURN, { role: 'assistant', content: 'It says launch on monday.' }, { role: 'user', content: 'Check again.' }];
    const run = async (next: ChatCompletionMessageParam[], keepsBefore?: string) => {
      const model = fakeModel();
      const ask = openai(model);
      await ask({ messages: SECOND_TURN });
      model.expectCacheBreak('undo withdraws the last prompt', keepsBefore === undefined ? { at: 'history' } : { at: 'history', keepsBefore });
      await ask({ messages: next });
      return problemsOf(model);
    };

    expect(await run(resent, undone)).toEqual([]);
    expect(await run(rewrittenEarlier)).toEqual([]);
    expect(await run(rewrittenEarlier, undone)).toEqual([
      expect.stringMatching(
        /^request #1 \(every request\) breaks the prompt cache of request #0 at messages\[2\] assistant, before messages\[3\] user with "And then\?": messages\[2\] assistant changed from .*Everything before that message must stay as it was\. The break was declared for: undo withdraws the last prompt\.$/,
      ),
    ]);
    expect(await run(resent, 'Never sent.')).toEqual([
      'request #1 (every request) breaks the prompt cache of request #0, but request #0 has no history message with "Never sent.", so the break cannot be checked against it. The break was declared for: undo withdraws the last prompt.',
    ]);
  });

  it('takes the message it names as a whole on a protocol that splits messages into blocks', async () => {
    const model = fakeModel();
    const client = new Anthropic({ apiKey: 'sk-test', baseURL: 'http://testkit.invalid', fetch: model.fetch, maxRetries: 0 });
    const ask = (messages: Anthropic.MessageParam[]) =>
      client.messages.create({
        model: 'testkit-model',
        max_tokens: 64,
        metadata: { user_id: 'session-a' },
        system: 'You are a careful agent.',
        tools: [{ name: 'Bash', description: 'Run a command.', input_schema: { type: 'object' } }],
        messages,
      });
    const opening: Anthropic.MessageParam[] = [{ role: 'user', content: 'Read notes.txt.' }, { role: 'assistant', content: 'It says launch on friday.' }];

    await ask([...opening, { role: 'user', content: [{ type: 'text', text: 'The notes are in the docs folder.' }, { type: 'text', text: 'And then?' }] }]);
    model.expectCacheBreak('undo withdraws the last prompt', { at: 'history', keepsBefore: 'And then?' });
    await ask([...opening, { role: 'user', content: [{ type: 'text', text: 'Plan mode is active.' }, { type: 'text', text: 'Check again.' }] }]);

    expect(model.promptDifference(0, 1, { keepsBefore: 'And then?' })).toBeUndefined();
    expect(problemsOf(model)).toEqual([]);
  });

  it('counts the reasoning items right before a reply as part of that reply on the Responses protocol', async () => {
    const reasoning = (text: string): OpenAI.Responses.ResponseInputItem => ({ type: 'reasoning', id: 'rs_1', summary: [{ type: 'summary_text', text }] });
    const question: OpenAI.Responses.ResponseInputItem = { role: 'user', content: 'Read notes.txt.' };
    const reply: OpenAI.Responses.ResponseInputItem = { role: 'assistant', content: 'It says launch on friday.' };
    const tools = [{ type: 'function' as const, name: 'Bash', description: 'Run a command.', parameters: { type: 'object', properties: {} }, strict: false }];
    const first = [question, reasoning('The file is short.'), reply, { role: 'user', content: 'And then?' }] satisfies OpenAI.Responses.ResponseInputItem[];
    const run = async (next: OpenAI.Responses.ResponseInputItem[], keepsBefore: string) => {
      const model = fakeModel();
      const client = new OpenAI({ apiKey: 'sk-test', baseURL: 'http://testkit.invalid/v1', fetch: model.fetch, maxRetries: 0 });
      const ask = (input: OpenAI.Responses.ResponseInputItem[]) => client.responses.create({ model: 'testkit-model', input, tools, prompt_cache_key: 'session-a' });
      await ask(first);
      model.expectCacheBreak('compaction leaves the last reply out', { at: 'history', keepsBefore });
      await ask(next);
      return problemsOf(model);
    };

    expect(await run([question, { role: 'user', content: 'Summarize.' }], 'It says launch on friday.')).toEqual([]);
    expect(await run([{ role: 'user', content: 'Read todo.txt.' }, { role: 'user', content: 'Summarize.' }], 'It says launch on friday.')).toEqual([
      expect.stringMatching(/ at input\[0\] user, before input\[1\] reasoning with "It says launch on friday\."/),
    ]);
    expect(await run([question, reasoning('The file is long.'), reply, { role: 'user', content: 'Check again.' }], 'And then?')).toEqual([
      expect.stringMatching(/ at input\[1\] reasoning, before input\[3\] user with "And then\?"/),
    ]);
  });

  it('requires a prompt cache key on main requests only when asked, and not on a protocol without one', async () => {
    const unkeyed = async (options: FakeModelOptions) => {
      const model = fakeModel(options);
      const client = new OpenAI({ apiKey: 'sk-test', baseURL: 'http://testkit.invalid/v1', fetch: model.fetch, maxRetries: 0 });
      await client.chat.completions.create({ model: 'testkit-model', messages: FIRST_TURN, tools: [READ, BASH] });
      await openai(model)({ messages: SECOND_TURN });
      return problemsOf(model);
    };

    expect(await unkeyed(CHECKED)).toEqual([]);
    expect(await unkeyed({ ...CHECKED, requirePromptCacheKey: true })).toEqual([
      'request #0 (every request) is a main request without a prompt cache key. A provider reuses a cached prefix only under the key it was cached with, so every main request of a conversation must send one.',
    ]);

    const google = fakeModel({ ...CHECKED, requirePromptCacheKey: true });
    await google.listen();
    const client = new GoogleGenAI({ apiKey: 'test-key', httpOptions: { baseUrl: google.origin } });
    await client.models.generateContent({ model: 'testkit-model', contents: [{ role: 'user', parts: [{ text: 'Read notes.txt.' }] }] });
    expect(problemsOf(google)).toEqual([]);
  });

  it('lets the history restart after a compaction request but still checks the header', async () => {
    const model = fakeModel();
    const ask = openai(model);
    const summary: ChatCompletionMessageParam[] = [SYSTEM, { role: 'user', content: 'Summary: the notes say launch on friday.' }];

    await ask({ messages: SECOND_TURN, role: 'main' });
    await ask({ messages: [...SECOND_TURN, { role: 'assistant', content: 'Noted.' }, { role: 'user', content: 'Summarize the conversation.' }], role: 'compaction' });
    await ask({ messages: summary, role: 'main' });
    await ask({ messages: [...summary, { role: 'assistant', content: 'Ready.' }, { role: 'user', content: 'Go on.' }], tools: [READ], role: 'main' });

    const entries = model.promptCache();
    expect(entries.map(({ role, baseline }) => ({ role, baseline }))).toEqual([
      { role: 'main', baseline: undefined },
      { role: 'compaction', baseline: 0 },
      { role: 'main', baseline: 0 },
      { role: 'main', baseline: 2 },
    ]);
    expect(entries[1]?.break).toBeUndefined();
    expect(entries[2]).toMatchObject({ break: { part: 'history' }, explanation: 'the history restarts after compaction' });
    expect(problemsOf(model)).toEqual([expect.stringContaining('request #3 (every request) does not extend request #2 under prompt cache key "session-1": tools[1] Bash is missing')]);
  });

  it('lets a compaction request extend the last main request with the latest reply, tool results, and one user instruction', async () => {
    const model = fakeModel();
    const ask = openai(model);
    const instruction: ChatCompletionMessageParam = { role: 'user', content: 'Summarize the conversation.' };

    await ask({ messages: SECOND_TURN, role: 'main' });
    await ask({
      messages: [
        ...SECOND_TURN,
        {
          role: 'assistant',
          content: 'Checking the notes.',
          tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'Read', arguments: '{"path":"notes.txt"}' } }],
        },
        { role: 'tool', tool_call_id: 'call_1', content: 'launch on friday' },
        instruction,
      ],
      role: 'compaction',
    });

    const entries = model.promptCache();
    expect(entries[1]).toMatchObject({ role: 'compaction', baseline: 0, break: undefined });
    expect(entries[1]!.reusedTokens).toBe(entries[0]!.totalTokens);
    expect(problemsOf(model)).toEqual([]);
  });

  it('reports a compaction request that leaves out an unanswered tail without declaring a break', async () => {
    const model = fakeModel();
    const ask = openai(model);
    const instruction: ChatCompletionMessageParam = { role: 'user', content: 'Summarize the conversation.' };

    await ask({ messages: SECOND_TURN, role: 'main' });
    await ask({
      messages: [...SECOND_TURN.slice(0, -1), instruction],
      role: 'compaction',
    });

    expect(model.promptCache()[1]?.break).toMatchObject({ region: 'messages', part: 'history', previous: 'messages[3] user' });
    expect(problemsOf(model)).toEqual([expect.stringContaining('request #1 (every request) does not extend request #0')]);
  });

  it('lets a Google compaction request extend the last main request with the latest reply, tool results, and instruction', async () => {
    const instruction = 'Summarize the conversation.';
    const google = createFakeModel({
      ...CHECKED,
      roleOf: (request) => (request.view.messages.at(-1)?.text.endsWith(instruction) ? 'compaction' : 'main'),
    });
    google.route('every request', () => true).unscripted({ reply: say('ok') });
    models.push(google);
    await google.listen();
    const client = new GoogleGenAI({ apiKey: 'test-key', httpOptions: { baseUrl: google.origin } });
    const send = (contents: unknown) =>
      client.models.generateContent({
        model: 'testkit-model',
        contents: contents as never,
        config: { tools: [{ functionDeclarations: [{ name: 'Bash', parameters: { type: Type.OBJECT, properties: { command: { type: Type.STRING } } } }] }] },
      });

    const prefix = [
      { role: 'user', parts: [{ text: 'First question.' }] },
      { role: 'model', parts: [{ text: 'First answer.' }] },
      { role: 'user', parts: [{ text: 'Next question.' }] },
    ];
    await send(prefix);
    await send([
      ...prefix,
      { role: 'model', parts: [{ functionCall: { name: 'Bash', args: { command: 'ls' } } }] },
      { role: 'user', parts: [{ functionResponse: { name: 'Bash', response: { output: 'notes.txt' } } }, { text: instruction }] },
    ]);

    expect(google.promptCache()[1]).toMatchObject({ role: 'compaction', baseline: 0, break: undefined });
    expect(problemsOf(google)).toEqual([]);
  });

  it('still rejects a compaction request that edits an earlier part, changes tools, or appends extra messages', async () => {
    const instruction: ChatCompletionMessageParam = { role: 'user', content: 'Summarize the conversation.' };
    const instruction2: ChatCompletionMessageParam = { role: 'user', content: 'Keep it short.' };

    const edited = fakeModel();
    const askEdited = openai(edited);
    await askEdited({ messages: SECOND_TURN, role: 'main' });
    await askEdited({ messages: [SYSTEM, { role: 'user', content: 'Read other.txt.' }, instruction], role: 'compaction' });
    expect(problemsOf(edited)).toEqual([expect.stringContaining('does not extend request #0')]);

    const headerChanged = fakeModel();
    const askHeader = openai(headerChanged);
    await askHeader({ messages: SECOND_TURN, role: 'main' });
    await askHeader({ messages: [SYSTEM, FIRST_TURN[1]!, instruction], tools: [READ], role: 'compaction' });
    expect(problemsOf(headerChanged)).toEqual([expect.stringContaining('tools[1] Bash is missing')]);

    const extraMessage = fakeModel();
    const askExtra = openai(extraMessage);
    await askExtra({ messages: SECOND_TURN, role: 'main' });
    await askExtra({ messages: [SYSTEM, FIRST_TURN[1]!, instruction2, instruction], role: 'compaction' });
    expect(problemsOf(extraMessage)).toEqual([expect.stringContaining('does not extend request #0')]);

    const replacedFirstUser = fakeModel();
    const askReplaced = openai(replacedFirstUser);
    await askReplaced({ messages: FIRST_TURN, role: 'main' });
    await askReplaced({ messages: [SYSTEM, instruction], role: 'compaction' });
    expect(problemsOf(replacedFirstUser)).toEqual([expect.stringContaining('does not extend request #0')]);
  });

  it('takes the role a test gives a request without client metadata, so a compaction there lets the history restart', async () => {
    const instruction = 'Summarize the conversation.';
    const model = createFakeModel({ ...CHECKED, roleOf: (request) => (request.view.messages.at(-1)?.text === instruction ? 'compaction' : undefined) });
    model.lane('main').unscripted({ reply: say('ok') });
    model.lane('compaction').unscripted({ reply: say('Summary') });
    models.push(model);
    const ask = openai(model);
    const summary: ChatCompletionMessageParam[] = [SYSTEM, { role: 'user', content: 'Summary: the notes say launch on friday.' }];

    await ask({ messages: SECOND_TURN });
    await ask({ messages: [...SECOND_TURN, { role: 'assistant', content: 'Noted.' }, { role: 'user', content: instruction }] });
    await ask({ messages: summary });

    expect(model.requests('compaction').map((request) => request.index)).toEqual([1]);
    const entries = model.promptCache();
    expect(entries.map(({ role, baseline }) => ({ role, baseline }))).toEqual([
      { role: 'main', baseline: undefined },
      { role: 'compaction', baseline: 0 },
      { role: 'main', baseline: 0 },
    ]);
    expect(entries[2]).toMatchObject({ break: { part: 'history' }, explanation: 'the history restarts after compaction' });
    expect(problemsOf(model)).toEqual([]);
  });

  it('keeps the role the client metadata names over the one the test gives', async () => {
    const model = createFakeModel({ ...CHECKED, roleOf: () => 'compaction' });
    model.lane('main').unscripted({ reply: say('ok') });
    models.push(model);

    await openai(model)({ messages: SECOND_TURN, role: 'main' });

    expect(model.requests('main')).toHaveLength(1);
    expect(model.promptCache().map(({ role }) => role)).toEqual(['main']);
  });

  it('lets a compaction request that follows another compaction restart the history, but still checks its header', async () => {
    const model = fakeModel();
    const ask = openai(model);
    const summary: ChatCompletionMessageParam[] = [SYSTEM, { role: 'user', content: 'Summary: the notes say launch on friday.' }];
    const compact = (messages: ChatCompletionMessageParam[]): ChatCompletionMessageParam[] => [...messages, { role: 'user', content: 'Summarize the conversation.' }];

    await ask({ messages: SECOND_TURN, role: 'main' });
    await ask({ messages: compact(SECOND_TURN), role: 'compaction' });
    await ask({ messages: compact([...summary, { role: 'user', content: 'Check the shapes.' }]), role: 'compaction' });
    await ask({ messages: compact(summary), tools: [READ], role: 'compaction' });

    const entries = model.promptCache();
    expect(entries.map(({ role, baseline }) => ({ role, baseline }))).toEqual([
      { role: 'main', baseline: undefined },
      { role: 'compaction', baseline: 0 },
      { role: 'compaction', baseline: 0 },
      { role: 'compaction', baseline: 0 },
    ]);
    expect(entries[2]).toMatchObject({ break: { part: 'history' }, explanation: 'the history restarts after compaction' });
    expect(problemsOf(model)).toEqual([expect.stringContaining('request #3 (every request) does not extend request #0 under prompt cache key "session-1": tools[1] Bash is missing')]);
  });

  it('lets the history restart on a model the conversation returns to after it compacted on another model', async () => {
    const model = fakeModel();
    const ask = openai(model);
    const switched: ChatCompletionMessageParam[] = [...SECOND_TURN, { role: 'assistant', content: 'Noted.' }, { role: 'user', content: 'Go on with the small model.' }];
    const summary: ChatCompletionMessageParam[] = [SYSTEM, { role: 'user', content: 'Summary: the notes say launch on friday.' }];

    await ask({ messages: SECOND_TURN, role: 'main' });
    await ask({ messages: switched, role: 'main', model: 'small-model' });
    await ask({ messages: [...switched, { role: 'user', content: 'Summarize the conversation.' }], role: 'compaction', model: 'small-model' });
    await ask({ messages: summary, role: 'main', model: 'small-model' });
    await ask({ messages: [...summary, { role: 'assistant', content: 'Ready.' }, { role: 'user', content: 'Go on.' }], role: 'main' });

    const entries = model.promptCache();
    expect(entries.map(({ role, model: name, baseline }) => ({ role, name, baseline }))).toEqual([
      { role: 'main', name: 'testkit-model', baseline: undefined },
      { role: 'main', name: 'small-model', baseline: undefined },
      { role: 'compaction', name: 'small-model', baseline: 1 },
      { role: 'main', name: 'small-model', baseline: 1 },
      { role: 'main', name: 'testkit-model', baseline: 0 },
    ]);
    expect(entries[4]).toMatchObject({ break: { part: 'history' }, explanation: 'the history restarts after compaction' });
    expect(problemsOf(model)).toEqual([]);
  });

  it('does not let a compaction under another prompt cache key restart the history', async () => {
    const model = fakeModel();
    const ask = openai(model);
    const summary: ChatCompletionMessageParam[] = [SYSTEM, { role: 'user', content: 'Summary: the notes say launch on friday.' }];

    await ask({ messages: SECOND_TURN, role: 'main' });
    await ask({ messages: [...SECOND_TURN, { role: 'user', content: 'Summarize the conversation.' }], role: 'compaction', key: 'session-2', model: 'small-model' });
    await ask({ messages: [...summary, { role: 'assistant', content: 'Ready.' }, { role: 'user', content: 'Go on.' }], role: 'main' });

    expect(problemsOf(model)).toEqual([expect.stringContaining('request #2 (every request) does not extend request #0 under prompt cache key "session-1"')]);
  });

  it('lets a declared header change explain the compaction request and the next main request that both compare with the request before it', async () => {
    const model = fakeModel();
    const ask = openai(model);
    const summary: ChatCompletionMessageParam[] = [SYSTEM, { role: 'user', content: 'Summary: the notes say launch on friday.' }];

    await ask({ messages: SECOND_TURN, role: 'main' });
    model.expectCacheBreak('the next turn offers only Read', { at: 'header' });
    await ask({ messages: [...SECOND_TURN, { role: 'user', content: 'Summarize the conversation.' }], tools: [READ], role: 'compaction' });
    await ask({ messages: summary, tools: [READ], role: 'main' });
    await ask({ messages: [...summary, { role: 'assistant', content: 'Ready.' }, { role: 'user', content: 'Go on.' }], tools: [READ, BASH], role: 'main' });

    const entries = model.promptCache();
    expect(entries.map(({ role, baseline, explanation }) => ({ role, baseline, explanation }))).toEqual([
      { role: 'main', baseline: undefined, explanation: undefined },
      { role: 'compaction', baseline: 0, explanation: 'the next turn offers only Read' },
      { role: 'main', baseline: 0, explanation: 'the next turn offers only Read' },
      { role: 'main', baseline: 2, explanation: undefined },
    ]);
    expect(problemsOf(model)).toEqual([expect.stringContaining('request #3 (every request) does not extend request #2 under prompt cache key "session-1": tools[1] Bash was inserted before messages[1] user')]);
  });

  it('reports a compaction request that drops the oldest messages', async () => {
    const model = fakeModel();
    const ask = openai(model);

    await ask({ messages: SECOND_TURN, role: 'main' });
    await ask({ messages: [SYSTEM, { role: 'user', content: 'And then?' }, { role: 'user', content: 'Summarize the conversation.' }], role: 'compaction' });

    expect(model.promptCache()[1]?.break).toMatchObject({ region: 'messages', previous: 'messages[1] user' });
    expect(problemsOf(model)).toEqual([expect.stringContaining('request #1 (every request) does not extend request #0')]);
  });

  it("compares a subagent's next step with that subagent's previous request and reports a subagent that changed its tools", async () => {
    const model = fakeModel();
    const ask = openai(model);
    const explore: ChatCompletionMessageParam[] = [SYSTEM, { role: 'user', content: 'Explore the repository.' }];
    const check: ChatCompletionMessageParam[] = [SYSTEM, { role: 'user', content: 'Check the tests.' }];

    await ask({ messages: SECOND_TURN, role: 'main' });
    await ask({ messages: explore, role: 'subagent' });
    await ask({ messages: check, role: 'subagent' });
    await ask({ messages: [...explore, { role: 'assistant', content: 'Found two packages.' }, { role: 'user', content: 'Keep going.' }], role: 'subagent', step: 'tool_results' });
    await ask({ messages: [...check, { role: 'assistant', content: 'Found one test.' }, { role: 'user', content: 'Keep going.' }], tools: [READ], role: 'subagent', step: 'tool_results' });

    const entries = model.promptCache();
    expect(entries.map(({ role, baseline, break: found }) => ({ role, baseline, region: found?.region }))).toEqual([
      { role: 'main', baseline: undefined, region: undefined },
      { role: 'subagent', baseline: undefined, region: undefined },
      { role: 'subagent', baseline: undefined, region: undefined },
      { role: 'subagent', baseline: 1, region: undefined },
      { role: 'subagent', baseline: 2, region: 'tools' },
    ]);
    expect(problemsOf(model)).toEqual([expect.stringContaining('request #4 (every request) does not extend request #2')]);
  });

  it('checks only the next steps of a subagent run, and only against requests under the same parent request', async () => {
    const model = fakeModel();
    const ask = openai(model);
    const opening: ChatCompletionMessageParam[] = [SYSTEM, { role: 'user', content: 'Today is Thursday.' }];

    await ask({ messages: [...opening, { role: 'user', content: 'Explore the repository.' }], role: 'subagent', parent: 'request-1' });
    await ask({ messages: [...opening, { role: 'user', content: 'Check the tests.' }], role: 'subagent', parent: 'request-2' });
    await ask({ messages: [...opening, { role: 'user', content: 'Check the tests.' }, { role: 'assistant', content: 'One test.' }], role: 'subagent', parent: 'request-2', step: 'tool_results' });
    await ask({ messages: [SYSTEM, { role: 'user', content: 'Explore the docs.' }, { role: 'assistant', content: 'Two pages.' }], role: 'subagent', parent: 'request-3', step: 'tool_results' });

    expect(model.promptCache().map((entry) => entry.baseline)).toEqual([undefined, undefined, 1, undefined]);
    expect(problemsOf(model)).toEqual([]);
  });

  it('tells apart two subagents a parent started with the same task', async () => {
    const model = fakeModel();
    const ask = openai(model);
    const task: ChatCompletionMessageParam[] = [SYSTEM, { role: 'user', content: 'Count the files.' }];

    await ask({ messages: task, role: 'subagent' });
    await ask({ messages: task, role: 'subagent' });
    await ask({ messages: [...task, { role: 'assistant', content: 'Counting src.' }, { role: 'user', content: 'src has 4 files.' }], role: 'subagent', step: 'tool_results' });
    await ask({ messages: [...task, { role: 'assistant', content: 'Counting test.' }, { role: 'user', content: 'test has 2 files.' }], role: 'subagent', step: 'tool_results' });

    expect(model.promptCache().map((entry) => entry.baseline)).toEqual([undefined, undefined, 1, 0]);
    expect(problemsOf(model)).toEqual([]);
  });

  it("compares a subagent's third step with its second, so an earlier step cannot hide a rewrite", async () => {
    const model = fakeModel();
    const ask = openai(model);
    const task: ChatCompletionMessageParam[] = [SYSTEM, { role: 'user', content: 'Count the files.' }];

    await ask({ messages: task, role: 'subagent' });
    await ask({ messages: [...task, { role: 'assistant', content: 'Counting src.' }, { role: 'user', content: 'src has 4 files.' }], role: 'subagent', step: 'tool_results' });
    await ask({ messages: [...task, { role: 'assistant', content: 'Counting test.' }, { role: 'user', content: 'test has 2 files.' }], role: 'subagent', step: 'tool_results' });

    expect(model.promptCache().map((entry) => entry.baseline)).toEqual([undefined, 0, 1]);
    expect(problemsOf(model)).toEqual([expect.stringContaining('request #2 (every request) does not extend request #1')]);
  });

  it("lets a subagent's next turn retire its previous turn, so the earlier turn cannot hide a rewrite", async () => {
    const model = fakeModel();
    const ask = openai(model);
    const question: ChatCompletionMessageParam[] = [SYSTEM, { role: 'user', content: 'What does notes.txt say?' }, { role: 'assistant', content: 'Launch on friday.' }];
    const followUp: ChatCompletionMessageParam[] = [...question, { role: 'user', content: 'And the time?' }];

    await ask({ messages: question, role: 'subagent' });
    await ask({ messages: followUp, role: 'subagent' });
    await ask({ messages: [...followUp, { role: 'assistant', content: 'Reading notes.txt.' }, { role: 'user', content: 'noon' }], role: 'subagent', step: 'tool_results' });
    await ask({ messages: [...followUp, { role: 'assistant', content: 'Reading time.txt.' }, { role: 'user', content: 'noon' }], role: 'subagent', step: 'tool_results' });

    expect(model.promptCache().map((entry) => entry.baseline)).toEqual([undefined, 0, 1, 2]);
    expect(problemsOf(model)).toEqual([expect.stringContaining('request #3 (every request) does not extend request #2')]);
  });

  it("accepts a declared break in a subagent's own history", async () => {
    const model = fakeModel();
    const ask = openai(model);
    const explore: ChatCompletionMessageParam[] = [SYSTEM, { role: 'user', content: 'Explore the repository.' }];

    await ask({ messages: [...explore, { role: 'assistant', content: 'Found two packages.' }, { role: 'user', content: 'Keep going.' }], role: 'subagent' });
    model.expectCacheBreak('the subagent rewrote its own answer', { at: 'history' });
    await ask({ messages: [...explore, { role: 'assistant', content: 'Found three packages.' }, { role: 'user', content: 'Keep going.' }], role: 'subagent', step: 'tool_results' });

    expect(model.promptCache()[1]).toMatchObject({ baseline: 0, explanation: 'the subagent rewrote its own answer' });
    expect(problemsOf(model)).toEqual([]);
  });

  it('keeps a subagent compaction out of the main thread, so it neither fails nor lets the main history restart', async () => {
    const model = fakeModel();
    const ask = openai(model);
    const explored: ChatCompletionMessageParam[] = [SYSTEM, { role: 'user', content: 'Explore the repository.' }, { role: 'user', content: 'Summarize the conversation.' }];

    await ask({ messages: SECOND_TURN, role: 'main' });
    await ask({ messages: explored, role: 'subagent-compaction' });
    await ask({ messages: [SYSTEM, { role: 'user', content: 'Summary: the notes say launch on friday.' }], role: 'main' });

    const entries = model.promptCache();
    expect(entries.map(({ role, baseline }) => ({ role, baseline }))).toEqual([
      { role: 'main', baseline: undefined },
      { role: 'subagent', baseline: undefined },
      { role: 'main', baseline: 0 },
    ]);
    expect(entries[2]?.explanation).toBeUndefined();
    expect(problemsOf(model)).toEqual([expect.stringContaining('request #2 (every request) does not extend request #0')]);
  });

  it("compares a subagent's new turn with the request that produced the last answer in its history, also after a new dispatch", async () => {
    const model = fakeModel();
    const ask = openai(model);
    const task: ChatCompletionMessageParam[] = [SYSTEM, { role: 'user', content: 'Explore the repository.' }];
    const resumed: ChatCompletionMessageParam[] = [...task, { role: 'assistant', content: 'Found two packages.' }, { role: 'user', content: 'Now check the tests.' }];

    await ask({ messages: task, role: 'subagent', parent: 'request-1' });
    await ask({ messages: resumed, role: 'subagent', parent: 'request-2' });
    await ask({ messages: resumed, tools: [READ], role: 'subagent', parent: 'request-3' });

    expect(model.promptCache().map(({ baseline, break: found }) => ({ baseline, region: found?.region }))).toEqual([
      { baseline: undefined, region: undefined },
      { baseline: 0, region: undefined },
      { baseline: 0, region: 'tools' },
    ]);
    expect(problemsOf(model)).toEqual([expect.stringContaining('request #2 (every request) does not extend request #0')]);
  });

  it("reports a subagent's new turn whose history was rebuilt differently, against the earlier request that shares the most of it", async () => {
    const model = fakeModel();
    const ask = openai(model);
    const reading: ChatCompletionMessageParam[] = [SYSTEM, { role: 'user', content: 'Read notes.txt.' }, { role: 'assistant', content: 'Reading notes.txt.' }];

    await ask({ messages: [SYSTEM, { role: 'user', content: 'Read notes.txt.' }], role: 'subagent', parent: 'request-1' });
    await ask({ messages: [...reading, { role: 'user', content: 'notes.txt: launch on friday' }], role: 'subagent', parent: 'request-1', step: 'tool_results' });
    await ask({
      messages: [...reading, { role: 'user', content: 'notes.txt: (cut)' }, { role: 'assistant', content: 'It says launch on friday.' }, { role: 'user', content: 'And the time?' }],
      role: 'subagent',
      parent: 'request-2',
    });

    expect(model.promptCache()[2]).toMatchObject({ baseline: 1, break: { region: 'messages', part: 'history', previous: 'messages[3] user' } });
    expect(problemsOf(model)).toEqual([expect.stringContaining('request #2 (every request) does not extend request #1')]);
  });

  it("reports a subagent's new turn whose rebuilt history changed its first message, against the latest request with the same header", async () => {
    const model = fakeModel();
    const ask = openai(model);
    const child: ChatCompletionMessageParam = { role: 'system', content: 'You explore a repository.' };

    await ask({ messages: FIRST_TURN, role: 'main' });
    await ask({ messages: [child, { role: 'user', content: 'Explore the repository.' }], tools: [READ], role: 'subagent', parent: 'request-1' });
    await ask({ messages: SECOND_TURN, role: 'main' });
    await ask({
      messages: [child, { role: 'user', content: 'Explore the repository, again.' }, { role: 'assistant', content: 'Found two packages.' }, { role: 'user', content: 'Now check the tests.' }],
      tools: [READ],
      role: 'subagent',
      parent: 'request-2',
    });

    expect(model.promptCache()[3]).toMatchObject({ baseline: 1, break: { region: 'messages', part: 'history', previous: 'messages[1] user' } });
    expect(problemsOf(model)).toEqual([expect.stringContaining('request #3 (every request) does not extend request #1')]);
  });

  it('reports a side question whose first message differs from the main history, against the main request', async () => {
    const model = fakeModel();
    const ask = openai(model);

    await ask({ messages: FIRST_TURN, role: 'main' });
    await ask({
      messages: [SYSTEM, { role: 'user', content: 'Read notes.txt, please.' }, { role: 'assistant', content: 'It says launch on friday.' }, { role: 'user', content: 'How long does a build take?' }],
      role: 'subagent',
    });

    expect(model.promptCache()[1]).toMatchObject({ baseline: 0, break: { region: 'messages', part: 'history', previous: 'messages[1] user' } });
    expect(problemsOf(model)).toEqual([expect.stringContaining('request #1 (every request) does not extend request #0')]);
  });

  it("leaves a subagent's new turn unchecked when no earlier request under its key shares its header or any of its history", async () => {
    const model = fakeModel();
    const ask = openai(model);
    const child: ChatCompletionMessageParam = { role: 'system', content: 'You explore a repository.' };

    await ask({ messages: [child, { role: 'user', content: 'Explore the repository.' }], tools: [READ], role: 'subagent', key: 'session-1' });
    await ask({ messages: SECOND_TURN, role: 'main', key: 'session-2' });
    await ask({
      messages: [child, { role: 'user', content: 'Explore the repository.' }, { role: 'assistant', content: 'Found two packages.' }, { role: 'user', content: 'Now check the tests.' }],
      tools: [READ],
      role: 'subagent',
      key: 'session-2',
    });

    expect(model.promptCache()[2]?.baseline).toBeUndefined();
    expect(problemsOf(model)).toEqual([]);
  });

  it('compares a side question with the main request that produced the answer it continues from', async () => {
    const model = fakeModel();
    const ask = openai(model);
    const sideQuestion: ChatCompletionMessageParam[] = [...FIRST_TURN, { role: 'assistant', content: 'It says launch on friday.' }, { role: 'user', content: 'How long does a build take?' }];

    await ask({ messages: FIRST_TURN, role: 'main' });
    await ask({ messages: sideQuestion, role: 'subagent' });
    await ask({ messages: sideQuestion, tools: [READ], role: 'subagent' });

    expect(model.promptCache().map(({ role, baseline, break: found }) => ({ role, baseline, region: found?.region }))).toEqual([
      { role: 'main', baseline: undefined, region: undefined },
      { role: 'subagent', baseline: 0, region: undefined },
      { role: 'subagent', baseline: 0, region: 'tools' },
    ]);
    expect(problemsOf(model)).toEqual([expect.stringContaining('request #2 (every request) does not extend request #0')]);
  });

  it("skips a subagent's new turn whose last answer came from another model", async () => {
    const model = fakeModel();
    const ask = openai(model);
    const task: ChatCompletionMessageParam[] = [SYSTEM, { role: 'user', content: 'Explore the repository.' }];

    await ask({ messages: [...task, { role: 'assistant', content: 'Listing files.' }, { role: 'user', content: 'a.ts b.ts' }], role: 'subagent', step: 'tool_results' });
    await ask({ messages: task, role: 'subagent', model: 'small-model' });
    await ask({ messages: [...task, { role: 'assistant', content: 'Found two packages.' }, { role: 'user', content: 'Keep going.' }], role: 'subagent' });

    expect(model.promptCache()[2]?.baseline).toBeUndefined();
    expect(problemsOf(model)).toEqual([]);
  });

  it("lets a subagent's first new turn after its compaction restart the history", async () => {
    const model = fakeModel();
    const ask = openai(model);
    const task: ChatCompletionMessageParam[] = [SYSTEM, { role: 'user', content: 'Explore the repository.' }];
    const working: ChatCompletionMessageParam[] = [...task, { role: 'assistant', content: 'Listing files.' }, { role: 'user', content: 'a.ts b.ts' }];
    const compacted: ChatCompletionMessageParam[] = [...task, { role: 'user', content: 'Summary: two files.' }, { role: 'assistant', content: 'Found two files.' }, { role: 'user', content: 'Keep going.' }];

    await ask({ messages: working, role: 'subagent', step: 'tool_results' });
    await ask({ messages: [...working, { role: 'user', content: 'Summarize the conversation.' }], role: 'subagent-compaction' });
    await ask({ messages: compacted, role: 'subagent' });

    expect(model.promptCache()[2]).toMatchObject({ baseline: 0, break: { part: 'history' }, explanation: 'the history restarts after compaction' });
    expect(problemsOf(model)).toEqual([]);
  });

  it("does not let the main agent's or another subagent's compaction restart a subagent's history, so a rewrite in its new turn is still reported", async () => {
    const model = fakeModel();
    const ask = openai(model);
    const exploring: ChatCompletionMessageParam[] = [SYSTEM, { role: 'user', content: 'Explore the repository.' }, { role: 'assistant', content: 'Listing files.' }];
    const reviewing: ChatCompletionMessageParam[] = [SYSTEM, { role: 'user', content: 'Review the tests.' }, { role: 'assistant', content: 'Reading tests.' }, { role: 'user', content: 'x.test.ts' }];
    const rewritten: ChatCompletionMessageParam[] = [...exploring, { role: 'user', content: 'a.ts c.ts' }, { role: 'assistant', content: 'Found two files.' }, { role: 'user', content: 'Keep going.' }];

    await ask({ messages: SECOND_TURN, role: 'main' });
    await ask({ messages: [...exploring, { role: 'user', content: 'a.ts b.ts' }], role: 'subagent', step: 'tool_results' });
    await ask({ messages: reviewing, role: 'subagent', step: 'tool_results' });
    await ask({ messages: [...SECOND_TURN, { role: 'assistant', content: 'Done.' }, { role: 'user', content: 'Summarize the conversation.' }], role: 'compaction' });
    await ask({ messages: [...reviewing, { role: 'user', content: 'Summarize the conversation.' }], role: 'subagent-compaction' });
    await ask({ messages: rewritten, role: 'subagent' });

    const entry = model.promptCache()[5];
    expect(entry).toMatchObject({ baseline: 1, break: { part: 'history', previous: 'messages[3] user' } });
    expect(entry?.explanation).toBeUndefined();
    expect(problemsOf(model)).toEqual([expect.stringContaining('request #5 (every request) does not extend request #1')]);
  });

  const SUBAGENT_NEW_TURN = { 'x-msh-client-metadata': JSON.stringify({ agent_role: 'explore', step_reason: 'turn_start', parent_request_id: 'request-2' }) };

  interface Said {
    readonly by: 'user' | 'model';
    readonly text: string;
  }

  const ANSWERED: ReadonlyArray<{ readonly protocol: string; readonly path: string; readonly body: (history: readonly Said[]) => object }> = [
    {
      protocol: 'openai',
      path: '/v1/chat/completions',
      body: (history) => ({
        model: 'testkit-model',
        messages: history.map(({ by, text }) => ({ role: by === 'user' ? 'user' : 'assistant', content: text })),
        tools: [{ type: 'function', function: { name: 'Bash', parameters: { type: 'object' } } }],
      }),
    },
    {
      protocol: 'openai-responses',
      path: '/v1/responses',
      body: (history) => ({
        model: 'testkit-model',
        input: history.flatMap<object>(({ by, text }, index) =>
          by === 'user'
            ? [{ role: 'user', content: text }]
            : [
                { type: 'reasoning', id: `rs_${index}`, summary: [] },
                { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] },
              ],
        ),
        tools: [{ type: 'function', name: 'Bash', parameters: { type: 'object' } }],
      }),
    },
    {
      protocol: 'openai-responses tool call',
      path: '/v1/responses',
      body: (history) => ({
        model: 'testkit-model',
        input: history.flatMap<object>(({ by, text }, index) =>
          by === 'user'
            ? [{ role: 'user', content: text }]
            : [
                { type: 'function_call', call_id: `call_${index}`, name: 'Bash', arguments: JSON.stringify({ note: text }) },
                { type: 'function_call_output', call_id: `call_${index}`, output: 'done' },
              ],
        ),
        tools: [{ type: 'function', name: 'Bash', parameters: { type: 'object' } }],
      }),
    },
    {
      protocol: 'anthropic',
      path: '/v1/messages',
      body: (history) => ({
        model: 'testkit-model',
        max_tokens: 64,
        messages: history.map(({ by, text }) => ({ role: by === 'user' ? 'user' : 'assistant', content: [{ type: 'text', text }] })),
        tools: [{ name: 'Bash', input_schema: { type: 'object' } }],
      }),
    },
    {
      protocol: 'google',
      path: '/v1beta/models/testkit-model:generateContent',
      body: (history) => ({
        contents: history.map(({ by, text }) => ({ role: by === 'user' ? 'user' : 'model', parts: [{ text }] })),
        tools: [{ functionDeclarations: [{ name: 'Bash' }] }],
      }),
    },
  ];

  it.for(ANSWERED)(
    "finds the model's whole answer in a $protocol history, so a subagent's new turn is compared with the request that produced it",
    async ({ path, body }) => {
      const model = fakeModel();
      const send = (history: readonly Said[], headers: Readonly<Record<string, string>> = {}) =>
        model.fetch(`http://testkit.invalid${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
          body: JSON.stringify(body(history)),
        });
      const asked: Said = { by: 'user', text: 'Read notes.txt.' };

      expect((await send([asked])).status).toBe(200);
      expect((await send([asked, { by: 'user', text: 'Also read todo.txt.' }])).status).toBe(200);
      expect((await send([asked, { by: 'model', text: 'It says launch on friday.' }, { by: 'user', text: 'And then?' }], SUBAGENT_NEW_TURN)).status).toBe(200);

      expect(model.promptCache().map(({ role, baseline, break: found }) => ({ role, baseline, found }))).toEqual([
        { role: 'main', baseline: undefined, found: undefined },
        { role: 'main', baseline: 0, found: undefined },
        { role: 'subagent', baseline: 0, found: undefined },
      ]);
      expect(problemsOf(model)).toEqual([]);
    },
  );

  const ANSWER_SCHEMA = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] };
  const SCORE_SCHEMA = { type: 'object', properties: { score: { type: 'number' } }, required: ['score'] };
  const STRUCTURED_OUTPUT: ReadonlyArray<{ readonly protocol: string; readonly path: string; readonly body: (schema: object) => object }> = [
    {
      protocol: 'openai',
      path: '/v1/chat/completions',
      body: (schema) => ({
        model: 'testkit-model',
        messages: [{ role: 'user', content: 'Read notes.txt.' }],
        tools: [{ type: 'function', function: { name: 'Bash', parameters: { type: 'object' } } }],
        response_format: { type: 'json_schema', json_schema: { name: 'reply', schema } },
      }),
    },
    {
      protocol: 'openai-responses',
      path: '/v1/responses',
      body: (schema) => ({
        model: 'testkit-model',
        input: [{ role: 'user', content: 'Read notes.txt.' }],
        tools: [{ type: 'function', name: 'Bash', parameters: { type: 'object' } }],
        text: { format: { type: 'json_schema', name: 'reply', schema } },
      }),
    },
    {
      protocol: 'anthropic',
      path: '/v1/messages',
      body: (schema) => ({
        model: 'testkit-model',
        max_tokens: 64,
        messages: [{ role: 'user', content: 'Read notes.txt.' }],
        tools: [{ name: 'Bash', input_schema: { type: 'object' } }],
        output_config: { format: { type: 'json_schema', schema } },
      }),
    },
    {
      protocol: 'google',
      path: '/v1beta/models/testkit-model:generateContent',
      body: (schema) => ({
        contents: [{ role: 'user', parts: [{ text: 'Read notes.txt.' }] }],
        tools: [{ functionDeclarations: [{ name: 'Bash' }] }],
        generationConfig: { responseMimeType: 'application/json', responseJsonSchema: schema },
      }),
    },
  ];

  it.for(STRUCTURED_OUTPUT)('reports a $protocol request whose structured output schema changed', async ({ path, body }) => {
    const model = fakeModel();
    const send = (schema: object) =>
      model.fetch(`http://testkit.invalid${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body(schema)) });

    expect((await send(ANSWER_SCHEMA)).status).toBe(200);
    expect((await send(ANSWER_SCHEMA)).status).toBe(200);
    expect((await send(SCORE_SCHEMA)).status).toBe(200);

    const [, same, changed] = model.promptCache();
    expect(same).toMatchObject({ baseline: 0 });
    expect(same?.break).toBeUndefined();
    expect(changed?.break).toMatchObject({ region: 'params', part: 'header', previous: 'params' });
    expect(problemsOf(model)).toEqual([expect.stringContaining('request #2 (every request) does not extend request #1')]);
  });

  it('tells whether two requests send the same prompt, and names the first difference', async () => {
    const model = fakeModel();
    const ask = openai(model);

    await ask({ messages: FIRST_TURN });
    await ask({ messages: SECOND_TURN });
    await ask({ messages: FIRST_TURN });
    await ask({ messages: [SYSTEM, { role: 'user', content: 'Read todo.txt.' }] });
    await ask({ messages: FIRST_TURN, tools: [BASH, READ] });
    await ask({ messages: FIRST_TURN, key: 'session-2' });

    expect(model.promptDifference(0, 2)).toBeUndefined();
    expect(model.promptDifference(0, 1)).toBe('messages[2] assistant was added');
    expect(model.promptDifference(1, 0)).toBe('messages[2] assistant is missing');
    expect(model.promptDifference(0, 3)).toMatch(/^messages\[1\] user changed from .*notes\.txt.* to .*todo\.txt/);
    expect(model.promptDifference(0, 4)).toMatch(/^tools\[0\] Read became tools\[0\] Bash$/);
    expect(model.promptDifference(0, 5)).toBe('the prompt cache key changed from session-1 to session-2');
    expect(() => model.promptDifference(0, 9)).toThrow('The prompt cache check has not seen request #9');
  });

  it('names a difference only before the last history message with the text it keeps before', async () => {
    const model = fakeModel();
    const ask = openai(model);
    const kept: ChatCompletionMessageParam = { role: 'user', content: '<system-reminder>Plan mode is on.</system-reminder>' };

    await ask({ messages: SECOND_TURN });
    await ask({ messages: [...SECOND_TURN.slice(0, -1), kept, SECOND_TURN.at(-1)!] });
    await ask({ messages: [SYSTEM, { role: 'user', content: 'Read todo.txt.' }, ...SECOND_TURN.slice(2)] });

    expect(model.promptDifference(0, 1)).toMatch(/^messages\[3\] user changed from .*And then\?.* to .*Plan mode is on/);
    expect(model.promptDifference(0, 1, { keepsBefore: 'And then?' })).toBeUndefined();
    expect(model.promptDifference(0, 2, { keepsBefore: 'And then?' })).toMatch(/^messages\[1\] user changed from .*notes\.txt.* to .*todo\.txt/);
    expect(model.promptDifference(0, 1, { keepsBefore: 'Not sent.' })).toBe('request #0 has no history message with "Not sent."');
  });

  it('keeps requests with different cache keys apart', async () => {
    const model = fakeModel();
    const ask = openai(model);

    await ask({ messages: SECOND_TURN, key: 'session-1' });
    await ask({ messages: FIRST_TURN, key: 'session-2' });

    expect(model.promptCache()[1]).toMatchObject({ cacheKey: 'session-2', reusedTokens: 0 });
    expect(model.promptCache()[1]?.baseline).toBeUndefined();
    expect(problemsOf(model)).toEqual([]);
  });

  it('starts a new baseline for another model and returns to the earlier one', async () => {
    const model = fakeModel();
    const ask = openai(model);

    await ask({ messages: FIRST_TURN });
    await ask({ messages: [SYSTEM, { role: 'user', content: 'Pick a file.' }], tools: [READ], model: 'small-model' });
    await ask({ messages: SECOND_TURN });

    expect(model.promptCache().map(({ model: name, baseline, reusedFrom }) => ({ name, baseline, reusedFrom }))).toEqual([
      { name: 'testkit-model', baseline: undefined, reusedFrom: undefined },
      { name: 'small-model', baseline: undefined, reusedFrom: undefined },
      { name: 'testkit-model', baseline: 0, reusedFrom: 0 },
    ]);
    expect(problemsOf(model)).toEqual([]);
  });

  it('neither checks, compares with nor reuses a request the provider rejected', async () => {
    const model = fakeModel();
    model.lane('every request').script(say('first'), httpError(400, { message: 'image rejected' }), say('recovered'));
    const ask = openai(model);

    await ask({ messages: FIRST_TURN });
    await expect(ask({ messages: SECOND_TURN, tools: [READ] })).rejects.toThrow('image rejected');
    await ask({ messages: [...FIRST_TURN, { role: 'assistant', content: 'It says launch on friday.' }, { role: 'user', content: 'And then, briefly?' }] });

    expect(model.promptCache().map(({ rejected, baseline, reusedFrom }) => ({ rejected, baseline, reusedFrom }))).toEqual([
      { rejected: false, baseline: undefined, reusedFrom: undefined },
      { rejected: true, baseline: 0, reusedFrom: 0 },
      { rejected: false, baseline: 0, reusedFrom: 0 },
    ]);
    expect(problemsOf(model)).toEqual([]);
  });

  it('compares a request only with requests the provider accepted, even when the rejection comes after it', async () => {
    const model = fakeModel();
    let rejectFirst = (): void => {};
    const rejection = new Promise<void>((resolve) => {
      rejectFirst = resolve;
    });
    model.lane('every request').script(
      say('first'),
      async () => {
        await rejection;
        return httpError(400, { message: 'image rejected' });
      },
      say('second'),
    );
    const ask = openai(model);

    await ask({ messages: FIRST_TURN });
    const rejected = ask({ messages: SECOND_TURN, tools: [READ] });
    await model.waitForRequest(1);
    await ask({ messages: SECOND_TURN });
    rejectFirst();
    await expect(rejected).rejects.toThrow('image rejected');

    expect(model.promptCache().map(({ rejected: isRejected, baseline }) => ({ rejected: isRejected, baseline }))).toEqual([
      { rejected: false, baseline: undefined },
      { rejected: true, baseline: 0 },
      { rejected: false, baseline: 0 },
    ]);
    expect(problemsOf(model)).toEqual([]);
  });

  it('treats a request whose hold failed before the headers as rejected', async () => {
    const model = fakeModel();
    model.lane('every request').script(say('first'), held('refuse', say('never sent')), say('recovered'));
    const ask = openai(model);

    await ask({ messages: FIRST_TURN });
    const refused = ask({ messages: SECOND_TURN, tools: [READ] });
    await model.hold('refuse').reached();
    model.hold('refuse').fail(400);
    await expect(refused).rejects.toThrow();
    await ask({ messages: SECOND_TURN });

    expect(model.promptCache().map(({ rejected, baseline }) => ({ rejected, baseline }))).toEqual([
      { rejected: false, baseline: undefined },
      { rejected: true, baseline: 0 },
      { rejected: false, baseline: 0 },
    ]);
    expect(problemsOf(model)).toEqual([]);
  });

  it('checks the prefix by default and reports cached tokens only when asked', async () => {
    const model = fakeModel({});
    const ask = openai(model);

    await ask({ messages: FIRST_TURN });
    const second = await ask({ messages: SECOND_TURN, tools: [READ] });

    expect(second.usage?.prompt_tokens_details?.cached_tokens).toBe(0);
    expect(problemsOf(model)).toEqual([expect.stringContaining('tools[1] Bash is missing')]);
  });

  it('records breaks without failing when a test turns the check off', async () => {
    const model = fakeModel({ checkPromptCache: false });
    const ask = openai(model);

    await ask({ messages: FIRST_TURN });
    await ask({ messages: SECOND_TURN, tools: [READ] });

    expect(model.promptCache()[1]?.break).toMatchObject({ previous: 'tools[1] Bash' });
    expect(problemsOf(model)).toEqual([]);
    expect(() => model.expectCacheBreak('anything')).toThrow(TestkitError);
  });

  it('reports the scripted usage of a step instead of the simulated cache', async () => {
    const model = fakeModel();
    model.lane('every request').script(say('first'), withUsage({ input: 100 }, say('second')));
    const ask = openai(model);

    await ask({ messages: FIRST_TURN });
    const second = await ask({ messages: SECOND_TURN });

    expect(model.promptCache()[1]?.reusedTokens).toBeGreaterThan(0);
    expect(second.usage).toMatchObject({ prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 0 } });
  });

  it('ignores moved Anthropic cache breakpoints and string content, and reports Anthropic cache reads', async () => {
    const model = fakeModel();
    const client = new Anthropic({ apiKey: 'sk-test', baseURL: 'http://testkit.invalid', fetch: model.fetch, maxRetries: 0 });
    const ephemeral = { type: 'ephemeral' } as const;
    const bash = { name: 'Bash', description: 'Run a command.', input_schema: { type: 'object' as const } };
    const ask = (request: Pick<Anthropic.MessageCreateParamsNonStreaming, 'system' | 'tools' | 'messages'>) =>
      client.messages.create({ model: 'testkit-model', max_tokens: 64, metadata: { user_id: 'session-a' }, ...request });

    await ask({
      system: 'You are a careful agent.',
      tools: [{ ...bash, cache_control: ephemeral }],
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Read notes.txt.', cache_control: ephemeral }] }],
    });
    const second = await ask({
      system: [{ type: 'text', text: 'You are a careful agent.', cache_control: ephemeral }],
      tools: [bash],
      messages: [
        { role: 'user', content: 'Read notes.txt.' },
        { role: 'assistant', content: 'It says launch on friday.' },
        { role: 'user', content: [{ type: 'text', text: 'And then?', cache_control: ephemeral }] },
      ],
    });
    await ask({ system: 'You are a terse agent.', tools: [bash], messages: [{ role: 'user', content: 'Read notes.txt.' }] });

    const [, extended, changed] = model.promptCache();
    expect(extended).toMatchObject({ cacheKey: 'session-a', baseline: 0, reusedFrom: 0 });
    expect(extended?.break).toBeUndefined();
    expect(second.usage.cache_read_input_tokens).toBe(extended?.reusedTokens);
    expect(changed?.break).toMatchObject({ region: 'system', part: 'header', previous: 'system[0]' });
    expect(problemsOf(model)).toEqual([expect.stringContaining('request #2 (every request) does not extend request #1 under prompt cache key "session-a": system[0] changed')]);
  });

  it('ignores Anthropic cache markers only where the protocol puts them, not a schema property of the same name', async () => {
    const model = fakeModel();
    const client = new Anthropic({ apiKey: 'sk-test', baseURL: 'http://testkit.invalid', fetch: model.fetch, maxRetries: 0 });
    const ephemeral = { type: 'ephemeral' } as const;
    const toolWith = (type: string): Anthropic.Tool => ({
      name: 'Cache',
      description: 'Tune the cache.',
      input_schema: { type: 'object', properties: { cache_control: { type } } },
    });
    const ask = (tool: Anthropic.Tool, messages: Anthropic.MessageParam[]) =>
      client.messages.create({ model: 'testkit-model', max_tokens: 64, metadata: { user_id: 'session-a' }, tools: [tool], messages });
    const called: Anthropic.MessageParam[] = [
      { role: 'user', content: 'Tune it.' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'call-1', name: 'Cache', input: { cache_control: 'off' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call-1', content: [{ type: 'text', text: 'done' }] }] },
    ];
    const marked: Anthropic.MessageParam[] = [
      called[0]!,
      called[1]!,
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call-1', content: [{ type: 'text', text: 'done', cache_control: ephemeral }], cache_control: ephemeral }] },
    ];

    await ask(toolWith('string'), called);
    await ask({ ...toolWith('string'), cache_control: ephemeral }, marked);
    await ask(toolWith('number'), marked);

    const [, moved, changed] = model.promptCache();
    expect(moved?.break).toBeUndefined();
    expect(changed?.break).toMatchObject({ region: 'tools', part: 'header', previous: 'tools[0] Cache' });
    expect(problemsOf(model)).toEqual([expect.stringContaining('request #2 (every request) does not extend request #1 under prompt cache key "session-a": tools[0] Cache changed')]);
  });

  it('takes a block appended to the last Anthropic user message as an extension, and still reports a changed block', async () => {
    const model = fakeModel();
    const client = new Anthropic({ apiKey: 'sk-test', baseURL: 'http://testkit.invalid', fetch: model.fetch, maxRetries: 0 });
    const ask = (content: Anthropic.TextBlockParam[]) =>
      client.messages.create({
        model: 'testkit-model',
        max_tokens: 64,
        metadata: { user_id: 'session-a' },
        system: 'You are a careful agent.',
        tools: [{ name: 'Bash', description: 'Run a command.', input_schema: { type: 'object' } }],
        messages: [{ role: 'user', content }],
      });
    const read: Anthropic.TextBlockParam = { type: 'text', text: 'Read notes.txt.' };

    await ask([read]);
    await ask([read, { type: 'text', text: 'Also read todo.txt.' }]);
    await ask([{ type: 'text', text: 'Read todo.txt.' }, { type: 'text', text: 'Also read todo.txt.' }]);

    const [, appended, changed] = model.promptCache();
    expect(appended).toMatchObject({ baseline: 0, reusedFrom: 0 });
    expect(appended?.break).toBeUndefined();
    expect(changed?.break).toMatchObject({ region: 'messages', part: 'history', previous: 'messages[0] user content[0]' });
    expect(problemsOf(model)).toEqual([expect.stringContaining('request #2 (every request) does not extend request #1 under prompt cache key "session-a": messages[0] user content[0] changed')]);
  });

  it('reads OpenAI Responses instructions, tools and input items', async () => {
    const model = fakeModel();
    const client = new OpenAI({ apiKey: 'sk-test', baseURL: 'http://testkit.invalid/v1', fetch: model.fetch, maxRetries: 0 });
    const tools = [{ type: 'function' as const, name: 'Bash', description: 'Run a command.', parameters: { type: 'object', properties: {} }, strict: false }];
    const first = [{ role: 'user' as const, content: 'Read notes.txt.' }];
    const ask = (instructions: string, input: typeof first) =>
      client.responses.create({ model: 'testkit-model', instructions, input, tools, prompt_cache_key: 'session-r' });

    await ask('You are a careful agent.', first);
    const second = await ask('You are a careful agent.', [...first, { role: 'assistant' as const, content: 'Done.' }, { role: 'user' as const, content: 'And then?' }] as typeof first);
    await ask('You are a terse agent.', first);

    const [, extended, changed] = model.promptCache();
    expect(extended).toMatchObject({ cacheKey: 'session-r', baseline: 0, reusedFrom: 0 });
    expect(extended?.break).toBeUndefined();
    expect(second.usage?.input_tokens_details.cached_tokens).toBe(extended?.reusedTokens);
    expect(changed?.break).toMatchObject({ region: 'system', previous: 'instructions' });
    expect(problemsOf(model)).toEqual([expect.stringContaining('request #2 (every request) does not extend request #1 under prompt cache key "session-r": instructions changed')]);
  });

  it('takes a part appended to the last Google user content as an extension, and still reports a part put before it', async () => {
    const model = fakeModel();
    await model.listen();
    const client = new GoogleGenAI({ apiKey: 'test-key', httpOptions: { baseUrl: model.origin } });
    const ask = (parts: { text: string }[]) =>
      client.models.generateContent({
        model: 'testkit-model',
        contents: [{ role: 'user', parts }],
        config: { systemInstruction: 'You are a careful agent.', tools: [{ functionDeclarations: [{ name: 'Bash', description: 'Run a command.' }] }] },
      });

    await ask([{ text: 'Read notes.txt.' }]);
    await ask([{ text: 'Read notes.txt.' }, { text: 'Also read todo.txt.' }]);
    await ask([{ text: 'First, read todo.txt.' }, { text: 'Read notes.txt.' }, { text: 'Also read todo.txt.' }]);

    const [, appended, prepended] = model.promptCache();
    expect(appended).toMatchObject({ baseline: 0, reusedFrom: 0 });
    expect(appended?.break).toBeUndefined();
    expect(prepended?.break).toMatchObject({ region: 'messages', part: 'history', previous: 'contents[0] user parts[0]' });
    expect(problemsOf(model)).toEqual([expect.stringContaining('request #2 (every request) does not extend request #1 without a prompt cache key: contents[0] user parts[0] changed')]);
  });

  it('reads Google system instructions, function declarations and contents', async () => {
    const model = fakeModel();
    await model.listen();
    const client = new GoogleGenAI({ apiKey: 'test-key', httpOptions: { baseUrl: model.origin } });
    const tools = [{ functionDeclarations: [{ name: 'Bash', description: 'Run a command.' }] }];
    const ask = (systemInstruction: string, contents: { role: string; parts: { text: string }[] }[]) =>
      client.models.generateContent({ model: 'testkit-model', contents, config: { systemInstruction, tools } });
    const first = [{ role: 'user', parts: [{ text: 'Read notes.txt.' }] }];

    await ask('You are a careful agent.', first);
    const second = await ask('You are a careful agent.', [...first, { role: 'model', parts: [{ text: 'Done.' }] }, { role: 'user', parts: [{ text: 'And then?' }] }]);
    await ask('You are a terse agent.', first);

    const [, extended, changed] = model.promptCache();
    expect(extended).toMatchObject({ baseline: 0, reusedFrom: 0 });
    expect(extended?.cacheKey).toBeUndefined();
    expect(extended?.break).toBeUndefined();
    expect(second.usageMetadata?.cachedContentTokenCount).toBe(extended?.reusedTokens);
    expect(changed?.break).toMatchObject({ region: 'system', previous: 'systemInstruction' });
    expect(problemsOf(model)).toEqual([expect.stringContaining('request #2 (every request) does not extend request #1 without a prompt cache key: systemInstruction changed')]);
  });
});
