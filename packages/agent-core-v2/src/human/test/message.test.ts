import { describe, expect, it } from 'vitest';

import { createMessageAccumulator, fromCoreMessage, fromCorePart, toCoreMessage, toCorePart } from '#/message';

describe('core message conversion', () => {
  it('preserves MIME parameters on media data URLs', () => {
    const url = 'data:video/mp4;codecs=avc1;base64,AQID';
    const core = toCorePart({ type: 'video_url', videoUrl: { url } });
    const legacy = fromCorePart(core);
    if (legacy.type !== 'video_url') throw new Error('expected a video part');
    expect(legacy.videoUrl.url).toBe(url);
  });

  it('round-trips passthrough fields on content parts and tool calls separately from extras', () => {
    const key = 'https://relay.example.com/v1#gemini-3-pro';
    const message = {
      role: 'assistant' as const,
      content: [{
        type: 'text' as const,
        text: '',
        passthrough: { [key]: { extra_content: { google: { thought_signature: 'sig-part' } } } },
      }],
      toolCalls: [{
        type: 'function' as const,
        id: 'call_1',
        name: 'weather',
        arguments: '{}',
        extras: { thought_signature_b64: 'legacy-extras' },
        passthrough: { [key]: { extra_content: { google: { thought_signature: 'sig-tool' } } } },
      }],
    };

    expect(toCoreMessage(message)).toEqual(message);
    expect(fromCoreMessage(message)).toEqual(message);
  });
});

describe('message accumulator', () => {
  it.each(['pending', 'flushed'] as const)('merges extras into a %s tool call', (state) => {
    const accumulator = createMessageAccumulator();
    accumulator.push({
      type: 'function',
      id: 'call_1',
      name: 'weather',
      arguments: '{}',
      _streamIndex: 0,
      extras: { existing: 'preserved' },
    });
    if (state === 'flushed') accumulator.push({ type: 'text', text: 'next' });
    accumulator.push({
      type: 'tool_call_part',
      argumentsPart: null,
      index: 0,
      extras: { vendor: 'merged' },
    });
    const message = accumulator.finish();
    expect(message.toolCalls[0]?.extras).toEqual({ existing: 'preserved', vendor: 'merged' });
    expect(message.content).toEqual(state === 'flushed' ? [{ type: 'text', text: 'next' }] : []);
  });

  it.each(['pending', 'flushed'] as const)('merges passthrough into a %s tool call', (state) => {
    const key = 'https://relay.example.com/v1#gemini-3-pro';
    const accumulator = createMessageAccumulator();
    accumulator.push({
      type: 'function',
      id: 'call_1',
      name: 'weather',
      arguments: '{}',
      _streamIndex: 0,
      passthrough: { [key]: { existing: 'preserved' } },
    });
    if (state === 'flushed') accumulator.push({ type: 'text', text: 'next' });
    accumulator.push({
      type: 'tool_call_part',
      argumentsPart: null,
      index: 0,
      passthrough: { [key]: { extra_content: { google: { thought_signature: 'sig-tool' } } } },
    });
    const message = accumulator.finish();
    expect(message.toolCalls[0]?.passthrough).toEqual({
      [key]: {
        existing: 'preserved',
        extra_content: { google: { thought_signature: 'sig-tool' } },
      },
    });
    expect(message.toolCalls[0]?.extras).toBeUndefined();
    expect(message.content).toEqual(state === 'flushed' ? [{ type: 'text', text: 'next' }] : []);
  });
});
