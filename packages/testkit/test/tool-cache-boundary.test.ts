import { describe, expect, it } from 'vitest';

import { PromptCacheLedger } from '#/model/prompt-cache';
import { anthropicCodec } from '#/model/protocols/anthropic';
import { googleCodec } from '#/model/protocols/google';
import { openaiCodec } from '#/model/protocols/openai';
import { openaiResponsesCodec } from '#/model/protocols/openai-responses';

const target = 'call_t1_1';
const lookalike = 'call_t1_10';
const path = '/v1beta/models/testkit:generateContent';
const examples = [
  {
    codec: openaiCodec,
    body: (first: string, last: string) => ({ messages: [
      { role: 'tool', tool_call_id: target, content: first },
      { role: 'tool', tool_call_id: lookalike, content: last },
      { role: 'user', content: target },
    ] }),
  },
  {
    codec: openaiResponsesCodec,
    body: (first: string, last: string) => ({ input: [
      { type: 'function_call_output', call_id: target, output: first },
      { type: 'function_call_output', call_id: lookalike, output: last },
      { role: 'user', content: target },
    ] }),
  },
  {
    codec: anthropicCodec,
    body: (first: string, last: string) => ({ messages: [{ role: 'user', content: [
      { type: 'tool_result', tool_use_id: target, content: first },
      { type: 'tool_result', tool_use_id: lookalike, content: last },
      { type: 'text', text: target },
    ] }] }),
  },
  {
    codec: googleCodec,
    body: (first: string, last: string) => ({ contents: [{ role: 'user', parts: [
      { functionResponse: { id: target, name: 'Check', response: { output: first } } },
      { functionResponse: { id: lookalike, name: 'Check', response: { output: last } } },
      { text: target },
    ] }] }),
  },
];

for (const { codec, body } of examples) {
  describe(`${codec.name} tool result boundaries`, () => {
    function compare(toolResultFor: string) {
      const cache = new PromptCacheLedger();
      const source = { request: 0, lane: 'main', role: 'main', protocol: codec.name } as const;
      const keepsBefore = { toolResultFor };
      cache.observe(source, codec.promptPrefix(body('original', 'tail'), path));
      cache.expect('replace the trailing tool results', { at: 'history', keepsBefore });
      cache.observe({ ...source, request: 1, lane: 'compaction', role: 'compaction' }, codec.promptPrefix(body('omitted', 'tail'), path));
      return { difference: cache.difference(0, 1, { keepsBefore }), problems: cache.problems() };
    }

    it('anchors to the exact result even when another ID and later user text contain it', () => {
      expect(compare(target)).toEqual({ difference: undefined, problems: [] });
    });

    it('protects earlier tool results even inside one provider message', () => {
      const earlier = compare(lookalike);
      expect(earlier.difference).toContain('original');
      expect(earlier.problems).toEqual([expect.stringContaining('before')]);
    });

    it('does not accept a partial ID as a result', () => {
      const missing = compare('call_t1');
      expect(missing.difference).toContain('no history message');
      expect(missing.problems).toEqual([expect.stringContaining('no history message')]);
    });
  });
}

it('uses the same pairing as the Google request view when the provider leaves out IDs', () => {
  const calls = [{ functionCall: { name: 'Check', args: { n: 1 } } }, { functionCall: { name: 'Check', args: { n: 2 } } }];
  const contents = [
    { role: 'model', parts: calls },
    { role: 'user', parts: [1, 2].map(n => ({ functionResponse: { name: 'Check', response: { n } } })) },
  ];
  const view = googleCodec.parseRequest({ contents }, path);
  const ids = view.messages.filter(message => message.role === 'tool').map(message => message.callId);
  expect(ids).toHaveLength(2);
  expect(ids[0]).not.toBe(ids[1]);
  const prefix = googleCodec.promptPrefix({ contents }, path);
  expect(prefix.segments.flatMap(segment => segment.toolResultFor ?? [])).toEqual(ids);
});
