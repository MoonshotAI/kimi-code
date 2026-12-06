import { createHash } from 'node:crypto';
import type { ContentPart } from '@moonshot-ai/core/llm/message';
import { abortable } from '#/_base/utils/abort';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IBlobStore } from '#/persistence/interface/blobStore';
import {
  BLOBREF_PROTOCOL,
  type DehydratedParts,
  IAgentBlobService,
  MISSING_MEDIA_PLACEHOLDER,
  type PendingBlob,
} from './agentBlobService';
import { ByteLruCache } from './byteLruCache';

const DEFAULT_THRESHOLD = 4096;
const DEFAULT_MAX_CACHE_SIZE = 50 * 1024 * 1024;
const DATA_URI_HEADER_RE = /^data:([^;]+);base64,/;
const BLOBREF_HASH_RE = /^[0-9a-f]{64}$/;

export class AgentBlobServiceImpl implements IAgentBlobService {
  declare readonly _serviceBrand: undefined;

  private readonly storageScope: string;
  private readonly cache = new ByteLruCache(DEFAULT_MAX_CACHE_SIZE);
  private readonly pendingWrites = new Map<string, Buffer>();

  constructor(
    @IBlobStore private readonly blobs: IBlobStore,
    @IAgentScopeContext agentCtx: IAgentScopeContext,
  ) {
    this.storageScope = agentCtx.scope('blobs');
  }

  protected get threshold(): number {
    return DEFAULT_THRESHOLD;
  }

  isBlobRef(url: string): boolean {
    return url.startsWith(BLOBREF_PROTOCOL);
  }

  dehydrateParts(parts: readonly ContentPart[]): DehydratedParts {
    const pending = new Map<string, Buffer>();
    let changed = false;
    const out: ContentPart[] = [];
    for (const part of parts) {
      const next = this.rewriteMediaUrls(part, (url) => this.maybeOffloadString(url, pending));
      if (next !== part) changed = true;
      out.push(next);
    }
    return {
      parts: changed ? out : parts,
      blobs: [...pending].map(([hash, data]) => ({ hash, data })),
    };
  }

  async writeBlobs(blobs: readonly PendingBlob[]): Promise<void> {
    for (const blob of blobs) {
      const data = this.pendingWrites.get(blob.hash) ?? Buffer.from(blob.data);
      await this.blobs.put(this.storageScope, blob.hash, data);
      if (this.pendingWrites.get(blob.hash) === data) {
        this.pendingWrites.delete(blob.hash);
      }
    }
  }

  async loadParts(parts: readonly ContentPart[], signal?: AbortSignal): Promise<readonly ContentPart[]> {
    let changed = false;
    const out: ContentPart[] = [];
    for (const part of parts) {
      signal?.throwIfAborted();
      const next = await this.rewriteMediaUrlsAsync(part, async (url) => {
        if (!this.isBlobRef(url)) return url;
        return (await this.loadBlobRefUrl(url, signal)) ?? MISSING_MEDIA_PLACEHOLDER;
      });
      signal?.throwIfAborted();
      if (next !== part) changed = true;
      out.push(next);
    }
    return changed ? out : parts;
  }

  private rewriteMediaUrls(
    part: ContentPart,
    transformUrl: (url: string) => string,
  ): ContentPart {
    let updated: Record<string, unknown> | undefined;
    for (const [key, container, url] of mediaEntries(part)) {
      const next = transformUrl(url);
      if (next === url) continue;
      updated ??= { ...part };
      updated[key] = { ...container, url: next };
    }
    return updated === undefined ? part : (updated as unknown as ContentPart);
  }

  private async rewriteMediaUrlsAsync(
    part: ContentPart,
    transformUrl: (url: string) => Promise<string>,
  ): Promise<ContentPart> {
    let updated: Record<string, unknown> | undefined;
    for (const [key, container, url] of mediaEntries(part)) {
      const next = await transformUrl(url);
      if (next === url) continue;
      updated ??= { ...part };
      updated[key] = { ...container, url: next };
    }
    return updated === undefined ? part : (updated as unknown as ContentPart);
  }

  private async loadBlobRefUrl(url: string, signal?: AbortSignal): Promise<string | undefined> {
    const ref = parseBlobRef(url);
    if (ref === undefined) return undefined;

    const payload = await this.readBlob(ref.hash, signal);
    if (payload === undefined) return undefined;

    return formatDataUri(ref.mimeType, payload);
  }

  private async readBlob(hash: string, signal?: AbortSignal): Promise<Buffer | undefined> {
    signal?.throwIfAborted();
    const pending = this.pendingWrites.get(hash);
    if (pending !== undefined) return pending;

    const cached = this.cache.get(hash);
    if (cached !== undefined) return cached;

    const read = this.blobs.get(this.storageScope, hash).catch(() => undefined);
    const payload = signal === undefined ? await read : await abortable(read, signal);
    signal?.throwIfAborted();
    if (payload === undefined) return undefined;

    const buffer = Buffer.from(payload);
    this.cache.set(hash, buffer);
    return buffer;
  }

  private maybeOffloadString(value: string, pending: Map<string, Buffer>): string {
    if (this.isBlobRef(value)) return value;

    const match = DATA_URI_HEADER_RE.exec(value);
    if (match === null) return value;

    const mimeType = match[1]!;
    const payload = value.slice(match[0].length);
    if (payload.length < this.threshold) return value;

    const hash = createHash('sha256').update(payload, 'utf8').digest('hex');
    if (!this.pendingWrites.has(hash) && !pending.has(hash) && this.cache.get(hash) === undefined) {
      const binary = Buffer.from(payload, 'base64');
      this.pendingWrites.set(hash, binary);
      this.cache.set(hash, binary);
      pending.set(hash, binary);
    }
    return formatBlobRef(mimeType, hash);
  }
}

function formatBlobRef(mimeType: string, hash: string): string {
  return `${BLOBREF_PROTOCOL}${mimeType};${hash}`;
}

function parseBlobRef(url: string): { mimeType: string; hash: string } | undefined {
  if (!url.startsWith(BLOBREF_PROTOCOL)) return undefined;
  const rest = url.slice(BLOBREF_PROTOCOL.length);
  const semiIdx = rest.indexOf(';');
  if (semiIdx <= 0) return undefined;
  const hash = rest.slice(semiIdx + 1);
  if (!BLOBREF_HASH_RE.test(hash)) return undefined;
  return { mimeType: rest.slice(0, semiIdx), hash };
}

function formatDataUri(mimeType: string, payload: Buffer): string {
  return `data:${mimeType};base64,${payload.toString('base64')}`;
}

function mediaEntries(part: ContentPart): [string, Record<string, unknown>, string][] {
  const entries: [string, Record<string, unknown>, string][] = [];
  for (const [key, value] of Object.entries(part)) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) continue;
    const container = value as Record<string, unknown>;
    if (typeof container['url'] === 'string') entries.push([key, container, container['url']]);
  }
  return entries;
}
