import { describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ContentBlockSchema } from '@modelcontextprotocol/sdk/types.js';
import { Jimp } from 'jimp';

import { renderToolResultForModel } from '#/agent/contextMemory/toolResultRender';
import { convertMCPContentBlock, mcpResultToExecutableOutput } from '#/agent/mcp/output';
import { createMcpTool } from '#/agent/mcp/tools/mcp';
import { sniffImageDimensions } from '#/agent/media/file-type';
import { ITelemetryService, type TelemetryProperties } from '#/app/telemetry/telemetry';
import { StdioMcpClient } from '#/mcpCore/client-stdio';
import { HostProcessService } from '#/os/backends/host/hostProcessService';
import { HostFileSystem } from '#/os/backends/host/hostFsService';
import { FakeEnvironment } from '#/environment/fakeEnvironment';
import type { MCPClient, MCPContentBlock, MCPToolResult } from '#/mcpCore/types';
import type { ToolExecution } from '#/tool/toolContract';
import { type ContentPart } from '#/human/llm/message';

import { structuredContentStdioServer } from '../../mcpCore/stubs';

function modelText(result: Awaited<ReturnType<typeof mcpResultToExecutableOutput>>): string {
  return renderToolResultForModel(result)
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('\n');
}

function isPromiseLike(
  value: ToolExecution | Promise<ToolExecution>,
): value is Promise<ToolExecution> {
  return typeof (value as Promise<ToolExecution>).then === 'function';
}

function parseResultExtras(output: string | ContentPart[]): Record<string, unknown> {
  const text =
    typeof output === 'string'
      ? output
      : output.map((part) => (part.type === 'text' ? part.text : '')).join('\n');
  const json = /<mcp-result-extras>\n([\s\S]*?)\n<\/mcp-result-extras>/.exec(text)?.[1];
  if (json === undefined) throw new Error('Expected model-visible MCP result extras');
  return JSON.parse(json) as Record<string, unknown>;
}

function assertValidMcpBlock<T extends MCPContentBlock>(block: T): T {
  const parsed = ContentBlockSchema.safeParse(block);
  if (!parsed.success) {
    throw new Error(`fixture is not a valid MCP ContentBlock: ${parsed.error.message}`);
  }
  return block;
}

interface TelemetryRecord {
  readonly event: string;
  readonly properties: Readonly<Record<string, unknown>> | undefined;
}

function recordingTelemetry(records: TelemetryRecord[]): ITelemetryService {
  const telemetry: ITelemetryService = {
    _serviceBrand: undefined,
    track(event, properties) {
      records.push({ event, properties });
    },
    track2(event, properties) {
      records.push({ event, properties: properties as TelemetryProperties });
    },
    withContext: () => telemetry,
    setContext: () => {},
    getContext: () => ({}),
    addAppender: () => ({ dispose: () => {} }),
    removeAppender: () => {},
    setEnabled: () => {},
    flush: async () => {},
    shutdown: async () => {},
  };
  return telemetry;
}

describe('convertMCPContentBlock', () => {
  test('converts text block to TextPart', () => {
    const block: MCPContentBlock = { type: 'text', text: 'hello' };
    expect(convertMCPContentBlock(block)).toEqual({ type: 'text', text: 'hello' });
  });

  test('converts image block with mimeType to image data URI', () => {
    const block: MCPContentBlock = { type: 'image', data: 'AAA', mimeType: 'image/jpeg' };
    expect(convertMCPContentBlock(block)).toEqual({
      type: 'image_url',
      imageUrl: { url: 'data:image/jpeg;base64,AAA' },
    });
  });

  test('image block without mimeType defaults to image/png', () => {
    const block: MCPContentBlock = { type: 'image', data: 'AAA' };
    expect(convertMCPContentBlock(block)).toEqual({
      type: 'image_url',
      imageUrl: { url: 'data:image/png;base64,AAA' },
    });
  });

  test('converts audio block to AudioURLPart with audio/mpeg default', () => {
    const block: MCPContentBlock = { type: 'audio', data: 'BBB' };
    expect(convertMCPContentBlock(block)).toEqual({
      type: 'audio_url',
      audioUrl: { url: 'data:audio/mpeg;base64,BBB' },
    });
  });

  test('converts audio block with custom mimeType', () => {
    const block: MCPContentBlock = { type: 'audio', data: 'BBB', mimeType: 'audio/wav' };
    expect(convertMCPContentBlock(block)).toEqual({
      type: 'audio_url',
      audioUrl: { url: 'data:audio/wav;base64,BBB' },
    });
  });

  test('converts text EmbeddedResource to TextPart', () => {
    const block = assertValidMcpBlock({
      type: 'resource',
      resource: {
        uri: 'file:///project/src/main.rs',
        mimeType: 'text/x-rust',
        text: 'fn main() {}',
      },
    });
    expect(convertMCPContentBlock(block)).toEqual({ type: 'text', text: 'fn main() {}' });
  });

  test('text EmbeddedResource preserves text regardless of mimeType', () => {
    const block = assertValidMcpBlock({
      type: 'resource',
      resource: { uri: 'file:///x.json', mimeType: 'application/json', text: '{"a":1}' },
    });
    expect(convertMCPContentBlock(block)).toEqual({ type: 'text', text: '{"a":1}' });
  });

  test('converts blob EmbeddedResource with image/* mimeType to ImageURLPart', () => {
    const block = assertValidMcpBlock({
      type: 'resource',
      resource: { uri: 'file:///pic.webp', mimeType: 'image/webp', blob: 'III' },
    });
    expect(convertMCPContentBlock(block)).toEqual({
      type: 'image_url',
      imageUrl: { url: 'data:image/webp;base64,III' },
    });
  });

  test('converts blob EmbeddedResource with audio/* mimeType to AudioURLPart', () => {
    const block = assertValidMcpBlock({
      type: 'resource',
      resource: { uri: 'file:///clip.wav', mimeType: 'audio/wav', blob: 'AUD' },
    });
    expect(convertMCPContentBlock(block)).toEqual({
      type: 'audio_url',
      audioUrl: { url: 'data:audio/wav;base64,AUD' },
    });
  });

  test('converts blob EmbeddedResource with video/* mimeType to VideoURLPart', () => {
    const block = assertValidMcpBlock({
      type: 'resource',
      resource: { uri: 'file:///clip.mp4', mimeType: 'video/mp4', blob: 'VID' },
    });
    expect(convertMCPContentBlock(block)).toEqual({
      type: 'video_url',
      videoUrl: { url: 'data:video/mp4;base64,VID' },
    });
  });

  test('replaces a blob EmbeddedResource with unsupported mimeType with a drop notice', () => {
    const block = assertValidMcpBlock({
      type: 'resource',
      resource: { uri: 'file:///doc.pdf', mimeType: 'application/pdf', blob: 'XXX' },
    });
    const part = convertMCPContentBlock(block);
    expect(part?.type).toBe('text');
    const text = (part as { text: string }).text;
    expect(text).toContain('MCP content dropped');
    expect(text).toContain('application/pdf');
    expect(text).toContain('file:///doc.pdf');
  });

  test('blob EmbeddedResource defaults to application/octet-stream in the drop notice', () => {
    const block = assertValidMcpBlock({
      type: 'resource',
      resource: { uri: 'file:///unknown', blob: 'XXX' },
    });
    const part = convertMCPContentBlock(block);
    expect(part?.type).toBe('text');
    const text = (part as { text: string }).text;
    expect(text).toContain('MCP content dropped');
    expect(text).toContain('application/octet-stream');
    expect(text).toContain('file:///unknown');
  });

  test('replaces a resource block missing the resource field with a drop notice', () => {
    const block = { type: 'resource' } as MCPContentBlock;
    const part = convertMCPContentBlock(block);
    expect(part?.type).toBe('text');
    const text = (part as { text: string }).text;
    expect(text).toContain('MCP content dropped');
    expect(text).toContain('"resource"');
  });

  test('converts resource_link with image/* mimeType to ImageURLPart with URL', () => {
    const block = assertValidMcpBlock({
      type: 'resource_link',
      name: 'img.png',
      uri: 'https://example.com/img.png',
      mimeType: 'image/png',
    });
    expect(convertMCPContentBlock(block)).toEqual({
      type: 'image_url',
      imageUrl: { url: 'https://example.com/img.png' },
    });
  });

  test('replaces a resource_link whose declared image format is unsupported with a notice', () => {
    const block = assertValidMcpBlock({
      type: 'resource_link',
      name: 'img.avif',
      uri: 'https://example.com/img.avif',
      mimeType: 'image/avif',
    });
    const part = convertMCPContentBlock(block);
    expect(part?.type).toBe('text');
    const text = (part as { text: string }).text;
    expect(text).toContain('image/avif');
    expect(text).toContain('https://example.com/img.avif');
  });

  test('keeps a resource_link image the bound provider accepts', () => {
    const block = assertValidMcpBlock({
      type: 'resource_link',
      name: 'photo.heic',
      uri: 'https://example.com/photo.heic',
      mimeType: 'image/heic',
    });
    expect(convertMCPContentBlock(block, 'kimi')).toEqual({
      type: 'image_url',
      imageUrl: { url: 'https://example.com/photo.heic' },
    });
    expect(convertMCPContentBlock(block).type).toBe('text');
  });

  test('converts resource_link with audio/* mimeType to AudioURLPart with URL', () => {
    const block = assertValidMcpBlock({
      type: 'resource_link',
      name: 'audio.mp3',
      uri: 'https://example.com/audio.mp3',
      mimeType: 'audio/mpeg',
    });
    expect(convertMCPContentBlock(block)).toEqual({
      type: 'audio_url',
      audioUrl: { url: 'https://example.com/audio.mp3' },
    });
  });

  test('converts resource_link with video/* mimeType to VideoURLPart with URL', () => {
    const block = assertValidMcpBlock({
      type: 'resource_link',
      name: 'video.mp4',
      uri: 'https://example.com/video.mp4',
      mimeType: 'video/mp4',
    });
    expect(convertMCPContentBlock(block)).toEqual({
      type: 'video_url',
      videoUrl: { url: 'https://example.com/video.mp4' },
    });
  });

  test('replaces a resource_link with unsupported mimeType with a drop notice carrying the uri', () => {
    const block = assertValidMcpBlock({
      type: 'resource_link',
      name: 'file.bin',
      uri: 'https://example.com/file.bin',
      mimeType: 'application/octet-stream',
    });
    const part = convertMCPContentBlock(block);
    expect(part?.type).toBe('text');
    const text = (part as { text: string }).text;
    expect(text).toContain('MCP content dropped');
    expect(text).toContain('application/octet-stream');
    expect(text).toContain('https://example.com/file.bin');
  });

  test('replaces an unknown block type with a drop notice', () => {
    const block: MCPContentBlock = { type: 'fancy_new_type', text: 'whatever' };
    const part = convertMCPContentBlock(block);
    expect(part?.type).toBe('text');
    const text = (part as { text: string }).text;
    expect(text).toContain('MCP content dropped');
    expect(text).toContain('"fancy_new_type"');
  });

  test('replaces a text block missing the text field with a drop notice', () => {
    const block: MCPContentBlock = { type: 'text' };
    const part = convertMCPContentBlock(block);
    expect(part?.type).toBe('text');
    const text = (part as { text: string }).text;
    expect(text).toContain('MCP content dropped');
    expect(text).toContain('"text"');
  });

  test('replaces an image block missing the data field with a drop notice', () => {
    const block: MCPContentBlock = { type: 'image', mimeType: 'image/png' };
    const part = convertMCPContentBlock(block);
    expect(part?.type).toBe('text');
    const text = (part as { text: string }).text;
    expect(text).toContain('MCP content dropped');
    expect(text).toContain('"image"');
  });

  test('replaces an audio block missing the data field with a drop notice', () => {
    const block: MCPContentBlock = { type: 'audio', mimeType: 'audio/wav' };
    const part = convertMCPContentBlock(block);
    expect(part?.type).toBe('text');
    const text = (part as { text: string }).text;
    expect(text).toContain('MCP content dropped');
    expect(text).toContain('"audio"');
  });

  test('replaces a resource block with an empty resource object with a drop notice', () => {
    const block = { type: 'resource', resource: {} } as MCPContentBlock;
    const part = convertMCPContentBlock(block);
    expect(part?.type).toBe('text');
    const text = (part as { text: string }).text;
    expect(text).toContain('MCP content dropped');
    expect(text).toContain('carried no text or blob payload');
  });

  test('replaces a resource_link with an empty uri with a drop notice', () => {
    const block = assertValidMcpBlock({
      type: 'resource_link',
      name: 'empty',
      uri: '',
      mimeType: 'image/png',
    });
    const part = convertMCPContentBlock(block);
    expect(part?.type).toBe('text');
    const text = (part as { text: string }).text;
    expect(text).toContain('MCP content dropped');
    expect(text).toContain('empty uri');
  });
});

describe('mcpResultToExecutableOutput', () => {
  function result(content: MCPContentBlock[], isError = false): MCPToolResult {
    return { content, isError };
  }

  test('collapses a single text part into a plain string', async () => {
    const out = await mcpResultToExecutableOutput(
      result([{ type: 'text', text: 'hello' }]),
      'mcp__s__t',
    );
    expect(out).toEqual({ output: 'hello' });
  });

  test('delivers an inline image the bound provider accepts instead of a notice', async () => {
    const heic = Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]);
    const block = { type: 'image', data: heic.toString('base64'), mimeType: 'image/heic' };
    const accepted = await mcpResultToExecutableOutput(result([block]), 'mcp__s__t', {
      providerType: 'kimi',
    });
    const parts = accepted.output as ContentPart[];
    expect(parts.some((part) => part.type === 'image_url')).toBe(true);

    const refused = await mcpResultToExecutableOutput(result([block]), 'mcp__s__t');
    expect(JSON.stringify(refused.output)).toContain('unsupported image format image/heic');
  });

  test('propagates isError=true on the success-shape return', async () => {
    const out = await mcpResultToExecutableOutput(
      result([{ type: 'text', text: 'oops' }], true),
      'mcp__s__t',
    );
    expect(out).toEqual({ output: 'oops', isError: true });
  });

  test('omits structuredContent when a text block already carries its serialization', async () => {
    const out = await mcpResultToExecutableOutput(
      {
        content: [{ type: 'text', text: '{"foo":1}' }],
        isError: false,
        structuredContent: { foo: 1 },
        _meta: { bar: 2 },
      },
      'mcp__s__t',
    );
    const parts = out.output as ContentPart[];
    const joined = parts.map((p) => (p.type === 'text' ? p.text : '')).join('');
    expect(joined).not.toContain('"structuredContent"');
    expect(joined).toContain('<mcp-result-extras>');
    expect(joined).toContain('"_meta":{"bar":2}');
    expect(out.isError).toBeUndefined();
  });

  test('omits structuredContent for dual-emit servers even when the serialized text is reformatted', async () => {
    const out = await mcpResultToExecutableOutput(
      {
        content: [{ type: 'text', text: '{\n  "total": 1,\n  "rows": [ { "id": 1 } ]\n}' }],
        isError: false,
        structuredContent: { rows: [{ id: 1 }], total: 1 },
      },
      'mcp__s__t',
    );
    expect(out.output).toBe('{\n  "total": 1,\n  "rows": [ { "id": 1 } ]\n}');
  });

  test('preserves both values when parsing the text would round a number', async () => {
    const text = '{"id":9007199254740993}';
    const out = await mcpResultToExecutableOutput(
      {
        content: [{ type: 'text', text }],
        isError: false,
        structuredContent: { id: 9007199254740992 },
      },
      'mcp__s__t',
    );

    expect(out.output).toContainEqual({ type: 'text', text });
    expect(parseResultExtras(out.output)['structuredContent']).toEqual({ id: 9007199254740992 });
  });

  test.each([
    { difference: 'value', text: '{"count":1}', structuredContent: { count: 2 } },
    { difference: 'type', text: '{"id":"1"}', structuredContent: { id: 1 } },
    { difference: 'array order', text: '{"ids":[2,1]}', structuredContent: { ids: [1, 2] } },
    { difference: 'extra field', text: '{"id":1}', structuredContent: { id: 1, name: 'Example' } },
    { difference: 'null', text: '{"value":"none"}', structuredContent: { value: null } },
    {
      difference: 'non-JSON wrapper',
      text: '```json\n{"id":1}\n```',
      structuredContent: { id: 1 },
    },
  ])(
    'keeps text and structured data with a $difference difference',
    async ({ text, structuredContent }) => {
      const out = await mcpResultToExecutableOutput(
        {
          content: [{ type: 'text', text }],
          isError: false,
          structuredContent,
        },
        'mcp__s__t',
      );

      expect(out.output).toContainEqual({ type: 'text', text });
      expect(parseResultExtras(out.output)['structuredContent']).toEqual(structuredContent);
    },
  );

  test('keeps explanatory blocks when another text block contains the complete JSON', async () => {
    const content: { type: 'text'; text: string }[] = [
      { type: 'text', text: 'Found 1 row.' },
      { type: 'text', text: '{"rows":[1]}' },
      { type: 'text', text: 'More rows are available.' },
    ];
    const out = await mcpResultToExecutableOutput(
      {
        content,
        isError: false,
        structuredContent: { rows: [1] },
      },
      'mcp__s__t',
    );

    expect(out.output).toEqual(content);
  });

  test('keeps structured error details and the tool error status', async () => {
    const out = await mcpResultToExecutableOutput(
      {
        content: [{ type: 'text', text: 'Request failed.' }],
        isError: true,
        structuredContent: { code: 'EXAMPLE_ERROR', retryable: false },
      },
      'mcp__s__t',
    );

    expect(out.isError).toBe(true);
    expect(parseResultExtras(out.output)['structuredContent']).toEqual({
      code: 'EXAMPLE_ERROR',
      retryable: false,
    });
  });

  test('does not let a dropped-content notice hide structured data', async () => {
    const out = await mcpResultToExecutableOutput(
      {
        content: [{ type: 'example-unsupported' }],
        isError: false,
        structuredContent: { id: 'EXAMPLE_RECORD' },
      },
      'mcp__s__t',
    );

    expect(parseResultExtras(out.output)['structuredContent']).toEqual({ id: 'EXAMPLE_RECORD' });
    expect(JSON.stringify(out.output)).toContain('MCP content dropped');
  });

  test('preserves structured values alongside a human-readable rendering', async () => {
    const text =
      'Project: Example Project [example-project]\n' +
      'Description: none\n' +
      'Timeline: 1920x1080 @ 30fps | durationInFrames=0\n' +
      'Assets: total=0';
    const out = await mcpResultToExecutableOutput(
      {
        content: [{ type: 'text', text }],
        isError: false,
        structuredContent: {
          project: { id: 'example-project', name: 'Example Project', description: null },
          timeline: { width: 1920, height: 1080, fps: 30, durationInFrames: 0 },
          assets: { total: 0 },
        },
      },
      'mcp__s__t',
    );
    expect(out.output).toContainEqual({ type: 'text', text });
    expect(parseResultExtras(out.output)['structuredContent']).toEqual({
      project: { id: 'example-project', name: 'Example Project', description: null },
      timeline: { width: 1920, height: 1080, fps: 30, durationInFrames: 0 },
      assets: { total: 0 },
    });
  });

  test('preserves structured records alongside a prose summary', async () => {
    const out = await mcpResultToExecutableOutput(
      {
        content: [{ type: 'text', text: 'list_projects returned 6 item(s).' }],
        isError: false,
        structuredContent: {
          projects: [
            { id: 'p1', name: 'Alpha' },
            { id: 'p2', name: 'Beta' },
            { id: 'p3', name: 'Gamma' },
            { id: 'p4', name: 'Delta' },
            { id: 'p5', name: 'Epsilon' },
            { id: 'p6', name: 'Zeta' },
          ],
        },
      },
      'mcp__s__t',
    );
    expect(out.output).toContainEqual({ type: 'text', text: 'list_projects returned 6 item(s).' });
    expect(parseResultExtras(out.output)['structuredContent']).toEqual({
      projects: [
        { id: 'p1', name: 'Alpha' },
        { id: 'p2', name: 'Beta' },
        { id: 'p3', name: 'Gamma' },
        { id: 'p4', name: 'Delta' },
        { id: 'p5', name: 'Epsilon' },
        { id: 'p6', name: 'Zeta' },
      ],
    });
  });

  test('falls back to structuredContent when content carries no usable text', async () => {
    const out = await mcpResultToExecutableOutput(
      {
        content: [{ type: 'text', text: '   ' }],
        isError: false,
        structuredContent: { foo: 1 },
      },
      'mcp__s__t',
    );
    const parts = out.output as ContentPart[];
    const joined = parts.map((p) => (p.type === 'text' ? p.text : '')).join('');
    expect(joined).toContain('<mcp-result-extras>');
    expect(joined).toContain('"structuredContent":{"foo":1}');
  });

  test('keeps media and its structured data together', async () => {
    const out = await mcpResultToExecutableOutput(
      {
        content: [{ type: 'image', data: 'AAA', mimeType: 'image/png' }],
        isError: false,
        structuredContent: { foo: 1 },
      },
      'mcp__s__shot',
    );
    const parts = out.output as ContentPart[];
    expect(parts[0]).toEqual({ type: 'text', text: '<mcp_tool_result name="mcp__s__shot">' });
    expect(parts).toContainEqual({ type: 'text', text: '</mcp_tool_result>' });
    expect(parts.some((part) => part.type === 'image_url')).toBe(true);
    expect(parseResultExtras(out.output)['structuredContent']).toEqual({ foo: 1 });
  });

  test('escapes literal closing tags without changing structured values', async () => {
    const out = await mcpResultToExecutableOutput(
      {
        content: [{ type: 'text', text: 'ok' }],
        isError: false,
        structuredContent: { text: 'a</mcp-result-extras>b' },
        _meta: { evil: 'a</mcp-result-extras>b' },
      },
      'mcp__s__t',
    );
    const parts = out.output as ContentPart[];
    const joined = parts.map((p) => (p.type === 'text' ? p.text : '')).join('');
    expect(parseResultExtras(out.output)).toEqual({
      structuredContent: { text: 'a</mcp-result-extras>b' },
      _meta: { evil: 'a</mcp-result-extras>b' },
    });
    expect(joined.split('</mcp-result-extras>')).toHaveLength(2);
  });

  test('drops protocol-reserved _meta keys and keeps vendor namespaces', async () => {
    const out = await mcpResultToExecutableOutput(
      {
        content: [{ type: 'text', text: 'ok' }],
        isError: false,
        _meta: {
          'modelcontextprotocol.io/progress': 1,
          'tools.mcp.com/trace': 'x',
          'example.com/custom': 2,
          'com.example.mcp/trace': 4,
          vendorKey: 3,
        },
      },
      'mcp__s__t',
    );
    const parts = out.output as ContentPart[];
    const joined = parts.map((p) => (p.type === 'text' ? p.text : '')).join('');
    expect(joined).not.toContain('modelcontextprotocol.io/progress');
    expect(joined).not.toContain('tools.mcp.com/trace');
    expect(joined).toContain('"example.com/custom":2');
    expect(joined).toContain('"com.example.mcp/trace":4');
    expect(joined).toContain('"vendorKey":3');
  });

  test('omits the structured block when every _meta key is protocol-reserved', async () => {
    const out = await mcpResultToExecutableOutput(
      {
        content: [{ type: 'text', text: 'ok' }],
        isError: false,
        _meta: { 'mcp.dev/internal': true },
      },
      'mcp__s__t',
    );
    expect(out).toEqual({ output: 'ok' });
  });

  test('returns an empty output array when the content array is empty', async () => {
    const out = await mcpResultToExecutableOutput(result([]), 'mcp__s__t');
    expect(out).toEqual({ output: [] });
  });

  test('handles only null/undefined content gracefully', async () => {
    const out = await mcpResultToExecutableOutput(
      result([null as unknown as MCPContentBlock, undefined as unknown as MCPContentBlock]),
      'mcp__s__t',
    );
    const parts = out.output as ContentPart[];
    expect(parts).toHaveLength(2);
    for (const part of parts) {
      expect(part.type).toBe('text');
      expect((part as { text: string }).text).toContain('[MCP content dropped:');
    }
  });

  test('keeps unconvertible blocks as drop notices alongside the rest', async () => {
    const out = await mcpResultToExecutableOutput(
      result([
        { type: 'text', text: 'kept' },
        { type: 'fancy_new_type', text: 'dropped' },
      ]),
      'mcp__s__t',
    );
    const parts = out.output as ContentPart[];
    expect(parts[0]).toEqual({ type: 'text', text: 'kept' });
    const notice = parts[1];
    expect(notice?.type).toBe('text');
    const text = (notice as { text: string }).text;
    expect(text).toContain('MCP content dropped');
    expect(text).toContain('"fancy_new_type"');
  });

  test('wraps media-only output in mcp_tool_result tags using the qualified name', async () => {
    const out = await mcpResultToExecutableOutput(
      result([{ type: 'image', data: 'AAA', mimeType: 'image/png' }]),
      'mcp__github__create_pr',
    );
    expect(out.isError).toBeUndefined();
    expect(out.output).toEqual([
      { type: 'text', text: '<mcp_tool_result name="mcp__github__create_pr">' },
      { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAA' } },
      { type: 'text', text: '</mcp_tool_result>' },
    ]);
  });

  test('does NOT wrap when a non-empty text part accompanies the media', async () => {
    const out = await mcpResultToExecutableOutput(
      result([
        { type: 'text', text: 'caption' },
        { type: 'image', data: 'AAA', mimeType: 'image/png' },
      ]),
      'mcp__s__t',
    );
    expect(out.output).toEqual([
      { type: 'text', text: 'caption' },
      { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAA' } },
    ]);
  });

  test('an empty-text companion still triggers the wrap', async () => {
    const out = await mcpResultToExecutableOutput(
      result([
        { type: 'text', text: '' },
        { type: 'image', data: 'AAA', mimeType: 'image/png' },
      ]),
      'mcp__s__t',
    );
    const parts = out.output as ContentPart[];
    expect(parts[0]).toEqual({ type: 'text', text: '<mcp_tool_result name="mcp__s__t">' });
    expect(parts.at(-1)).toEqual({ type: 'text', text: '</mcp_tool_result>' });
  });

  test('passes oversized text through untouched for the truncation pipeline to shape', async () => {
    const out = await mcpResultToExecutableOutput(
      result([{ type: 'text', text: 'x'.repeat(100_001) }]),
      'mcp__s__t',
    );
    expect(out.output).toBe('x'.repeat(100_001));
    expect(out.truncated).toBeUndefined();
    expect(out.spill).toBeUndefined();
  });

  test('hoists binary drop notices into the spill suffix', async () => {
    const out = await mcpResultToExecutableOutput(
      result([
        { type: 'text', text: 'x'.repeat(100_001) },
        { type: 'image', data: 'y'.repeat(14 * 1024 * 1024), mimeType: 'image/png' },
      ]),
      'mcp__s__t',
    );
    expect(out.truncated).toBe(true);
    expect(out.spill?.suffix).toContain('image_url dropped');
    const parts = out.output as ContentPart[];
    expect(parts[0]).toEqual({ type: 'text', text: 'x'.repeat(100_001) });
    expect(parts.some((p) => p.type === 'text' && p.text.includes('image_url dropped'))).toBe(true);
  });

  test('attaches binary drop notices via spill.suffix even without text truncation', async () => {
    const out = await mcpResultToExecutableOutput(
      result([{ type: 'image', data: 'y'.repeat(14 * 1024 * 1024), mimeType: 'image/png' }]),
      'mcp__s__t',
    );
    expect(out.truncated).toBe(true);
    expect(out.spill?.suffix).toContain('image_url dropped');
  });

  test('drops oversized binary parts in favor of a per-part notice without touching the text budget', async () => {
    const huge = 'x'.repeat(14 * 1024 * 1024);
    const out = await mcpResultToExecutableOutput(
      result([{ type: 'image', data: huge, mimeType: 'image/png' }]),
      'mcp__s__big',
    );
    const parts = out.output as ContentPart[];
    expect(parts).toHaveLength(4);
    expect(parts[0]).toEqual({ type: 'text', text: '<mcp_tool_result name="mcp__s__big">' });
    expect(parts[1]?.type).toBe('text');
    expect((parts[1] as { text: string }).text).toContain('image_url dropped');
    expect((parts[1] as { text: string }).text).toContain('10 MB per-part limit');
    expect(parts[2]).toEqual({ type: 'text', text: '</mcp_tool_result>' });
    const joined = parts.map((p) => (p.type === 'text' ? p.text : '')).join('');
    expect(joined).not.toContain('Output truncated');
    expect(out.truncated).toBe(true);
  });

  test('binary part within the per-part cap survives intact alongside oversized text', async () => {
    const out = await mcpResultToExecutableOutput(
      result([
        { type: 'text', text: 'A'.repeat(100_000) },
        { type: 'image', data: 'B'.repeat(500_000), mimeType: 'image/png' },
      ]),
      'mcp__s__t',
    );
    expect(out.output).toEqual([
      { type: 'text', text: 'A'.repeat(100_000) },
      { type: 'image_url', imageUrl: { url: 'data:image/png;base64,' + 'B'.repeat(500_000) } },
    ]);
    expect(out.truncated).toBeUndefined();
  });

  test('downsamples an oversized real image instead of leaving it full-size', async () => {
    const big = Buffer.from(
      await new Jimp({ width: 3600, height: 1800, color: 0x3366ccff }).getBuffer('image/png'),
    ).toString('base64');

    const out = await mcpResultToExecutableOutput(
      result([{ type: 'image', data: big, mimeType: 'image/png' }]),
      'mcp__s__shot',
    );

    const parts = out.output as ContentPart[];
    const imagePart = parts.find((p) => p.type === 'image_url');
    expect(imagePart).toBeDefined();
    const match = /^data:(image\/[a-z]+);base64,(.+)$/.exec(
      (imagePart as { imageUrl: { url: string } }).imageUrl.url,
    );
    expect(match).not.toBeNull();
    const dims = sniffImageDimensions(Buffer.from(match![2]!, 'base64'));
    expect(Math.max(dims!.width, dims!.height)).toBeLessThanOrEqual(3000);
    const joined = parts.map((p) => (p.type === 'text' ? p.text : '')).join('');
    expect(joined).not.toContain('image_url dropped');
  });

  test('annotates a downsampled image with a caption and a readable original', async () => {
    const bigBytes = Buffer.from(
      await new Jimp({ width: 3600, height: 1800, color: 0x3366ccff }).getBuffer('image/png'),
    );

    const out = await mcpResultToExecutableOutput(
      result([{ type: 'image', data: bigBytes.toString('base64'), mimeType: 'image/png' }]),
      'mcp__s__shot',
    );

    const parts = out.output as ContentPart[];
    const caption = modelText(out);
    expect(caption).toContain('Image compressed');
    expect(caption).toContain('3600x1800');
    expect(parts.some((p) => p.type === 'image_url')).toBe(true);

    const pathMatch = /saved at "([^"]+)"/.exec(caption!);
    expect(pathMatch).not.toBeNull();
    const persisted = await readFile(pathMatch![1]!);
    expect(persisted.equals(bigBytes)).toBe(true);
    await unlink(pathMatch![1]!).catch(() => {});
  });

  test('adds no caption for an image that passes through unchanged', async () => {
    const small = Buffer.from(
      await new Jimp({ width: 32, height: 32, color: 0x3366ccff }).getBuffer('image/png'),
    ).toString('base64');

    const out = await mcpResultToExecutableOutput(
      result([{ type: 'image', data: small, mimeType: 'image/png' }]),
      'mcp__s__shot',
    );

    expect(modelText(out)).not.toContain('Image compressed');
  });

  test('reports MCP image compression telemetry with the MCP tool-result source', async () => {
    const records: TelemetryRecord[] = [];
    const big = Buffer.from(
      await new Jimp({ width: 3600, height: 1800, color: 0x3366ccff }).getBuffer('image/png'),
    ).toString('base64');

    await mcpResultToExecutableOutput(
      result([{ type: 'image', data: big, mimeType: 'image/png' }]),
      'mcp__s__shot',
      { telemetry: recordingTelemetry(records) },
    );

    const events = records.filter((record) => record.event === 'image_compress');
    expect(events).toHaveLength(1);
    const properties = events[0]!.properties;
    expect(properties).toEqual(
      expect.objectContaining({
        source: 'mcp_tool_result',
        outcome: 'compressed',
        input_mime: 'image/png',
        output_mime: 'image/png',
        original_width: 3600,
        original_height: 1800,
        exif_transposed: false,
      }),
    );
    expect(properties?.['final_width']).toBeLessThanOrEqual(3000);
    expect(properties?.['final_height']).toBeLessThanOrEqual(3000);
    expect(properties?.['duration_ms']).toEqual(expect.any(Number));
  });

  test('persists originals into the provided session originals dir', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mcp-originals-'));
    const bigBytes = Buffer.from(
      await new Jimp({ width: 3600, height: 1800, color: 0x3366ccff }).getBuffer('image/png'),
    );

    const out = await mcpResultToExecutableOutput(
      result([{ type: 'image', data: bigBytes.toString('base64'), mimeType: 'image/png' }]),
      'mcp__s__shot',
      { originals: { fs: new HostFileSystem(), dir } },
    );

    const caption = modelText(out);
    expect(caption).toContain('Image compressed');
    const pathMatch = /saved at "([^"]+)"/.exec(caption!);
    expect(pathMatch).not.toBeNull();
    expect(pathMatch![1]!.startsWith(dir)).toBe(true);
    const persisted = await readFile(pathMatch![1]!);
    expect(persisted.equals(bigBytes)).toBe(true);
    await rm(dir, { recursive: true, force: true });
  });

  test('keeps the caption and the full text alongside the compressed image', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mcp-originals-'));
    const big = Buffer.from(
      await new Jimp({ width: 3600, height: 1800, color: 0x3366ccff }).getBuffer('image/png'),
    ).toString('base64');

    const out = await mcpResultToExecutableOutput(
      result([
        { type: 'text', text: 'x'.repeat(100_001) },
        { type: 'image', data: big, mimeType: 'image/png' },
      ]),
      'mcp__s__shot',
      { originals: { fs: new HostFileSystem(), dir } },
    );

    const parts = out.output as ContentPart[];
    expect(out.truncated).toBeUndefined();
    expect(parts.some((p) => p.type === 'image_url')).toBe(true);
    const toolText = parts[0];
    if (toolText?.type !== 'text') throw new Error('expected the tool text part first');
    expect(toolText.text).toBe('x'.repeat(100_001));
    expect(modelText(out)).toMatch(/<\/system>$/);
    expect(modelText(out)).toContain('saved at');
    await rm(dir, { recursive: true, force: true });
  });

  test('does not slice the caption for large text output', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mcp-originals-'));
    const big = Buffer.from(
      await new Jimp({ width: 3600, height: 1800, color: 0x3366ccff }).getBuffer('image/png'),
    ).toString('base64');

    const out = await mcpResultToExecutableOutput(
      result([
        { type: 'text', text: 'y'.repeat(99_900) },
        { type: 'image', data: big, mimeType: 'image/png' },
      ]),
      'mcp__s__shot',
      { originals: { fs: new HostFileSystem(), dir } },
    );

    expect(out.truncated).toBeUndefined();
    expect(modelText(out)).toMatch(/<system>Image compressed/);
    expect(modelText(out)).toMatch(/<\/system>$/);
    expect(modelText(out)).toContain('saved at');
    const parts = out.output as ContentPart[];
    const joined = parts.map((p) => (p.type === 'text' ? p.text : '')).join('');
    expect(joined).not.toContain('Output truncated');
    await rm(dir, { recursive: true, force: true });
  });
});

describe('createMcpTool', () => {
  test('propagates cancellation after the remote call instead of processing its attachments', async () => {
    const controller = new AbortController();
    const reason = new Error('stop attachment processing');
    let calls = 0;
    const client: MCPClient = {
      async listTools() {
        return [];
      },
      async callTool() {
        calls++;
        controller.abort(reason);
        return {
          isError: false,
          content: [{ type: 'audio', mimeType: 'audio/wav', data: 'YXVkaW8=' }],
        };
      },
      async ping() {},
    };
    const tool = createMcpTool(
      'mcp__example__audio',
      { name: 'audio', description: 'Example audio', parameters: {} },
      client,
    );
    const execution = await tool.resolveExecution({});
    if (execution.isError === true) throw new Error('expected tool execution');
    await expect(
      execution.execute({ turnId: 1, toolCallId: 'audio', signal: controller.signal }),
    ).rejects.toBe(reason);
    expect(calls).toBe(1);
  });

  test('omits truncated when the MCP output was not truncated', async () => {
    const client = {
      async listTools() {
        return [];
      },
      async callTool() {
        return { content: [{ type: 'text', text: 'ok' }], isError: false };
      },
      async ping() {},
    } satisfies MCPClient;
    const tool = createMcpTool(
      'mcp__server__tool',
      { name: 'tool', description: 'Tool', parameters: {} },
      client,
    );
    const resolved = tool.resolveExecution({});
    const execution = isPromiseLike(resolved) ? await resolved : resolved;
    if (execution.isError === true) throw new Error('expected executable tool call');

    const result = await execution.execute({
      turnId: 1,
      toolCallId: 'call_mcp',
      signal: new AbortController().signal,
    });

    expect(result).toEqual({ output: 'ok' });
    expect(result.truncated).toBeUndefined();
  });

  test('asks the provider type at call time so a later model switch is honored', async () => {
    const heic = Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]);
    const client = {
      async listTools() {
        return [];
      },
      async callTool() {
        return {
          content: [{ type: 'image', data: heic.toString('base64'), mimeType: 'image/heic' }],
          isError: false,
        };
      },
      async ping() {},
    } satisfies MCPClient;
    let providerType: string | undefined;
    const tool = createMcpTool(
      'mcp__server__tool',
      { name: 'tool', description: 'Tool', parameters: {} },
      client,
      { providerType: () => providerType },
    );
    const run = async () => {
      const resolved = tool.resolveExecution({});
      const execution = isPromiseLike(resolved) ? await resolved : resolved;
      if (execution.isError === true) throw new Error('expected executable tool call');
      return execution.execute({
        turnId: 1,
        toolCallId: 'call_mcp',
        signal: new AbortController().signal,
      });
    };

    expect(JSON.stringify((await run()).output)).toContain('unsupported image format image/heic');
    providerType = 'kimi';
    const accepted = (await run()).output as ContentPart[];
    expect(accepted.some((part) => part.type === 'image_url')).toBe(true);
  });

  test('propagates MCP tool errors as isError on the tool result', async () => {
    const client = {
      async listTools() {
        return [];
      },
      async callTool() {
        return { content: [{ type: 'text', text: 'server error' }], isError: true };
      },
      async ping() {},
    } satisfies MCPClient;
    const tool = createMcpTool(
      'mcp__server__tool',
      { name: 'tool', description: 'Tool', parameters: {} },
      client,
    );
    const resolved = tool.resolveExecution({});
    const execution = isPromiseLike(resolved) ? await resolved : resolved;
    if (execution.isError === true) throw new Error('expected executable tool call');

    const result = await execution.execute({
      turnId: 1,
      toolCallId: 'call_mcp',
      signal: new AbortController().signal,
    });

    expect(result.isError).toBe(true);
    expect(result.output).toBe('server error');
  });

  test('rejects execution when the tool call throws in the client', async () => {
    const client = {
      async listTools() {
        return [];
      },
      async callTool() {
        throw new Error('connection refused');
      },
      async ping() {},
    } satisfies MCPClient;
    const tool = createMcpTool(
      'mcp__server__tool',
      { name: 'tool', description: 'Tool', parameters: {} },
      client,
    );
    const resolved = tool.resolveExecution({});
    const execution = isPromiseLike(resolved) ? await resolved : resolved;
    if (execution.isError === true) throw new Error('expected executable tool call');

    await expect(
      execution.execute({
        turnId: 1,
        toolCallId: 'call_mcp',
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow('connection refused');
  });
});

describe('mcpResultToExecutableOutput over a real stdio server', () => {

  async function callFixtureTool(name: string) {
    const environment = Object.assign(
      new FakeEnvironment(
        { environmentId: 'local', generation: 'test' },
        {
          capabilities: ['process'],
          pathClass: process.platform === 'win32' ? 'win32' : 'posix',
        },
      ),
      { process: new HostProcessService() },
    );
    const client = new StdioMcpClient(
      {
        transport: 'stdio',
        ...structuredContentStdioServer(),
      },
      {
        environmentResolver: {
          _serviceBrand: undefined,
          inspect: () => environment,
          acquire: () => ({
            environment,
            track: (resource) => resource,
            dispose: () => {},
          }),
          acquireWhenReady: async () => ({
            environment,
            track: (resource) => resource,
            dispose: () => {},
          }),
        },
        environmentId: 'local',
        defaultCwd: process.cwd(),
      },
    );
    try {
      await client.connect();
      return await mcpResultToExecutableOutput(await client.callTool(name, {}), 'mcp__mock__t');
    } finally {
      await client.close();
    }
  }

  function joinedText(output: string | ContentPart[]): string {
    return typeof output === 'string'
      ? output
      : output.map((p) => (p.type === 'text' ? p.text : '')).join('');
  }

  test('dual-emitting servers reach the model once, through content', async () => {
    const out = await callFixtureTool('dual_emit');
    const text = joinedText(out.output);
    expect(text).toContain('"rows"');
    expect(text).not.toContain('<mcp-result-extras>');
  }, 15000);

  test('structuredContent-only results still reach the model as a fallback block', async () => {
    const out = await callFixtureTool('structured_only');
    const text = joinedText(out.output);
    expect(text).toContain('<mcp-result-extras>');
    expect(text).toContain('"structuredContent":{"rows":[{"id":1}],"total":1}');
  }, 15000);

  test('a prose summary and its structured records both survive stdio transport', async () => {
    const out = await callFixtureTool('prose_plus_structured');
    const text = joinedText(out.output);
    expect(text).toContain('Found 1 row.');
    expect(parseResultExtras(out.output)['structuredContent']).toEqual({
      rows: [{ id: 1 }],
      total: 1,
    });
  }, 15000);

  test('a human-readable rendering retains its structured values over stdio', async () => {
    const out = await callFixtureTool('faithful_rendering');
    const text = joinedText(out.output);
    expect(text).toContain('Project: Example Project');
    expect(parseResultExtras(out.output)['structuredContent']).toMatchObject({
      project: { description: null },
      timeline: { durationInFrames: 0 },
    });
  }, 15000);

  test('vendor _meta keys pass through alongside content text', async () => {
    const out = await callFixtureTool('meta_vendor');
    const text = joinedText(out.output);
    expect(text).toContain('done');
    expect(text).toContain('"_meta":{"example.com/trace":"abc123"}');
  }, 15000);
});
