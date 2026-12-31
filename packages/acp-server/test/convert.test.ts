import type { Annotations, ContentBlock, McpServer } from '@agentclientprotocol/sdk';
import type { ContentPart, ISessionMediaStore } from '@moonshot-ai/agent-core-v2';
import { describe, expect, it, vi } from 'vitest';

import {
  acpBlocksToContentParts,
  acpMcpServersToConfigRecord,
  displayBlockToAcpContent,
  materializePromptImageParts,
  toolResultToAcpContent,
  unreadableAttachments,
} from '../src/convert';
import { inferToolKind } from '../src/events-map';
import { solidPng, solidPngBase64 } from './_helpers/png';

describe('acpMcpServersToConfigRecord', () => {
  it('returns undefined for an absent or empty list', () => {
    expect(acpMcpServersToConfigRecord(undefined)).toBeUndefined();
    expect(acpMcpServersToConfigRecord([])).toBeUndefined();
  });

  it('maps stdio servers (no type field) to local stdio configs', () => {
    const servers: McpServer[] = [
      {
        name: 'fs',
        command: '/usr/local/bin/mcp-fs',
        args: ['--root', '/tmp'],
        env: [
          { name: 'API_KEY', value: 'secret' },
          { name: 'DEBUG', value: '1' },
        ],
      },
    ];
    expect(acpMcpServersToConfigRecord(servers)).toEqual({
      fs: {
        transport: 'stdio',
        command: '/usr/local/bin/mcp-fs',
        args: ['--root', '/tmp'],
        env: { API_KEY: 'secret', DEBUG: '1' },
        environment_id: 'local',
      },
    });
  });

  it('maps http and sse servers with header pairs as a record', () => {
    const servers: McpServer[] = [
      {
        type: 'http',
        name: 'web',
        url: 'https://example.com/mcp',
        headers: [{ name: 'Authorization', value: 'Bearer x' }],
      },
      { type: 'sse', name: 'events', url: 'https://example.com/sse', headers: [] },
    ];
    expect(acpMcpServersToConfigRecord(servers)).toEqual({
      web: {
        transport: 'http',
        url: 'https://example.com/mcp',
        headers: { Authorization: 'Bearer x' },
      },
      events: { transport: 'sse', url: 'https://example.com/sse', headers: undefined },
    });
  });

  it('drops the unstable acp transport and returns undefined when nothing survives', () => {
    const servers = [{ type: 'acp', name: 'nested', serverId: 'srv-1' } as unknown as McpServer];
    expect(acpMcpServersToConfigRecord(servers)).toBeUndefined();
  });
});

describe('acpBlocksToContentParts', () => {
  it('projects file links and embedded text resources with provenance', () => {
    const parts = acpBlocksToContentParts([
      { type: 'resource_link', uri: 'file:///tmp/example.ts#L2-L4', name: 'example.ts' },
      { type: 'resource_link', uri: 'https://example.test/doc', name: 'remote doc' },
      {
        type: 'resource',
        resource: { uri: 'memory://note/1', text: 'remember this' },
      },
    ] as never);

    expect(parts).toEqual([
      { type: 'text', text: '/tmp/example.ts:2-4' },
      {
        type: 'text',
        text: '<resource_link uri="https://example.test/doc" name="remote doc" />',
      },
      { type: 'text', text: '<resource uri="memory://note/1">remember this</resource>' },
    ]);
  });
});

describe('prompt blocks an editor can send', () => {
  it('keeps the text around an audio clip and a binary attachment and leaves both out', () => {
    expect(
      acpBlocksToContentParts([
        { type: 'text', text: 'before' },
        { type: 'audio', mimeType: 'audio/wav', data: 'AAAA' },
        { type: 'resource', resource: { uri: 'file:///tmp/a.bin', mimeType: 'application/octet-stream', blob: 'AAAA' } },
        { type: 'text', text: 'after' },
      ]),
    ).toEqual([
      { type: 'text', text: 'before' },
      { type: 'text', text: 'after' },
    ]);
  });

  it.each([
    ['a file on a network share', 'file://server/share/notes.md#L3-L5', '//server/share/notes.md:3-5'],
    ['a file on a Windows drive', 'file:///C:/work/a%20b.ts?lines=7', 'C:/work/a b.ts:7'],
    ['a file with a broken escape', 'file:///tmp/%E0%A4%A', '<resource_link uri="file:///tmp/%E0%A4%A" name="link" />'],
    ['something that is not a URL', 'notes & more', '<resource_link uri="notes &amp; more" name="link" />'],
  ])('names %s so that the model can open it', (_what, uri, text) => {
    expect(acpBlocksToContentParts([{ type: 'resource_link', uri, name: 'link' }])).toEqual([{ type: 'text', text }]);
  });

  it('shows a file write with both versions as a diff, and one without them as no content', () => {
    const write = { kind: 'file_io', operation: 'write', path: 'src/a.ts' } as const;
    expect(displayBlockToAcpContent({ ...write, before: 'old', after: 'new' })).toEqual({ type: 'diff', path: 'src/a.ts', oldText: 'old', newText: 'new' });
    expect(displayBlockToAcpContent(write)).toBeNull();
  });
});

describe('prompt block audience', () => {
  function blocksAnnotatedFor(annotations: Annotations): ContentBlock[] {
    return [
      { type: 'text', text: 'banner', annotations },
      { type: 'image', data: 'AAAA', mimeType: 'image/png', annotations },
      { type: 'resource_link', uri: 'file:///tmp/a.ts', name: 'a.ts', annotations },
      { type: 'resource', resource: { uri: 'memory://note/1', text: 'remember this' }, annotations },
    ];
  }

  it('leaves out text, image, resource link, and resource blocks meant only for the user', () => {
    expect(acpBlocksToContentParts(blocksAnnotatedFor({ audience: ['user'] }))).toEqual([]);
  });

  it('leaves out blocks whose audience is explicitly empty', () => {
    expect(acpBlocksToContentParts(blocksAnnotatedFor({ audience: [] }))).toEqual([]);
  });

  it.each<[string, Annotations | undefined]>([
    ['no annotations', undefined],
    ['annotations without an audience', { priority: 1 }],
    ['a null audience', { audience: null }],
    ['an audience with only the assistant', { audience: ['assistant'] }],
    ['an audience with both the user and the assistant', { audience: ['user', 'assistant'] }],
  ])('sends blocks to the model when they have %s', (_what, annotations) => {
    const block: ContentBlock = annotations === undefined
      ? { type: 'text', text: 'hello' }
      : { type: 'text', text: 'hello', annotations };
    expect(acpBlocksToContentParts([block])).toEqual([{ type: 'text', text: 'hello' }]);
  });

  it('keeps only the assistant-visible blocks of a mixed prompt', () => {
    const blocks: ContentBlock[] = [
      { type: 'text', text: 'UI banner only', annotations: { audience: ['user'] } },
      { type: 'audio', data: 'AA==', mimeType: 'audio/wav', annotations: { audience: ['user'] } },
      { type: 'text', text: 'Actual prompt for assistant' },
      { type: 'resource', resource: { uri: 'file:///tmp/note.txt', text: 'user note' }, annotations: { audience: ['user'] } },
      { type: 'text', text: 'Shared with both', annotations: { audience: ['user', 'assistant'] } },
    ];

    expect(acpBlocksToContentParts(blocks)).toEqual([
      { type: 'text', text: 'Actual prompt for assistant' },
      { type: 'text', text: 'Shared with both' },
    ]);
    expect(unreadableAttachments(blocks)).toEqual([]);
  });

  it('does not report user-only audio or binary resources as unreadable attachments', () => {
    const blocks: ContentBlock[] = [
      { type: 'audio', mimeType: 'audio/wav', data: 'AAAA', annotations: { audience: ['user'] } },
      { type: 'resource', resource: { uri: 'file:///tmp/a.bin', mimeType: 'application/octet-stream', blob: 'AAAA' }, annotations: { audience: ['user'] } },
      { type: 'audio', mimeType: 'audio/wav', data: 'AAAA', annotations: { audience: [] } },
    ];

    expect(unreadableAttachments(blocks)).toEqual([]);
  });

  it('still reports unreadable attachments the assistant should see', () => {
    expect(unreadableAttachments([
      { type: 'audio', mimeType: 'audio/wav', data: 'AAAA', annotations: { audience: ['assistant'] } },
      { type: 'resource', resource: { uri: 'file:///tmp/a.bin', mimeType: 'application/octet-stream', blob: 'AAAA' }, annotations: { audience: ['user', 'assistant'] } },
    ])).toEqual(['audio (audio/wav)', 'a.bin (application/octet-stream)']);
  });
});

describe('inferToolKind', () => {
  it.each([
    ['Read', 'read'],
    ['Grep', 'search'],
    ['Glob', 'search'],
    ['Edit', 'edit'],
    ['Bash', 'execute'],
    ['WebFetch', 'fetch'],
    ['WebSearch', 'fetch'],
    ['mcp__notes__find', 'other'],
  ])('files %s under %s so that the editor picks the right icon', (name, kind) => {
    expect(inferToolKind(name)).toBe(kind);
  });
});

describe('materializePromptImageParts', () => {
  function imagePart(url: string): ContentPart {
    return { type: 'image_url', imageUrl: { url } };
  }

  it('returns parts unchanged when no session media store is available', async () => {
    const url = `data:image/png;base64,${solidPngBase64(128, 128)}`;
    const parts = [{ type: 'text', text: 'look' } as ContentPart, imagePart(url)];
    expect(await materializePromptImageParts(parts, undefined)).toEqual(parts);
  });

  it('stores original image bytes in the session media store and replaces data URLs with references', async () => {
    const original = solidPng(128, 128);
    const heic = Buffer.alloc(32);
    const put = vi.fn(async (_input: { bytes: Uint8Array; mimeType: string; filename: string }) => 'kimi-file://f_stored');
    const store = { put } as unknown as ISessionMediaStore;

    const out = await materializePromptImageParts([
      { type: 'text', text: 'look' },
      imagePart(`data:IMAGE/PNG;base64,${original.toString('base64')}`),
      imagePart(`data:image/heic;base64,${heic.toString('base64')}`),
    ], store);

    expect(out).toEqual([
      { type: 'text', text: 'look' },
      imagePart('kimi-file://f_stored'),
      imagePart('kimi-file://f_stored'),
    ]);
    expect(put).toHaveBeenCalledTimes(2);
    expect(put.mock.calls[0]![0]).toMatchObject({ mimeType: 'image/png', filename: 'image.png' });
    expect(Buffer.from(put.mock.calls[0]![0].bytes)).toEqual(original);
    expect(put.mock.calls[1]![0]).toMatchObject({ mimeType: 'image/heic' });
  });
});

describe('toolResultToAcpContent', () => {
  const shown = (output: unknown): unknown[] =>
    toolResultToAcpContent({ type: 'tool.result', origin: 'loop', turnId: 1, toolCallId: 'call', output })
      .map((part) => (part.type === 'content' ? part.content : part));

  it.each([
    { name: 'the reason a tool failed', output: [{ type: 'text', text: 'Timed out.' }], expected: [{ type: 'text', text: 'Timed out.' }] },
    { name: 'nothing for an empty result', output: [], expected: [] },
    { name: 'a placeholder for a picture that cannot be read', output: [{ type: 'text', text: '<image path="/a.png">' }, { type: 'image_url', imageUrl: { url: 'kimi-file://gone' } }, { type: 'text', text: '</image>' }], expected: [{ type: 'text', text: '[image_url]' }] },
    { name: 'a link for a picture on the web', output: [{ type: 'text', text: '<mcp_tool_result name="mcp__docs__find">' }, { type: 'image_url', imageUrl: { url: 'https://example.com/a.png' } }, { type: 'text', text: '</mcp_tool_result>' }], expected: [{ type: 'resource_link', uri: 'https://example.com/a.png', name: 'https://example.com/a.png' }] },
    { name: 'a placeholder for a recording', output: [{ type: 'text', text: 'Recorded.' }, { type: 'audio_url', audioUrl: { url: 'kimi-file://voice' } }], expected: [{ type: 'text', text: 'Recorded.' }, { type: 'text', text: '[audio_url]' }] },
    { name: 'tags that do not wrap a picture as they are', output: [{ type: 'text', text: '<image path="/a.png">' }, { type: 'text', text: '</image>' }], expected: [{ type: 'text', text: '<image path="/a.png">' }, { type: 'text', text: '</image>' }] },
    { name: 'JSON for a result of another shape', output: [{ rows: 2 }], expected: [{ type: 'text', text: '[{"rows":2}]' }] },
  ])('shows $name', ({ output, expected }) => {
    expect(shown(output)).toEqual(expected);
  });
});
