import type { McpServer } from '@agentclientprotocol/sdk';
import type { ContentPart, ISessionMediaStore } from '@moonshot-ai/agent-core-v2';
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
