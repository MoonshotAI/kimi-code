import { readFile } from 'node:fs/promises';

import OpenAI, { APIError } from 'openai';
import { describe, expect, it } from 'vitest';

import { call, createFakeModel, finishWith, held, httpError, KIMI_MODELS, kimiModelOptions, reply, say, think, withUsage, type FakeModel, type ReplyStep } from '#/model/index';

interface Recording {
  readonly model: string;
  readonly case: string;
  readonly deltas: readonly Delta[];
  readonly ending: readonly unknown[];
  readonly otherLines: readonly string[];
}

interface Delta {
  readonly role?: string;
  readonly content?: string;
  readonly reasoning_content?: string;
  readonly tool_calls?: readonly { readonly index: number; readonly id?: string; readonly function: { readonly name?: string; readonly arguments: string } }[];
}

/**
 * Answers of the real service to the product, one for each kind of answer; recorded on 2026-12-30, without ids and times.
 * `KIMI_RECORDING` names a newer recording to compare with.
 */
const RECORDINGS = JSON.parse(await readFile(process.env['KIMI_RECORDING'] ?? new URL('./recordings/kimi-2026-12-30.json', import.meta.url), 'utf8')) as readonly Recording[];

const TOOLS = ['Read', 'Bash'].map((name) => ({ type: 'function', function: { name, parameters: { type: 'object' } } }));

async function answerOf(model: string, step: ReplyStep): Promise<{ deltas: Delta[]; ending: unknown[]; otherLines: string[] }> {
  const fake = createFakeModel();
  fake.script(step);
  const response = await post(fake, model);
  const lines = (await response.text()).split('\n').filter((line) => line !== '');
  const chunks = lines.filter((line) => line.startsWith('data: {')).map((line) => JSON.parse(line.slice('data: '.length)) as { choices: { delta: Delta; finish_reason: string | null }[]; usage?: unknown });
  const ordinary = chunks.filter((chunk) => chunk.choices[0]?.finish_reason === null);
  return {
    deltas: ordinary.map((chunk) => chunk.choices[0]!.delta),
    ending: chunks.filter((chunk) => !ordinary.includes(chunk)).map(({ choices, usage }) => (usage === undefined ? { choices } : { choices, usage })),
    otherLines: lines.filter((line) => !line.startsWith('data: {')),
  };
}

function post(fake: FakeModel, model: string): Promise<Response> {
  return fake.fetch('http://testkit.invalid/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model, stream: true, tools: TOOLS, messages: [{ role: 'user', content: 'go' }] }) });
}

/** The same answer as the recorded one, as a test would script it. */
function scripted({ deltas, ending }: Recording): ReplyStep {
  const text = joined(deltas, 'content');
  const calls = deltas.flatMap((delta) => delta.tool_calls ?? []);
  const reads = calls.filter((fragment) => fragment.id !== undefined).map(({ index, function: { name } }) => {
    const args = calls.filter((fragment) => fragment.index === index).map((fragment) => fragment.function.arguments).join('');
    return call(name!, JSON.parse(args) as Record<string, unknown>, { rawArguments: args });
  });
  const answer = think(joined(deltas, 'reasoning_content'), reply(...(text === '' ? [] : [say(text)]), ...reads));
  return reasonsOf(ending).includes('length') ? finishWith('truncated', answer) : answer;
}

function joined(deltas: readonly Delta[], field: 'content' | 'reasoning_content'): string {
  return deltas.map((delta) => delta[field] ?? '').join('');
}

function kindOf(delta: Delta): string {
  if (delta.role !== undefined) return 'role';
  if (delta.tool_calls !== undefined) return 'call';
  if (delta.reasoning_content !== undefined) return delta.reasoning_content === '' ? 'end of thinking' : 'thinking';
  return delta.content === undefined || delta.content === '' ? 'nothing' : 'text';
}

/** The order in which the parts of an answer arrive. Now and then the service sends a chunk with nothing in it, which says nothing. */
function orderOf(deltas: readonly Delta[]): string[] {
  return deltas.map(kindOf).filter((kind) => kind !== 'nothing').filter((kind, index, kinds) => kind !== kinds[index - 1]);
}

/** The service leaves these two out now and then. */
const OPTIONAL_USAGE: ReadonlySet<string> = new Set(['cached_tokens', 'cache_write_tokens']);

function keysOf(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(keysOf);
  if (typeof value !== 'object' || value === null) return typeof value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !OPTIONAL_USAGE.has(key)).map(([key, entry]) => [key, keysOf(entry)]).toSorted(([left], [right]) => String(left).localeCompare(String(right))));
}

function reasonsOf(ending: readonly unknown[]): (string | null)[] {
  return (ending as { choices: { finish_reason: string | null }[] }[]).flatMap(({ choices }) => choices.map((choice) => choice.finish_reason));
}

function middle(numbers: readonly number[]): number {
  return numbers.toSorted((left, right) => left - right)[Math.floor(numbers.length / 2)]!;
}

function pieceSize(deltas: readonly Delta[], field: 'content' | 'reasoning_content'): number {
  return middle(deltas.map((delta) => delta[field]?.length ?? 0).filter((length) => length > 0));
}

describe.each(RECORDINGS)('the answer of $model to "$case"', (recording) => {
  it('arrives in the same order and ends the same way as from the service', async () => {
    const answer = await answerOf(recording.model, scripted(recording));
    expect(orderOf(answer.deltas)).toEqual(orderOf(recording.deltas));
    expect(keysOf(answer.ending)).toEqual(keysOf(recording.ending));
    expect(reasonsOf(answer.ending)).toEqual(reasonsOf(recording.ending));
    expect(answer.otherLines).toEqual(recording.otherLines);
    expect(joined(answer.deltas, 'content')).toBe(joined(recording.deltas, 'content'));
  });
});

describe.each(['k3.1-pro', 'k3.2-flash'])('the pieces %s sends', (model) => {
  it.each(['answer', 'chinese-answer'])('have the size of the real ones in "%s"', async (name) => {
    const recording = RECORDINGS.find((candidate) => candidate.model === model && candidate.case === name)!;
    const answer = await answerOf(model, scripted(recording));
    for (const field of ['content', 'reasoning_content'] as const) {
      const [sent, real] = [pieceSize(answer.deltas, field), pieceSize(recording.deltas, field)];
      expect(sent / real, `${field} in pieces of ${sent}, the service sent ${real}`).toBeGreaterThan(0.5);
      expect(sent / real, `${field} in pieces of ${sent}, the service sent ${real}`).toBeLessThan(2);
    }
  });
});

it('packs several pieces of parallel calls into one chunk only where the service does', async () => {
  const most = (deltas: readonly Delta[]) => Math.max(...deltas.map((delta) => delta.tool_calls?.length ?? 0));
  for (const recording of RECORDINGS.filter(({ case: name }) => name === 'text-then-parallel-calls')) {
    const answer = await answerOf(recording.model, scripted(recording));
    expect(most(answer.deltas) > 1, recording.model).toBe(most(recording.deltas) > 1);
  }
});

describe('a Kimi model', () => {
  it('thinks before a reply for which the test scripted no thinking', async () => {
    const { deltas } = await answerOf('k3.2-flash', say('Done.'));
    expect(orderOf(deltas)).toEqual(['role', 'thinking', 'text']);
    expect(joined(deltas, 'content')).toBe('Done.');
  });

  it('keeps the units a test pauses at, so the thinking comes with the first of them', async () => {
    const fake = createFakeModel();
    fake.script(held('paused', reply(say('First. '), say('Second.')), 1));
    const response = await post(fake, 'k3.1-pro');
    await fake.hold('paused').reached();
    fake.hold('paused').release();
    const body = await response.text();
    expect(body.indexOf('reasoning_content')).toBeLessThan(body.indexOf('First'));
  });

  it('counts the thinking and the cached prompt in the usage', async () => {
    const fake = createFakeModel();
    fake.script(withUsage({ input: 900_000, output: 50, cacheRead: 40_000 }, say('Done.')));
    const client = new OpenAI({ apiKey: 'sk-test', baseURL: 'http://testkit.invalid/v1', fetch: fake.fetch, maxRetries: 0 });
    const { usage } = await client.chat.completions.create({ model: 'k3.1-pro', messages: [{ role: 'user', content: 'go' }], tools: TOOLS as never });
    expect(usage).toMatchObject({ prompt_tokens: 940_000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 40_000 } });
    expect(usage?.completion_tokens_details?.reasoning_tokens).toBeGreaterThan(0);
  });

  it('answers an error with the body the service sends', async () => {
    const fake = createFakeModel();
    fake.script(httpError(401), httpError(429));
    const client = new OpenAI({ apiKey: 'sk-test', baseURL: 'http://testkit.invalid/v1', fetch: fake.fetch, maxRetries: 0 });
    const ask = () => client.chat.completions.create({ model: 'k3.1-pro', messages: [{ role: 'user', content: 'go' }], tools: TOOLS as never }).then(() => undefined, (error: unknown) => (error as APIError).error);
    expect(await ask()).toEqual({ type: 'invalid_authentication_error', message: expect.stringContaining('API Key appears to be invalid') });
    expect(await ask()).toMatchObject({ type: 'rate_limit_reached_error' });
  });

  it('is the only kind of model that thinks unasked', async () => {
    expect(orderOf((await answerOf('testkit-model', say('Done.'))).deltas)).not.toContain('thinking');
    for (const { id } of KIMI_MODELS) expect(kimiModelOptions(id).capabilities).toContain('always_thinking');
  });
});
