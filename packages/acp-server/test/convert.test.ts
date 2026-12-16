import { mkdtemp, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { McpServer } from '@agentclientprotocol/sdk';
import type { ContentPart, ISessionMediaStore } from '@moonshot-ai/agent-core-v2';
import { removeDirectory } from '@moonshot-ai/testkit/fixtures';
import { describe, expect, it, vi } from 'vitest';

import {
  acpBlocksToContentParts,
  acpMcpServersToConfigRecord,
  materializePromptImageParts,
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

  it('accepts image uri blocks and image or text-like blob resources, and rejects empty images', () => {
    const png = solidPngBase64(2, 2);
    const json = Buffer.from('{"a":1}', 'utf8').toString('base64');
    const binary = Buffer.from([0x00, 0xff, 0xfe, 0x41]).toString('base64');
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n', 'utf8').toString('base64');
    const parts = acpBlocksToContentParts([
      { type: 'image', data: '', uri: 'file:///Users/alice/private/pic.png?token=secret', mimeType: 'image/png' },
      { type: 'image', uri: 'zed://agent?path=/tmp/zed.png', mimeType: 'image/png' },
      { type: 'resource', resource: { uri: 'memory://img/1', mimeType: 'image/png', blob: png } },
      { type: 'resource', resource: { uri: 'memory://img/no-mime', blob: png } },
      { type: 'resource', resource: { uri: 'memory://doc/1', mimeType: 'application/json', blob: json } },
      { type: 'resource', resource: { uri: 'memory://doc/no-mime', blob: json } },
      { type: 'resource', resource: { uri: 'memory://bin/1', mimeType: 'application/pdf', blob: png } },
      { type: 'resource', resource: { uri: 'memory://bin/no-mime', blob: binary } },
      { type: 'resource', resource: { uri: 'file:///tmp/no-mime.pdf', blob: pdf } },
    ] as never);

    expect(parts).toEqual([
      { type: 'image_url', imageUrl: { url: 'file:///Users/alice/private/pic.png?token=secret' } },
      { type: 'image_url', imageUrl: { url: pathToFileURL('/tmp/zed.png').href } },
      { type: 'image_url', imageUrl: { url: `data:image/png;base64,${png}` } },
      { type: 'image_url', imageUrl: { url: `data:image/png;base64,${png}` } },
      { type: 'text', text: '<resource uri="memory://doc/1">{"a":1}</resource>' },
      { type: 'text', text: '<resource uri="memory://doc/no-mime">{"a":1}</resource>' },
    ]);

    expect(() =>
      acpBlocksToContentParts([{ type: 'image', data: '', mimeType: 'image/png' }] as never),
    ).toThrow(expect.objectContaining({ code: -32602 }));
  });

  it('avoids decoding full base64 payloads for dropped binary blobs and image blobs', () => {
    const png = solidPngBase64(2, 2);
    const spy = vi.spyOn(Buffer, 'from');
    try {
      const parts = acpBlocksToContentParts([
        { type: 'resource', resource: { uri: 'memory://bin/huge.pdf', mimeType: 'application/pdf', blob: 'AAAA'.repeat(1000) } },
        { type: 'resource', resource: { uri: 'memory://img/declared', mimeType: 'image/png', blob: `${png.slice(0, 8)}\n${png.slice(8)}` } },
      ] as never);

      expect(parts).toEqual([
        { type: 'image_url', imageUrl: { url: `data:image/png;base64,${png}` } },
      ]);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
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

  it('reads file-uri images from disk into the media store or a data URL, and rejects missing files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'acp-convert-'));
    try {
      const filePath = join(dir, 'photo.png');
      const bytes = solidPng(4, 4);
      await writeFile(filePath, bytes);
      const uri = pathToFileURL(filePath).href;

      const asData = await materializePromptImageParts([imagePart(uri)], undefined);
      expect(asData).toEqual([imagePart(`data:image/png;base64,${bytes.toString('base64')}`)]);

      const put = vi.fn(async () => 'kimi-file://f_file');
      const out = await materializePromptImageParts([imagePart(uri)], { put } as unknown as ISessionMediaStore);
      expect(out).toEqual([imagePart('kimi-file://f_file')]);
      expect(put).toHaveBeenCalledWith({ bytes, mimeType: 'image/png', filename: 'photo.png' });

      await expect(
        materializePromptImageParts([imagePart(pathToFileURL(join(dir, 'missing.png')).href)], undefined),
      ).rejects.toThrow(expect.objectContaining({ code: -32602 }));
    } finally {
      await removeDirectory(dir);
    }
  });

  it('rejects non-image, non-regular, and oversized file-uri images, and keeps SVG MIME intact', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'acp-convert-validate-'));
    try {
      const textPath = join(dir, 'notes.txt');
      await writeFile(textPath, 'not an image', 'utf8');
      await expect(
        materializePromptImageParts([imagePart(pathToFileURL(textPath).href)], undefined),
      ).rejects.toThrow(expect.objectContaining({ code: -32602 }));

      const mp4Path = join(dir, 'clip.mp4');
      await writeFile(mp4Path, Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]));
      await expect(
        materializePromptImageParts([imagePart(pathToFileURL(mp4Path).href)], undefined),
      ).rejects.toThrow(expect.objectContaining({ code: -32602 }));

      await expect(
        materializePromptImageParts([imagePart(pathToFileURL(dir).href)], undefined),
      ).rejects.toThrow(expect.objectContaining({ code: -32602 }));

      const hugePath = join(dir, 'huge.png');
      await writeFile(hugePath, solidPng(2, 2));
      await truncate(hugePath, 21 * 1024 * 1024);
      await expect(
        materializePromptImageParts([imagePart(pathToFileURL(hugePath).href)], undefined),
      ).rejects.toThrow(expect.objectContaining({ code: -32602 }));

      const svgPath = join(dir, 'icon.svg');
      const svg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
      await writeFile(svgPath, svg, 'utf8');
      const svgOut = await materializePromptImageParts([imagePart(pathToFileURL(svgPath).href)], undefined);
      expect(svgOut).toEqual([
        imagePart(`data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`),
      ]);
    } finally {
      await removeDirectory(dir);
    }
  });
});
