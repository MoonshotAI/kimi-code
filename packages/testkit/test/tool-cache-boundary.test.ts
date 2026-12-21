import { describe, expect, it } from 'vitest';

import { PromptCacheLedger } from '#/model/prompt-cache';
import { anthropicCodec } from '#/model/protocols/anthropic';
import type { ProtocolCodec } from '#/model/protocols/codec';
import { googleCodec } from '#/model/protocols/google';
import { openaiCodec } from '#/model/protocols/openai';
import { openaiResponsesCodec } from '#/model/protocols/openai-responses';

const target = 'call_t1_1';
const lookalike = 'call_t1_10';
const userText = `Please inspect ${target} and call_only_in_text`;
const path = '/v1beta/models/testkit:generateContent';
const examples = [
  {
    codec: openaiCodec,
    body: (first: string, last: string) => ({
      messages: [
        { role: 'tool', tool_call_id: target, content: first },
        { role: 'tool', tool_call_id: lookalike, content: last },
        { role: 'user', content: userText },
      ],
    }),
  },
  {
    codec: openaiResponsesCodec,
    body: (first: string, last: string) => ({
      input: [
        { type: 'function_call_output', call_id: target, output: first },
        { type: 'function_call_output', call_id: lookalike, output: last },
        { role: 'user', content: userText },
      ],
    }),
  },
  {
    codec: anthropicCodec,
    body: (first: string, last: string) => ({
      messages: [
        {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: target, content: first },
            { type: 'tool_result', tool_use_id: lookalike, content: last },
            { type: 'text', text: userText },
          ],
        },
      ],
    }),
  },
  {
    codec: googleCodec,
    body: (first: string, last: string) => ({
      contents: [
        {
          role: 'user',
          parts: [
            { functionResponse: { id: target, name: 'Check', response: { output: first } } },
            { functionResponse: { id: lookalike, name: 'Check', response: { output: last } } },
            { text: userText },
          ],
        },
      ],
    }),
  },
];

function compare(codec: ProtocolCodec, before: unknown, after: unknown, toolResultFor: string) {
  const cache = new PromptCacheLedger();
  const source = { request: 0, lane: 'main', role: 'main', protocol: codec.name } as const;
  const keepsBefore = { toolResultFor };
  cache.observe(source, codec.promptPrefix(before, path));
  cache.expect('replace the trailing tool results', { at: 'history', keepsBefore });
  cache.observe({ ...source, request: 1, lane: 'compaction', role: 'compaction' }, codec.promptPrefix(after, path));
  return { difference: cache.difference(0, 1, { keepsBefore }), problems: cache.problems() };
}

for (const { codec, body } of examples) {
  describe(`${codec.name} tool result boundaries`, () => {
    const before = body('original', 'tail');
    const changed = body('omitted', 'tail');

    it('permits a change at the exact result despite a longer ID and later user text', () => {
      expect(compare(codec, before, changed, target)).toEqual({ difference: undefined, problems: [] });
    });

    it('protects earlier results even when the provider groups them in one message', () => {
      expect(compare(codec, before, body('original', 'omitted'), lookalike)).toEqual({ difference: undefined, problems: [] });
      const earlier = compare(codec, before, changed, lookalike);
      expect(earlier.difference).toContain('original');
      expect(earlier.problems).toEqual([expect.stringContaining('before')]);
    });

    it.each(['call_t1', 'call_only_in_text'])('rejects %s without a matching result', (id) => {
      const missing = compare(codec, before, changed, id);
      expect(missing.difference).toContain('no history message');
      expect(missing.problems).toEqual([expect.stringContaining('no history message')]);
    });
  });
}

it('pairs repeated Google calls without wire IDs as the request view does', () => {
  const body = (first: number) => ({
    contents: [
      { role: 'model', parts: [1, 2].map((n) => ({ functionCall: { name: 'Check', args: { n } } })) },
      { role: 'user', parts: [first, 2].map((n) => ({ functionResponse: { name: 'Check', response: { n } } })) },
    ],
  });
  const before = body(1);
  const after = body(0);
  const view = googleCodec.parseRequest(before, path);
  const ids = view.messages.filter((message) => message.role === 'tool').map((message) => message.callId);
  expect(ids).toHaveLength(2);
  expect(compare(googleCodec, before, after, ids[0]!)).toEqual({ difference: undefined, problems: [] });
  expect(compare(googleCodec, before, after, ids[1]!).problems).toEqual([expect.stringContaining('before')]);
});
