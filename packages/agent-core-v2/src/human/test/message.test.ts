import { describe, expect, it } from 'vitest';

import { fromCoreMessage, fromCorePart, mergeInPlace, toCoreMessage, toCorePart } from '#/message';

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

  it('preserves the redacted thinking marker across core conversion and keeps redacted blocks unmerged', () => {
    const redacted = fromCorePart({
      type: 'think',
      think: '',
      encrypted: 'redacted-data',
      redacted: true,
    });
    expect(redacted).toEqual({
      type: 'think',
      think: '',
      encrypted: 'redacted-data',
      redacted: true,
    });
    expect(toCorePart(redacted as Extract<typeof redacted, { type: 'think' }>)).toMatchObject({
      type: 'think',
      think: '',
      encrypted: 'redacted-data',
      redacted: true,
    });

    const signed = fromCorePart({ type: 'think', think: 'reason', encrypted: 'sig-1' });
    expect(signed).toEqual({ type: 'think', think: 'reason', encrypted: 'sig-1' });

    const pending = { type: 'think' as const, think: 'reason' };
    expect(mergeInPlace(pending, { type: 'think', think: '', encrypted: 'redacted-data', redacted: true })).toBe(false);
    expect(pending).toEqual({ type: 'think', think: 'reason' });
  });
});
