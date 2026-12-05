import { describe, expect, it } from 'vitest';

import {
  ASSISTANT_MESSAGE_ENVELOPE_TOKENS,
  BASE_REQUEST_SCAFFOLD_TOKENS,
  USER_TOOL_MESSAGE_ENVELOPE_TOKENS,
  estimateImageTokens,
  estimateMessageTokens,
  estimateRequestInputTokens,
  estimateTextTokens,
  estimateUsedContextTokens,
  estimateVideoTokens,
  resolveEstimatorProfile,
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

function buildMp4(width: number, height: number, frames: number, fps: number, faststart: boolean, zeroTkhdDimensions = false): Uint8Array {
  const timescale = fps * 1000;
  const duration = (frames / fps) * timescale;
  const ftyp = box('ftyp', ascii('isom'), u32(0), ascii('isomiso2avc1mp41'));
  const mdat = box('mdat', new Uint8Array(200 * 1024));
  const tkhdPayload = new Uint8Array(84);
  if (!zeroTkhdDimensions) {
    new DataView(tkhdPayload.buffer).setUint32(76, width << 16);
    new DataView(tkhdPayload.buffer).setUint32(80, height << 16);
  }
  const mdhd = box('mdhd', new Uint8Array(4), u32(0), u32(0), u32(timescale), u32(duration), u16(0x55c4), u16(0));
  const avc1 = box(
    'avc1',
    new Uint8Array(6),
    u16(1),
    new Uint8Array(16),
    u16(width),
    u16(height),
    new Uint8Array(50),
  );
  const stsd = box('stsd', new Uint8Array(4), u32(1), avc1);
  const stts = box('stts', new Uint8Array(4), u32(1), u32(frames), u32(1000));
  const stbl = box('stbl', stsd, stts);
  const minfo = box('minf', stbl);
  const mdia = box('mdia', mdhd, minfo);
  const trak = box('trak', box('tkhd', tkhdPayload), mdia);
  const moov = box('moov', trak);
  return faststart ? concatBytes(ftyp, moov, mdat) : concatBytes(ftyp, mdat, moov);
}

describe('calibrated token estimation', () => {
  it('resolves estimator profiles by model family and protocol', () => {
    expect(resolveEstimatorProfile('kimi-k3.1-pro').id).toBe('kimi-k3');
    expect(resolveEstimatorProfile('coding-model-pro-1124').grid).toBe(28);
    expect(resolveEstimatorProfile('coding-model-1120').grid).toBe(42);
    expect(resolveEstimatorProfile('kimi-k2.8-highspeed').id).toBe('kimi-1120');
    expect(resolveEstimatorProfile('claude-opus-5-5').id).toBe('anthropic');
    expect(resolveEstimatorProfile('custom-model', 'anthropic').id).toBe('anthropic');
    expect(resolveEstimatorProfile('some-other-model').id).toBe('generic');
  });

  it('matches controlled text and envelope probes on Kimi coding models', () => {
    const kimi = resolveEstimatorProfile('kimi-k3.1-pro');
    const cases = [
      { name: 'minimal-hi', messages: [createUserMessage('Hi')], actual: 19 },
      { name: 'msgs-2', messages: [createUserMessage('Hello there'), { role: 'assistant', content: [{ type: 'text', text: 'Hi! How can I help?' }], toolCalls: [] } satisfies Message], actual: 44 },
      {
        name: 'tool-call-pair',
        messages: [
          createUserMessage('Hi'),
          { role: 'assistant', content: [], toolCalls: [{ type: 'function', id: 'call_1', name: 'f', arguments: '{"a":1}' }] } satisfies Message,
          { role: 'tool', toolCallId: 'call_1', content: [{ type: 'text', text: 'ok' }] } satisfies Message,
        ],
        actual: 91,
      },
      {
        name: 'mixed-code-zh',
        messages: [createUserMessage('// 读取配置文件并返回解析结果\nconst config = JSON.parse(fs.readFileSync(path, "utf8"));\n'.repeat(15).slice(0, 1000))],
        actual: 341,
      },
    ];
    for (const c of cases) {
      const request = {
        model: { spec: { provider: 'kimi', name: 'kimi-k3.1-pro' } },
        protocol: { base: { name: 'openai' } },
        content: { messages: c.messages },
      } as unknown as LlmRequest;
      const estimated = estimateRequestInputTokens(request, kimi);
      expect(Math.abs(estimated - c.actual) / c.actual, c.name).toBeLessThanOrEqual(0.12);
    }
  });

  it('treats empty messages as zero overhead and skips stripped thinking history', () => {
    const kimi = resolveEstimatorProfile('kimi-k3.1-pro');
    expect(estimateMessageTokens(createUserMessage(''), kimi)).toBe(0);
    expect(estimateMessageTokens({ role: 'assistant', content: [], toolCalls: [] }, kimi)).toBe(0);
    const thinkMsg: Message = {
      role: 'assistant',
      content: [{ type: 'think', think: 'Let me think about this carefully.' }],
      toolCalls: [],
    };
    expect(estimateMessageTokens(thinkMsg, kimi, { keepThinking: false })).toBe(0);
    expect(estimateMessageTokens(thinkMsg, kimi, { keepThinking: true })).toBeGreaterThan(ASSISTANT_MESSAGE_ENVELOPE_TOKENS);
    const base = BASE_REQUEST_SCAFFOLD_TOKENS + USER_TOOL_MESSAGE_ENVELOPE_TOKENS + estimateTextTokens('Hi', kimi);
    expect(estimateRequestInputTokens({ model: { spec: { provider: 'kimi', name: 'kimi-k3' } }, protocol: { base: {} }, content: { messages: [createUserMessage('Hi')] } } as unknown as LlmRequest, kimi)).toBe(base);
  });

  it('computes exact patch-grid image tokens for K3 and 1120 and area tokens for Claude', () => {
    const k3 = resolveEstimatorProfile('kimi-k3.1-pro');
    const m1120 = resolveEstimatorProfile('coding-model-1120');
    const claude = resolveEstimatorProfile('claude-opus-5-5');
    const sizes = [
      { w: 256, h: 256, k3: 102, m1120: 51 },
      { w: 512, h: 512, k3: 363, m1120: 171 },
      { w: 1000, h: 528, k3: 686, m1120: 314 },
      { w: 1920, h: 1080, k3: 2693, m1120: 1198 },
      { w: 2048, h: 2048, k3: 5478, m1120: 2403 },
      { w: 3072, h: 3072, k3: 12102, m1120: 5478 },
    ];
    for (const s of sizes) {
      expect(estimateImageTokens({ width: s.w, height: s.h }, k3)).toBe(s.k3);
      expect(estimateImageTokens({ width: s.w, height: s.h }, m1120)).toBe(s.m1120);
    }
    expect(estimateImageTokens({ width: 1000, height: 750 }, claude)).toBe(1000);
    expect(estimateImageTokens({ width: 2000, height: 1500 }, claude)).toBe(Math.ceil((Math.floor(2000 * Math.sqrt(1_150_000 / 3_000_000)) * Math.floor(1500 * Math.sqrt(1_150_000 / 3_000_000))) / 750));
  });

  it('computes exact sampled-frame and 4-frame-group video tokens including 8fps cap', () => {
    const k3 = resolveEstimatorProfile('kimi-k3.1-pro');
    const m1120 = resolveEstimatorProfile('coding-model-1120');
    expect(estimateVideoTokens({ width: 256, height: 256, durationSeconds: 4, fps: 2 }, k3)).toBe(2 * 107 + 2);
    expect(estimateVideoTokens({ width: 448, height: 448, durationSeconds: 4, fps: 2, byteLength: 2180 }, k3)).toBe(2 * 263 + 2);
    expect(estimateVideoTokens({ width: 448, height: 448, durationSeconds: 4, fps: 2, byteLength: 1_570_174 }, k3)).toBe(2 * 263 + 2);
    expect(estimateVideoTokens({ width: 256, height: 256, durationSeconds: 4, fps: 24 }, k3)).toBe(8 * 107 + 2);
    expect(estimateVideoTokens({ width: 256, height: 256, durationSeconds: 60, fps: 2 }, k3)).toBe(30 * 107 + 2);
    expect(estimateVideoTokens({ width: 1280, height: 720, durationSeconds: 6, fps: 30 }, k3)).toBe(12 * (46 * 26 + 7) + 2);
    expect(estimateVideoTokens({ width: 640, height: 360, durationSeconds: 4, fps: 30 }, k3)).toBe(8 * (23 * 13 + 7) + 2);
    expect(estimateVideoTokens({ width: 448, height: 448, durationSeconds: 4, fps: 2 }, m1120)).toBe(2 * 128 + 2);
    expect(estimateVideoTokens({ width: 256, height: 256, durationSeconds: 0.5, fps: 2 }, k3)).toBe(107 + 2);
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
    const meta = sniffMp4Metadata(buildMp4(1280, 720, 180, 30, true, true));
    expect(meta?.width).toBe(1280);
    expect(meta?.height).toBe(720);
    expect(meta?.durationSeconds).toBeCloseTo(6, 6);
    expect(meta?.fps).toBeCloseTo(30, 6);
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
});
