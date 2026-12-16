import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { RequestError, type ContentBlock, type McpServer, type ToolCallContent } from '@agentclientprotocol/sdk';
import {
  mediaExtensionForMime,
  normalizeImageMime,
  parseImageDataUrl,
  resolveEffectiveImageMime,
  type ContentPart,
  type ISessionMediaStore,
  type McpServerConfig,
} from '@moonshot-ai/agent-core-v2';
import { detectFileType, MEDIA_SNIFF_BYTES } from '@moonshot-ai/agent-core-v2/agent/media/file-type';
import type { ToolResultEvent } from '@moonshot-ai/agent-core-v2/events';
import type { ToolInputDisplay } from '@moonshot-ai/agent-core-v2/tool/toolInputDisplay';

import { log } from './log';
import { isHideOutputMarker } from './marker';

export function acpBlocksToContentParts(blocks: readonly ContentBlock[]): readonly ContentPart[] {
  const out: ContentPart[] = [];
  for (const block of blocks) {
    if (block.type === 'text') {
      out.push({ type: 'text', text: block.text });
      continue;
    }
    if (block.type === 'image') {
      const { data, uri, mimeType } = block as {
        data?: string | null;
        uri?: string | null;
        mimeType?: string;
      };
      const declaredMime = typeof mimeType === 'string' && mimeType.length > 0 ? mimeType : 'image/png';
      const source =
        typeof data === 'string' && data.length > 0
          ? `data:${declaredMime};base64,${data}`
          : typeof uri === 'string' && uri.length > 0
            ? resolveImageUri(uri)
            : undefined;
      if (source === undefined) {
        throw RequestError.invalidParams({ field: 'prompt' }, 'image content block requires data or uri');
      }
      out.push({ type: 'image_url', imageUrl: { url: source } });
      continue;
    }
    if (block.type === 'audio') {
      log.warn('acp: dropping unsupported audio prompt block', {
        mimeType: block.mimeType,
      });
      continue;
    }
    if (block.type === 'resource_link') {
      const fileRef = fileLinkToTextRef(block.uri);
      if (fileRef !== null) {
        out.push({ type: 'text', text: fileRef });
        continue;
      }
      const text = `<resource_link uri="${escapeXmlAttr(block.uri)}" name="${escapeXmlAttr(
        block.name,
      )}" />`;
      out.push({ type: 'text', text });
      continue;
    }
    if (block.type === 'resource') {
      const resource = block.resource;
      if ('text' in resource) {
        const text = `<resource uri="${escapeXmlAttr(resource.uri)}">${resource.text}</resource>`;
        out.push({ type: 'text', text });
        continue;
      }
      const bytes = Buffer.from(resource.blob, 'base64');
      const mimeType = resolveBlobMimeType(resource.mimeType, resource.uri, bytes);
      if (mimeType.startsWith('image/')) {
        out.push({
          type: 'image_url',
          imageUrl: { url: `data:${mimeType};base64,${resource.blob}` },
        });
        continue;
      }
      const text = isTextLikeMime(mimeType) ? decodeUtf8Text(bytes) : undefined;
      if (text !== undefined) {
        out.push({ type: 'text', text: `<resource uri="${escapeXmlAttr(resource.uri)}">${text}</resource>` });
        continue;
      }
      log.warn('acp: dropping blob embedded resource', {
        uri: resource.uri,
        mimeType: resource.mimeType,
      });
      continue;
    }
    log.warn('acp: dropping unsupported prompt content block', {
      type: (block as { type: string }).type,
    });
  }
  return out;
}

export async function materializePromptImageParts(
  parts: readonly ContentPart[],
  mediaStore: ISessionMediaStore | undefined,
): Promise<ContentPart[]> {
  const out: ContentPart[] = [];
  for (const part of parts) {
    if (part.type === 'image_url' && part.imageUrl.url.startsWith('file:')) {
      out.push(await materializeFileImagePart(part, mediaStore));
      continue;
    }
    if (mediaStore !== undefined && part.type === 'image_url') {
      const parsed = parseImageDataUrl(part.imageUrl.url);
      if (parsed !== null) {
        const mimeType = normalizeImageMime(parsed.mimeType);
        try {
          const url = await mediaStore.put({
            bytes: Buffer.from(parsed.base64, 'base64'),
            mimeType,
            filename: `image${mediaExtensionForMime(mimeType) ?? '.png'}`,
          });
          out.push({ type: 'image_url', imageUrl: { ...part.imageUrl, url } });
          continue;
        } catch {
        }
      }
    }
    out.push(part);
  }
  return out;
}

async function materializeFileImagePart(
  part: Extract<ContentPart, { type: 'image_url' }>,
  mediaStore: ISessionMediaStore | undefined,
): Promise<ContentPart> {
  const uri = part.imageUrl.url;
  let path: string;
  let bytes: Buffer;
  try {
    path = fileURLToPath(uri);
    bytes = await readFile(path);
  } catch (error) {
    throw RequestError.invalidParams(
      { uri },
      `failed to read image file: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const filename = basename(path) || 'image.png';
  const mimeType = resolveEffectiveImageMime('image/png', bytes);
  if (mediaStore !== undefined) {
    try {
      const url = await mediaStore.put({ bytes, mimeType, filename });
      return { type: 'image_url', imageUrl: { ...part.imageUrl, url } };
    } catch {
    }
  }
  return {
    type: 'image_url',
    imageUrl: { ...part.imageUrl, url: `data:${mimeType};base64,${bytes.toString('base64')}` },
  };
}

function resolveImageUri(uri: string): string {
  if (!URL.canParse(uri)) return uri;
  const url = new URL(uri);
  if (url.protocol === 'zed:') {
    const path = url.searchParams.get('path');
    if (path !== null && path.length > 0) return pathToFileURL(path).href;
  }
  return uri;
}

function resolveBlobMimeType(declared: string | null | undefined, uri: string, bytes: Buffer): string {
  const normalized = declared?.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (normalized !== '') return normalized;
  const path = URL.canParse(uri) ? new URL(uri).pathname : uri;
  const detected = detectFileType(path, bytes.subarray(0, MEDIA_SNIFF_BYTES), 'media');
  return detected.kind === 'image' || detected.kind === 'text' ? detected.mimeType : '';
}

function decodeUtf8Text(bytes: Buffer): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

function isTextLikeMime(mimeType: string): boolean {
  const base = mimeType.split(';', 1)[0]!.trim().toLowerCase();
  if (base.startsWith('text/')) return true;
  return (
    base === 'application/json' ||
    base.endsWith('+json') ||
    base === 'application/xml' ||
    base.endsWith('+xml') ||
    base === 'application/javascript' ||
    base === 'application/typescript' ||
    base === 'application/x-yaml' ||
    base === 'application/yaml' ||
    base === 'application/toml' ||
    base === 'application/x-sh'
  );
}

export function acpMcpServersToConfigRecord(
  servers: readonly McpServer[] | undefined,
): Record<string, McpServerConfig> | undefined {
  if (servers === undefined || servers.length === 0) return undefined;
  const out: Record<string, McpServerConfig> = {};
  for (const server of servers) {
    if (!('type' in server)) {
      out[server.name] = {
        transport: 'stdio',
        command: server.command,
        args: server.args,
        env: namedPairsToRecord(server.env),
        environment_id: 'local',
      };
      continue;
    }
    if (server.type === 'http' || server.type === 'sse') {
      out[server.name] = {
        transport: server.type,
        url: server.url,
        headers: namedPairsToRecord(server.headers),
      };
      continue;
    }
    log.warn('acp: dropping unsupported MCP server transport', {
      name: server.name,
      type: server.type,
    });
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

function namedPairsToRecord(
  pairs: readonly { readonly name: string; readonly value: string }[],
): Record<string, string> | undefined {
  if (pairs.length === 0) return undefined;
  return Object.fromEntries(pairs.map((p) => [p.name, p.value]));
}

function escapeXmlAttr(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function fileLinkToTextRef(uri: string): string | null {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  if (url.protocol !== 'file:') return null;

  let path: string;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }

  const host = url.hostname.toLowerCase();
  const isUncHost = host !== '' && host !== 'localhost';

  if (!isUncHost && /^\/[A-Za-z]:/.test(path)) path = path.slice(1);

  if (isUncHost) {
    path = `//${host}${path.startsWith('/') ? path : `/${path}`}`;
  }

  const range = parseLineRange(url.hash) ?? parseLineRange(url.search);
  return range !== null ? `${path}:${range}` : path;
}

function parseLineRange(suffix: string): string | null {
  if (!suffix) return null;
  const body = suffix.replace(/^[#?]/, '');
  const match = /^(?:lines?=|L)(\d+)(?:[-:]L?(\d+))?/i.exec(body);
  if (!match) return null;
  return match[2] !== undefined ? `${match[1]}-${match[2]}` : match[1]!;
}

export function displayBlockToAcpContent(block: ToolInputDisplay): ToolCallContent | null {
  if (block.kind === 'diff') {
    return {
      type: 'diff',
      path: block.path,
      oldText: block.before,
      newText: block.after,
    };
  }
  if (block.kind === 'file_io' && block.before !== undefined && block.after !== undefined) {
    return {
      type: 'diff',
      path: block.path,
      oldText: block.before,
      newText: block.after,
    };
  }
  if (block.kind === 'plan_review') {
    const text = composePlanContent(block);
    if (text === null) return null;
    return { type: 'content', content: { type: 'text', text } };
  }
  return null;
}

function composePlanContent(
  block: Extract<ToolInputDisplay, { kind: 'plan_review' }>,
): string | null {
  if (block.plan.trim().length === 0) return null;
  if (block.path !== undefined) {
    return `Plan saved to: ${block.path}\n\n${block.plan}`;
  }
  return block.plan;
}

export function toolResultToAcpContent(event: ToolResultEvent): ToolCallContent[] {
  const out = event.output;
  if (Array.isArray(out) && out.some(isHideOutputMarker)) {
    return [];
  }
  if (out === undefined || out === null) return [];
  if (typeof out === 'string') {
    if (out.length === 0) return [];
    return [{ type: 'content', content: { type: 'text', text: out } }];
  }
  let text: string;
  try {
    text = JSON.stringify(out);
  } catch {
    text = '[object]';
  }
  if (!text) return [];
  return [{ type: 'content', content: { type: 'text', text } }];
}
