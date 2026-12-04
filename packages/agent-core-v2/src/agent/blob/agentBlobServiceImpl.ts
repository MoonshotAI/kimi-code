import { createHash } from 'node:crypto';
import type { ContentPart } from '@moonshot-ai/core/llm/message';
import { abortable } from '#/_base/utils/abort';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IBlobStore } from '#/persistence/interface/blobStore';
import {
  BLOBREF_PROTOCOL,
  IAgentBlobService,
  MISSING_MEDIA_PLACEHOLDER,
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

  async offloadParts(parts: readonly ContentPart[]): Promise<readonly ContentPart[]> {
    let changed = false;
    const out: ContentPart[] = [];
    for (const part of parts) {
      const next = await this.offloadContentPart(part);
      if (next !== part) changed = true;
      out.push(next);
    }
    return changed ? out : parts;
  }

  async loadParts(parts: readonly ContentPart[], signal?: AbortSignal): Promise<readonly ContentPart[]> {
    let changed = false;
    const out: ContentPart[] = [];
    for (const part of parts) {
      signal?.throwIfAborted();
      const next = await this.loadContentPart(part, signal);
      signal?.throwIfAborted();
      if (next !== part) changed = true;
      out.push(next);
    }
    return changed ? out : parts;
  }

  private offloadContentPart(part: ContentPart): Promise<ContentPart> {
    return this.rewriteMediaUrls(part, (url) => this.maybeOffloadString(url));
  }

  private loadContentPart(part: ContentPart, signal?: AbortSignal): Promise<ContentPart> {
    return this.rewriteMediaUrls(part, async (url) => {
      if (!this.isBlobRef(url)) return url;
      return (await this.loadBlobRefUrl(url, signal)) ?? MISSING_MEDIA_PLACEHOLDER;
    });
  }

  private async rewriteMediaUrls(
    part: ContentPart,
    transformUrl: (url: string) => Promise<string>,
  ): Promise<ContentPart> {
    let updated: Record<string, unknown> | undefined;
    for (const [key, value] of Object.entries(part)) {
      const mediaObj = asMediaContainer(value);
      if (mediaObj === undefined) continue;

      const url = mediaObj.url;
      if (typeof url !== 'string') continue;

      const newUrl = await transformUrl(url);
      if (newUrl === url) continue;

      if (updated === undefined) updated = { ...part };
      updated[key] = { ...(value as object), url: newUrl };
    }
    return updated === undefined ? part : (updated as unknown as ContentPart);
  }

  private async loadBlobRefUrl(url: string, signal?: AbortSignal): Promise<string | undefined> {
    const ref = parseBlobRef(url);
    if (ref === undefined) return undefined;
    signal?.throwIfAborted();

    const payload = await this.readBlob(ref.hash, signal);
    if (payload === undefined) return undefined;

    signal?.throwIfAborted();
    return formatDataUri(ref.mimeType, payload);
  }

  private async readBlob(hash: string, signal?: AbortSignal): Promise<Buffer | undefined> {
    signal?.throwIfAborted();
    const cached = this.cache.get(hash);
    if (cached !== undefined) return cached;

    const payload = signal === undefined
      ? await this.blobs.get(this.storageScope, hash).catch(() => undefined)
      : await this.readBlobStream(hash, signal).catch(() => undefined);
    signal?.throwIfAborted();
    if (payload === undefined) return undefined;

    const buffer = Buffer.from(payload);
    this.cache.set(hash, buffer);
    return buffer;
  }

  private async readBlobStream(hash: string, signal: AbortSignal): Promise<Buffer | undefined> {
    const iterator = this.blobs.getStream(this.storageScope, hash)[Symbol.asyncIterator]();
    const onAbort = (): void => {
      void iterator.return?.().catch(() => undefined);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const next = await abortable(iterator.next(), signal);
        if (next.done) break;
        chunks.push(next.value);
        total += next.value.byteLength;
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
    if (chunks.length > 0) return Buffer.concat(chunks, total);
    return (await this.blobs.has(this.storageScope, hash).catch(() => false)) ? Buffer.alloc(0) : undefined;
  }

  private async maybeOffloadString(value: string): Promise<string> {
    if (this.isBlobRef(value)) return value;

    const match = DATA_URI_HEADER_RE.exec(value);
    if (match === null) return value;

    const mimeType = match[1]!;
    const payload = value.slice(match[0].length);
    if (payload.length < this.threshold) return value;

    return this.writeBlob(mimeType, payload);
  }

  private async writeBlob(mimeType: string, base64Payload: string): Promise<string> {
    const hash = createHash('sha256').update(base64Payload, 'utf8').digest('hex');
    const binary = Buffer.from(base64Payload, 'base64');
    await this.blobs.put(this.storageScope, hash, binary);
    this.cache.set(hash, binary);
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

function asMediaContainer(value: unknown): { url: unknown } | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const obj = value as Record<string, unknown>;
  return 'url' in obj ? (obj as { url: unknown }) : undefined;
}

