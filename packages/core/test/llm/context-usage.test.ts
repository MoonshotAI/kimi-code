import { describe, expect, it } from 'vitest';

import {
  ASSISTANT_MESSAGE_ENVELOPE_TOKENS,
  BASE_REQUEST_SCAFFOLD_TOKENS,
  CHAR_WEIGHTS,
  TOOL_CALL_ENVELOPE_TOKENS,
  USER_TOOL_MESSAGE_ENVELOPE_TOKENS,
  estimateImageTokens,
  estimateMessageTokens,
  estimateRequestInputTokens,
  estimateTextTokens,
  estimateUsedContextTokens,
  estimateVideoTokens,
  truncateTextToTokens,
} from '#/llm/context-usage';
import {
  decodeBase64Bytes,
  sniffImageDimensions,
  sniffMediaMetadataFromDataUrl,
  sniffMp4Metadata,
} from '#/llm/media-metadata';
import { createUserMessage, type Message } from '#/llm/message';
import type { LlmRequest } from '#/llm/request';

function ascii(text: string): Uint8Array {
  return Uint8Array.from(text, (ch) => ch.charCodeAt(0));
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function u16(value: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, value);
  return b;
}

function u32(value: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, value);
  return b;
}

function box(type: string, ...payload: Uint8Array[]): Uint8Array {
  const body = concatBytes(...payload);
  return concatBytes(u32(body.length + 8), ascii(type), body);
}

function u64(value: number): Uint8Array {
  return concatBytes(u32(Math.floor(value / 2 ** 32)), u32(value % 2 ** 32));
}

function largeBox(type: string, ...payload: Uint8Array[]): Uint8Array {
  const body = concatBytes(...payload);
  return concatBytes(u32(1), ascii(type), u64(body.length + 16), body);
}

interface Mp4Variant {
  readonly zeroTkhdDimensions?: boolean;
  readonly longDuration?: boolean;
  readonly largeMediaBox?: boolean;
  readonly timecodeSample?: boolean;
  readonly mediaBytes?: number;
}

function buildMp4(width: number, height: number, frames: number, fps: number, faststart: boolean, variant: Mp4Variant = {}): Uint8Array {
  const { zeroTkhdDimensions = false, longDuration = false, largeMediaBox = false, timecodeSample = false, mediaBytes = 200 * 1024 } = variant;
  const timescale = fps * 1000;
  const duration = (frames / fps) * timescale;
  const ftyp = box('ftyp', ascii('isom'), u32(0), ascii('isomiso2avc1mp41'));
  const mdat = (largeMediaBox ? largeBox : box)('mdat', new Uint8Array(mediaBytes));
  const tkhdPayload = new Uint8Array(84);
  if (!zeroTkhdDimensions) {
    new DataView(tkhdPayload.buffer).setUint32(76, width << 16);
    new DataView(tkhdPayload.buffer).setUint32(80, height << 16);
  }
  const mdhd = longDuration
    ? box('mdhd', Uint8Array.of(1, 0, 0, 0), u64(0), u64(0), u32(timescale), u64(duration), u16(0x55c4), u16(0))
    : box('mdhd', new Uint8Array(4), u32(0), u32(0), u32(timescale), u32(duration), u16(0x55c4), u16(0));
  const avc1 = box(
    'avc1',
    new Uint8Array(6),
    u16(1),
    new Uint8Array(16),
    u16(width),
    u16(height),
    new Uint8Array(50),
  );
  const stsd = timecodeSample
    ? box('stsd', new Uint8Array(4), u32(2), box('tmcd', new Uint8Array(28)), avc1)
    : box('stsd', new Uint8Array(4), u32(1), avc1);
  const stts = box('stts', new Uint8Array(4), u32(1), u32(frames), u32(1000));
  const stbl = box('stbl', stsd, stts);
  const minfo = box('minf', stbl);
  const mdia = box('mdia', mdhd, minfo);
  const trak = box('trak', box('tkhd', tkhdPayload), mdia);
  const moov = box('moov', trak);
  return faststart ? concatBytes(ftyp, moov, mdat) : concatBytes(ftyp, mdat, moov);
}

describe('calibrated token estimation', () => {
  it('applies one conservative weight table regardless of model family or protocol', () => {
    expect(estimateTextTokens('abcd')).toBe(Math.ceil(4 * CHAR_WEIGHTS.asciiWord));
    expect(estimateTextTokens('你好')).toBe(Math.ceil(2 * CHAR_WEIGHTS.cjkIdeo));
    expect(estimateTextTokens('{"a":1}')).toBe(Math.ceil(CHAR_WEIGHTS.asciiWord + 6 * CHAR_WEIGHTS.asciiPunct));
    expect(estimateTextTokens('，')).toBe(Math.ceil(CHAR_WEIGHTS.fullPunct));
    expect(estimateTextTokens('🙂')).toBe(Math.ceil(CHAR_WEIGHTS.other));

    const messages = [createUserMessage('Read config.json and 返回结果')];
    const estimates = ['kimi-k3.1-pro', 'test-model-a', 'claude-opus-5-5', 'custom-model'].map((name) =>
      estimateRequestInputTokens({
        model: { spec: { provider: 'test', name } },
        protocol: { base: { name: 'openai' } },
        content: { messages },
      } as unknown as LlmRequest),
    );
    expect(new Set(estimates).size).toBe(1);
  });

  it('counts request scaffold, message envelopes, and tool-call envelopes', () => {
    const messages = [
      createUserMessage('Hi'),
      { role: 'assistant', content: [], toolCalls: [{ type: 'function', id: 'call_1', name: 'f', arguments: '{"a":1}' }] } satisfies Message,
      { role: 'tool', toolCallId: 'call_1', content: [{ type: 'text', text: 'ok' }] } satisfies Message,
    ];
    const request = {
      model: { spec: { provider: 'kimi', name: 'kimi-k3.1-pro' } },
      protocol: { base: { name: 'openai' } },
      content: { messages },
    } as unknown as LlmRequest;
    const expected =
      BASE_REQUEST_SCAFFOLD_TOKENS +
      (USER_TOOL_MESSAGE_ENVELOPE_TOKENS + estimateTextTokens('Hi')) +
      (ASSISTANT_MESSAGE_ENVELOPE_TOKENS + TOOL_CALL_ENVELOPE_TOKENS + estimateTextTokens('f') + estimateTextTokens('{"a":1}')) +
      (USER_TOOL_MESSAGE_ENVELOPE_TOKENS + estimateTextTokens('ok'));
    expect(estimateRequestInputTokens(request)).toBe(expected);
  });

  it('treats empty messages as zero overhead and skips stripped thinking history', () => {
    expect(estimateMessageTokens(createUserMessage(''))).toBe(0);
    expect(estimateMessageTokens({ role: 'assistant', content: [], toolCalls: [] })).toBe(0);
    const thinkMsg: Message = {
      role: 'assistant',
      content: [{ type: 'think', think: 'Let me think about this carefully.' }],
      toolCalls: [],
    };
    expect(estimateMessageTokens(thinkMsg, { keepThinking: false })).toBe(0);
    expect(estimateMessageTokens(thinkMsg, { keepThinking: true })).toBeGreaterThan(ASSISTANT_MESSAGE_ENVELOPE_TOKENS);
    const base = BASE_REQUEST_SCAFFOLD_TOKENS + USER_TOOL_MESSAGE_ENVELOPE_TOKENS + estimateTextTokens('Hi');
    expect(estimateRequestInputTokens({ model: { spec: { provider: 'kimi', name: 'kimi-k3' } }, protocol: { base: {} }, content: { messages: [createUserMessage('Hi')] } } as unknown as LlmRequest)).toBe(base);
  });

  it('computes image tokens with the 28px patch grid', () => {
    const sizes = [
      { w: 256, h: 256, expected: 102 },
      { w: 512, h: 512, expected: 363 },
      { w: 1000, h: 528, expected: 686 },
      { w: 1920, h: 1080, expected: 2693 },
      { w: 2048, h: 2048, expected: 5478 },
      { w: 3072, h: 3072, expected: 12102 },
    ];
    for (const s of sizes) {
      expect(estimateImageTokens({ width: s.w, height: s.h })).toBe(s.expected);
    }
  });

  it('computes exact sampled-frame and 4-frame-group video tokens including 8fps cap', () => {
    expect(estimateVideoTokens({ width: 256, height: 256, durationSeconds: 4, fps: 2 })).toBe(2 * 107 + 2);
    expect(estimateVideoTokens({ width: 448, height: 448, durationSeconds: 4, fps: 2, byteLength: 2180 })).toBe(2 * 263 + 2);
    expect(estimateVideoTokens({ width: 448, height: 448, durationSeconds: 4, fps: 2, byteLength: 1_570_174 })).toBe(2 * 263 + 2);
    expect(estimateVideoTokens({ width: 256, height: 256, durationSeconds: 4, fps: 24 })).toBe(8 * 107 + 2);
    expect(estimateVideoTokens({ width: 256, height: 256, durationSeconds: 60, fps: 2 })).toBe(30 * 107 + 2);
    expect(estimateVideoTokens({ width: 1280, height: 720, durationSeconds: 6, fps: 30 })).toBe(12 * (46 * 26 + 7) + 2);
    expect(estimateVideoTokens({ width: 640, height: 360, durationSeconds: 4, fps: 30 })).toBe(8 * (23 * 13 + 7) + 2);
    expect(estimateVideoTokens({ width: 256, height: 256, durationSeconds: 0.5, fps: 2 })).toBe(107 + 2);
  });

  it('parses MP4 metadata with moov at head or tail, including base64 tail sniffing', () => {
    for (const faststart of [true, false]) {
      const mp4 = buildMp4(1280, 720, 180, 30, faststart);
      const meta = sniffMp4Metadata(mp4);
      expect(meta?.width).toBe(1280);
      expect(meta?.height).toBe(720);
      expect(meta?.durationSeconds).toBeCloseTo(6, 6);
      expect(meta?.fps).toBeCloseTo(30, 6);

      const b64 = Buffer.from(mp4).toString('base64');
      expect(decodeBase64Bytes(b64)).toEqual(mp4);
      const fromUrl = sniffMediaMetadataFromDataUrl(`data:video/mp4;base64,${b64}`, 'video');
      expect(fromUrl?.width).toBe(1280);
      expect(fromUrl?.height).toBe(720);
      expect(fromUrl?.fps).toBeCloseTo(30, 6);
    }
  });

  it('reads MP4 dimensions from the video sample entry when tkhd dimensions are zero', () => {
    const meta = sniffMp4Metadata(buildMp4(1280, 720, 180, 30, true, { zeroTkhdDimensions: true }));
    expect(meta?.width).toBe(1280);
    expect(meta?.height).toBe(720);
    expect(meta?.durationSeconds).toBeCloseTo(6, 6);
    expect(meta?.fps).toBeCloseTo(30, 6);
  });

  it.each([
    { video: 'too large to be read whole, with its description at the end', faststart: false, variant: { mediaBytes: 3 * 1024 * 1024 } },
    { video: 'with a 64-bit media box before its description', faststart: false, variant: { largeMediaBox: true } },
    { video: 'with a 64-bit duration', faststart: true, variant: { longDuration: true } },
    { video: 'with a timecode sample before the picture', faststart: true, variant: { zeroTkhdDimensions: true, timecodeSample: true } },
  ])('estimates the tokens of a video $video', ({ faststart, variant }) => {
    const mp4 = buildMp4(1280, 720, 180, 30, faststart, variant);
    const metadata = sniffMediaMetadataFromDataUrl(`data:video/mp4;base64,${Buffer.from(mp4).toString('base64')}`, 'video');

    expect(metadata).toEqual({ width: 1280, height: 720, durationSeconds: 6, fps: 30, byteLength: mp4.length });
    expect(estimateVideoTokens(metadata!)).toBe(12 * (46 * 26 + 7) + 2);
  });

  it('sniffs PNG dimensions from data URLs and truncates text by calibrated token budget', () => {
    const png = concatBytes(ascii('\x89PNG\r\n\x1a\n'), new Uint8Array(8), u32(1000), u32(528));
    expect(sniffImageDimensions(png)).toEqual({ width: 1000, height: 528 });
    const b64 = Buffer.from(png).toString('base64');
    expect(sniffMediaMetadataFromDataUrl(`data:image/png;base64,${b64}`, 'image')).toMatchObject({ width: 1000, height: 528 });

    const text = 'The quick brown fox jumps over the lazy dog. '.repeat(40);
    const cut = truncateTextToTokens(text, 50);
    expect(estimateTextTokens(cut)).toBeLessThanOrEqual(50);
    expect(truncateTextToTokens(text, 50, true).endsWith('dog. ')).toBe(true);
  });

  it('anchors used context tokens on the latest assistant usage and estimates only the suffix', () => {
    const history: Message[] = [
      createUserMessage('first'),
      { role: 'assistant', content: [{ type: 'text', text: 'answer' }], toolCalls: [], attributes: { usage: { inputOther: 1000, output: 50, inputCacheRead: 2000, inputCacheCreation: 0 } } },
      { role: 'tool', toolCallId: 't1', content: [{ type: 'text', text: 'ok' }] },
    ];
    const anchored = estimateUsedContextTokens(history);
    expect(anchored).toBe(3050 + estimateMessageTokens(history[2]!));
    expect(estimateUsedContextTokens([createUserMessage('Hi')], { systemPrompt: 'sys' })).toBeGreaterThan(estimateTextTokens('Hi'));
  });

  it('anchors request input estimation on the latest assistant usage and estimates only the suffix', () => {
    const tail: Message = { role: 'tool', toolCallId: 't1', content: [{ type: 'text', text: 'ok' }] };
    const messages: Message[] = [
      createUserMessage('{"q":0}'.repeat(5_000)),
      {
        role: 'assistant',
        content: [{ type: 'text', text: '{"a":1}'.repeat(20_000) }],
        toolCalls: [],
        attributes: { usage: { inputOther: 30_000, output: 20_000, inputCacheCreation: 0 } },
      },
      tail,
    ];
    const request = {
      model: { spec: { provider: 'kimi', name: 'kimi-k3.1-pro' } },
      protocol: { base: { name: 'openai' } },
      profile: { systemPrompt: 'system prompt', tools: [] },
      content: { messages },
    } as unknown as LlmRequest;
    expect(estimateRequestInputTokens(request)).toBe(50_000 + estimateMessageTokens(tail));
  });

  it('keeps unanchored thinking tokens only when thinking keep is all and effort is enabled', () => {
    const messages: Message[] = [
      createUserMessage('Hi'),
      {
        role: 'assistant',
        content: [
          { type: 'think', think: 'Let me think about this carefully.' },
          { type: 'text', text: 'Hello' },
        ],
        toolCalls: [],
      },
    ];
    const requestWith = (thinking?: { keep: string; effort: string }): LlmRequest => ({
      model: { spec: { provider: 'kimi', name: 'kimi-k3.1-pro' }, thinking },
      protocol: { base: { name: 'openai' } },
      content: { messages },
    } as unknown as LlmRequest);

    const withoutThinking = estimateRequestInputTokens(requestWith());
    const withThinking = estimateRequestInputTokens(requestWith({ keep: 'all', effort: 'high' }));
    const effortOff = estimateRequestInputTokens(requestWith({ keep: 'all', effort: 'off' }));
    expect(withThinking).toBeGreaterThan(withoutThinking);
    expect(effortOff).toBe(withoutThinking);
  });
});
