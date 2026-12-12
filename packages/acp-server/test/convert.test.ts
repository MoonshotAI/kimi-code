import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { McpServer } from '@agentclientprotocol/sdk';
import { MAX_IMAGE_EDGE_PX, type ContentPart } from '@moonshot-ai/agent-core-v2';
import { removeDirectory } from '@moonshot-ai/testkit/fixtures';
import { afterEach, describe, expect, it } from 'vitest';

import {
  acpBlocksToContentParts,
  acpMcpServersToConfigRecord,
  compressPromptImageParts,
  toolResultToAcpContent,
} from '../src/convert';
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

describe('compressPromptImageParts', () => {
  const trash: string[] = [];

  afterEach(async () => {
    await Promise.all(trash.splice(0).map((dir) => removeDirectory(dir)));
  });

  async function tempOriginalsDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'acp-originals-'));
    trash.push(dir);
    return dir;
  }

  function imagePart(url: string): ContentPart {
    return { type: 'image_url', imageUrl: { url } };
  }

  it('leaves format judgment to the engine: a format it cannot re-encode passes through', async () => {
    const heic = `data:image/heic;base64,${Buffer.alloc(32).toString('base64')}`;
    const alias = `data:IMAGE/PNG;base64,${solidPngBase64(8, 8)}`;
    const out = await compressPromptImageParts([
      { type: 'text', text: 'look' },
      imagePart(heic),
      imagePart(alias),
    ], { maxImageEdgePx: MAX_IMAGE_EDGE_PX });
    expect(out).toEqual([{ type: 'text', text: 'look' }, imagePart(heic), imagePart(alias)]);
  });

  it('passes an under-limit image through unchanged and persists nothing', async () => {
    const originalsDir = await tempOriginalsDir();
    const url = `data:image/png;base64,${solidPngBase64(32, 32)}`;
    const out = await compressPromptImageParts([imagePart(url)], {
      originalsDir,
      maxImageEdgePx: 64,
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual(imagePart(url));
    expect(await readdir(originalsDir)).toEqual([]);
  });

  it('compresses an over-edge image, prefixes a caption, and persists the original', async () => {
    const originalsDir = await tempOriginalsDir();
    const original = solidPng(128, 128);
    const url = `data:image/png;base64,${original.toString('base64')}`;
    const out = await compressPromptImageParts([imagePart(url)], {
      originalsDir,
      maxImageEdgePx: 64,
    });

    expect(out).toHaveLength(2);
    const caption = out[0] as { text: string };
    const image = out[1] as { imageUrl: { url: string } };
    expect(caption.text).toContain('Image compressed to fit model limits');
    expect(caption.text).toContain('128x128');
    expect(caption.text).toContain(originalsDir);
    expect(image.imageUrl.url).not.toBe(url);
    expect(image.imageUrl.url.startsWith('data:image/')).toBe(true);

    const files = await readdir(originalsDir);
    expect(files).toHaveLength(1);
    expect(caption.text).toContain(files[0]!);
    expect(await readFile(join(originalsDir, files[0]!))).toEqual(original);
  });
});

describe('toolResultToAcpContent', () => {
  it('renders content-part text arrays as ACP text blocks instead of JSON strings', () => {
    const content = toolResultToAcpContent({
      type: 'tool.result',
      origin: 'loop',
      turnId: 1,
      toolCallId: 'c1',
      output: [{ type: 'text', text: 'tool failed: boom' }],
      isError: true,
    });
    expect(content).toEqual([
      { type: 'content', content: { type: 'text', text: 'tool failed: boom' } },
    ]);
  });

  it('renders base64 image parts as native ACP image blocks and other parts as [type] placeholders', () => {
    const pngBase64 = solidPngBase64(4, 4);
    const content = toolResultToAcpContent({
      type: 'tool.result',
      origin: 'loop',
      turnId: 1,
      toolCallId: 'c2',
      output: [
        { type: 'text', text: 'Screenshot captured' },
        { type: 'image_url', imageUrl: { url: `data:IMAGE/PNG;charset=utf-8;base64,${pngBase64}` } },
        { type: 'image_url', imageUrl: { url: 'https://example.com/pic.png' } },
        { type: 'audio_url', audioUrl: { url: 'data:audio/wav;base64,AA==' } },
        { type: 'text', text: '' },
      ],
      isError: false,
    });
    expect(content).toEqual([
      { type: 'content', content: { type: 'text', text: 'Screenshot captured' } },
      { type: 'content', content: { type: 'image', mimeType: 'image/png', data: pngBase64 } },
      { type: 'content', content: { type: 'text', text: '[image_url]' } },
      { type: 'content', content: { type: 'text', text: '[audio_url]' } },
    ]);
  });

  it('returns empty content for an empty array and keeps JSON serialization for plain arrays', () => {
    expect(
      toolResultToAcpContent({
        type: 'tool.result',
        origin: 'loop',
        turnId: 1,
        toolCallId: 'c3',
        output: [],
        isError: false,
      }),
    ).toEqual([]);

    expect(
      toolResultToAcpContent({
        type: 'tool.result',
        origin: 'loop',
        turnId: 1,
        toolCallId: 'c4',
        output: [1, 2, 3],
        isError: false,
      }),
    ).toEqual([{ type: 'content', content: { type: 'text', text: '[1,2,3]' } }]);

    expect(
      toolResultToAcpContent({
        type: 'tool.result',
        origin: 'loop',
        turnId: 1,
        toolCallId: 'c5',
        output: [{ type: 'result', value: 'ok' }],
        isError: false,
      }),
    ).toEqual([{ type: 'content', content: { type: 'text', text: '[{"type":"result","value":"ok"}]' } }]);
  });
});
