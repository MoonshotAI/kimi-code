import type { ContentBlock, McpServer, ToolCallContent } from '@agentclientprotocol/sdk';
import {
  matchSingleMentionTag,
  mediaExtensionForMime,
  mentionLabel,
  normalizeImageMime,
  parseImageDataUrl,
  resourceLinkTag,
  resourceTag,
  type ContentPart,
  type ISessionMediaStore,
  type McpServerConfig,
} from '@moonshot-ai/agent-core-v2';
import type { ToolResultEvent } from '@moonshot-ai/agent-core-v2/events';
import type { ToolInputDisplay } from '@moonshot-ai/agent-core-v2/tool/toolInputDisplay';

import { log } from './log';
import { isHideOutputMarker } from './marker';

export interface AcpImage {
  readonly mimeType: string;
  readonly data: string;
}

/** ACP `annotations.audience`: when present, the block only goes to the listed roles. */
function isAssistantVisible(block: ContentBlock): boolean {
  const audience = block.annotations?.audience;
  return audience === undefined || audience === null || audience.includes('assistant');
}

export function acpBlocksToContentParts(blocks: readonly ContentBlock[]): readonly ContentPart[] {
  const out: ContentPart[] = [];
  for (const block of blocks) {
    if (!isAssistantVisible(block)) continue;
    if (block.type === 'text') {
      out.push({ type: 'text', text: block.text });
      continue;
    }
    if (block.type === 'image') {
      const url = `data:${block.mimeType};base64,${block.data}`;
      out.push({ type: 'image_url', imageUrl: { url } });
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
      out.push({ type: 'text', text: resourceLinkTag(block.uri, block.name) });
      continue;
    }
    if (block.type === 'resource') {
      const resource = block.resource;
      if ('text' in resource) {
        out.push({ type: 'text', text: resourceTag(resource.uri, resource.text) });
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

export function unreadableAttachments(blocks: readonly ContentBlock[]): string[] {
  return blocks.flatMap((block) => {
    if (!isAssistantVisible(block)) return [];
    if (block.type === 'audio') return [`audio (${block.mimeType})`];
    if (block.type !== 'resource' || 'text' in block.resource) return [];
    const { uri, mimeType } = block.resource;
    const name = mentionLabel({ uri }).slice(1);
    return [mimeType ? `${name} (${mimeType})` : name];
  });
}

export function userTextToAcpContent(text: string): ContentBlock {
  const mention = matchSingleMentionTag(text);
  if (mention === undefined) return { type: 'text', text };
  if (mention.text !== undefined) return { type: 'resource', resource: { uri: mention.uri, text: mention.text } };
  return { type: 'resource_link', uri: mention.uri, name: mention.name ?? mention.uri };
}

export async function materializePromptImageParts(
  parts: readonly ContentPart[],
  mediaStore: ISessionMediaStore | undefined,
): Promise<ContentPart[]> {
  if (mediaStore === undefined) return [...parts];
  const out: ContentPart[] = [];
  for (const part of parts) {
    if (part.type === 'image_url') {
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

export function displayBlockToDiff(block: ToolInputDisplay | undefined): ToolCallContent | undefined {
  const content = block === undefined ? null : displayBlockToAcpContent(block);
  return content?.type === 'diff' ? content : undefined;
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

const MEDIA_OPEN_TAG = /^<(?:image|video|audio|mcp_tool_result)\b[^>]*>$/;
const MEDIA_CLOSE_TAG = /^<\/(?:image|video|audio|mcp_tool_result)>$/;

function mediaUrl(part: ContentPart | undefined): string | undefined {
  if (part?.type === 'image_url') return part.imageUrl.url;
  if (part?.type === 'video_url') return part.videoUrl.url;
  return part?.type === 'audio_url' ? part.audioUrl.url : undefined;
}

export function toolPartsToAcpContent(
  parts: readonly ContentPart[],
  images?: ReadonlyMap<string, AcpImage>,
): ToolCallContent[] {
  return parts.flatMap((part, i): ToolCallContent[] => {
    if (part.type === 'text') {
      const wrapsMedia =
        (mediaUrl(parts[i + 1]) !== undefined && MEDIA_OPEN_TAG.test(part.text)) || (mediaUrl(parts[i - 1]) !== undefined && MEDIA_CLOSE_TAG.test(part.text));
      return part.text.length === 0 || wrapsMedia ? [] : [{ type: 'content', content: { type: 'text', text: part.text } }];
    }
    const url = mediaUrl(part) ?? '';
    const image = images?.get(url);
    if (image !== undefined) return [{ type: 'content', content: { type: 'image', ...image } }];
    if (/^https?:/i.test(url)) return [{ type: 'content', content: { type: 'resource_link', uri: url, name: url } }];
    return [{ type: 'content', content: { type: 'text', text: `[${part.type}]` } }];
  });
}

export function imageUrls(output: unknown): string[] {
  return isContentParts(output) ? output.flatMap((part) => (part.type === 'image_url' ? [part.imageUrl.url] : [])) : [];
}

function isContentParts(output: unknown): output is readonly ContentPart[] {
  return Array.isArray(output) && output.every((part: unknown) => {
    const { type, text, imageUrl, videoUrl, audioUrl } = (part ?? {}) as Record<string, unknown>;
    if (type === 'text') return typeof text === 'string';
    const media = type === 'image_url' ? imageUrl : type === 'video_url' ? videoUrl : type === 'audio_url' ? audioUrl : undefined;
    return typeof (media as { readonly url?: unknown } | undefined)?.url === 'string';
  });
}

export function toolResultToAcpContent(event: ToolResultEvent, images?: ReadonlyMap<string, AcpImage>): ToolCallContent[] {
  const out = event.output;
  if (Array.isArray(out) && out.some(isHideOutputMarker)) {
    return [];
  }
  if (out === undefined || out === null) return [];
  if (typeof out === 'string') {
    if (out.length === 0) return [];
    return [{ type: 'content', content: { type: 'text', text: out } }];
  }
  if (isContentParts(out)) return toolPartsToAcpContent(out, images);
  let text: string;
  try {
    text = JSON.stringify(out);
  } catch {
    text = '[object]';
  }
  if (!text) return [];
  return [{ type: 'content', content: { type: 'text', text } }];
}
