import type { ContentPart, WireEntry } from './agent-record-types';

const BLOBREF_PROTOCOL = 'blobref:';

function isBlobRef(url: string): boolean {
  return url.startsWith(BLOBREF_PROTOCOL);
}

export function resolveBlobRefUrl(
  url: string,
  sessionId: string,
  agentId: string,
  baseUrl: string = '',
): string {
  if (!isBlobRef(url)) return url;
  const rest = url.slice(BLOBREF_PROTOCOL.length);
  const semiIdx = rest.indexOf(';');
  if (semiIdx === -1) return url;
  const mimeType = rest.slice(0, semiIdx);
  const hash = rest.slice(semiIdx + 1);
  if (hash.length === 0) return url;
  const path = `/api/sessions/${encodeURIComponent(sessionId)}/blobs/${encodeURIComponent(hash)}?agent=${encodeURIComponent(agentId)}&mime=${encodeURIComponent(mimeType)}`;
  return baseUrl ? `${baseUrl}${path}` : path;
}

export function rehydrateWireEntries(
  entries: readonly WireEntry[],
  sessionId: string,
  agentId: string,
  baseUrl: string = '',
): void {
  for (const entry of entries) {
    rehydrateRecord(entry.data as Record<string, unknown>, sessionId, agentId, baseUrl);
  }
}

function rehydrateRecord(
  record: Record<string, unknown>,
  sessionId: string,
  agentId: string,
  baseUrl: string,
): void {
  const type = record['type'];
  if (type === 'turn.prompt' || type === 'turn.steer') {
    rehydrateParts(record['input'], sessionId, agentId, baseUrl);
    return;
  }
  if (type === 'context.append_message') {
    const message = asRecord(record['message']);
    rehydrateParts(message?.['content'], sessionId, agentId, baseUrl);
    return;
  }
  if (type === 'context.append_loop_event') {
    const event = asRecord(record['event']);
    if (event?.['type'] === 'tool.result') {
      const result = asRecord(event['result']);
      if (result !== undefined && typeof result['output'] !== 'string') {
        rehydrateParts(result['output'], sessionId, agentId, baseUrl);
      }
    } else if (event?.['type'] === 'content.part') {
      rehydrateParts([event['part']], sessionId, agentId, baseUrl);
    }
    return;
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function rehydrateParts(
  parts: unknown,
  sessionId: string,
  agentId: string,
  baseUrl: string,
): void {
  if (!Array.isArray(parts)) return;
  for (const part of parts as ContentPart[]) {
    if (part === null || typeof part !== 'object') continue;
    switch (part.type) {
      case 'image_url':
        part.imageUrl.url = resolveBlobRefUrl(part.imageUrl.url, sessionId, agentId, baseUrl);
        break;
      case 'audio_url':
        part.audioUrl.url = resolveBlobRefUrl(part.audioUrl.url, sessionId, agentId, baseUrl);
        break;
      case 'video_url':
        part.videoUrl.url = resolveBlobRefUrl(part.videoUrl.url, sessionId, agentId, baseUrl);
        break;
      default:
        break;
    }
  }
}

export function isSafeBlobHash(hash: string): boolean {
  return /^[a-f0-9]{64}$/.test(hash);
}
