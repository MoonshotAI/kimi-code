import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { IBlobStore } from '#/persistence/interface/blobStore';
import {
  IFileService,
  fileNotFoundError,
  isFileId,
  type FileMeta,
  type FileReadRange,
  type GetResult,
  type SaveOptions,
} from './fileService';

const BLOB_SCOPE = 'files';
const META_SCOPE = 'file';
const LEGACY_INDEX_KEY = 'index.json';
const META_SUFFIX = '.json';
const PRUNE_INTERVAL_MS = 60_000;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

interface LegacyIndexFile {
  readonly version: 1;
  readonly files: FileMeta[];
}

function isFileMeta(value: unknown): value is FileMeta {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const meta = value as Record<string, unknown>;
  return (
    typeof meta['id'] === 'string' &&
    isFileId(meta['id']) &&
    typeof meta['name'] === 'string' &&
    typeof meta['media_type'] === 'string' &&
    typeof meta['size'] === 'number' &&
    Number.isSafeInteger(meta['size']) &&
    meta['size'] >= 0 &&
    typeof meta['created_at'] === 'string' &&
    (meta['expires_at'] === undefined || typeof meta['expires_at'] === 'string')
  );
}

function metaKey(fileId: string): string {
  return `${fileId}${META_SUFFIX}`;
}

function parseMeta(raw: Uint8Array, fileId: string): FileMeta | undefined {
  try {
    const parsed: unknown = JSON.parse(textDecoder.decode(raw));
    return isFileMeta(parsed) && parsed.id === fileId ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function isExpired(meta: FileMeta, now: number): boolean {
  return meta.expires_at !== undefined && Date.parse(meta.expires_at) <= now;
}

export class FileServiceImpl implements IFileService {
  declare readonly _serviceBrand: undefined;

  private lastPruneAt = 0;

  constructor(@IBlobStore private readonly blobs: IBlobStore) {}

  async save(source: Readable, filename: string, options: SaveOptions = {}): Promise<FileMeta> {
    await this.pruneExpired();

    const id = `f_${randomUUID()}`;
    let size = 0;
    const counting = async function* (): AsyncIterable<Uint8Array> {
      for await (const chunk of source) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
        size += buf.length;
        yield buf;
      }
    };
    try {
      await this.blobs.putStream(BLOB_SCOPE, id, counting());
    } catch (error) {
      await this.blobs.delete(BLOB_SCOPE, id).catch(() => undefined);
      throw error;
    }

    const now = Date.now();
    const meta: FileMeta = {
      id,
      name: options.name ?? filename,
      media_type: options.mimeType ?? 'application/octet-stream',
      size,
      created_at: new Date(now).toISOString(),
      expires_at:
        options.expiresInSec === undefined
          ? undefined
          : new Date(now + options.expiresInSec * 1000).toISOString(),
    };
    await this.blobs.put(META_SCOPE, metaKey(id), textEncoder.encode(JSON.stringify(meta)));
    return meta;
  }

  async get(fileId: string): Promise<GetResult> {
    if (!isFileId(fileId)) {
      throw fileNotFoundError(fileId);
    }
    const meta = await this.readMeta(fileId);
    if (meta === undefined) {
      throw fileNotFoundError(fileId);
    }
    if (isExpired(meta, Date.now())) {
      await this.removeEntry(fileId).catch(() => undefined);
      throw fileNotFoundError(fileId);
    }
    if (!(await this.blobs.has(BLOB_SCOPE, fileId))) {
      await this.blobs.delete(META_SCOPE, metaKey(fileId)).catch(() => undefined);
      throw fileNotFoundError(fileId);
    }

    return {
      meta,
      stream: (range?: FileReadRange) =>
        Readable.from(this.blobs.getStream(BLOB_SCOPE, fileId, range)),
    };
  }

  async delete(fileId: string): Promise<void> {
    if (!isFileId(fileId)) {
      throw fileNotFoundError(fileId);
    }
    if ((await this.readMeta(fileId)) === undefined) {
      throw fileNotFoundError(fileId);
    }
    await this.removeEntry(fileId);
  }

  private async readMeta(fileId: string): Promise<FileMeta | undefined> {
    const raw = await this.blobs.get(META_SCOPE, metaKey(fileId));
    if (raw !== undefined) return parseMeta(raw, fileId);
    const legacy = await this.blobs.get(META_SCOPE, LEGACY_INDEX_KEY);
    if (legacy === undefined) return undefined;
    try {
      const parsed = JSON.parse(textDecoder.decode(legacy)) as Partial<LegacyIndexFile> | null;
      if (!Array.isArray(parsed?.files)) return undefined;
      return parsed.files.find((entry) => isFileMeta(entry) && entry.id === fileId);
    } catch {
      return undefined;
    }
  }

  private async removeEntry(fileId: string): Promise<void> {
    await Promise.all([
      this.blobs.delete(BLOB_SCOPE, fileId),
      this.blobs.delete(META_SCOPE, metaKey(fileId)),
    ]);
  }

  private async pruneExpired(): Promise<void> {
    const now = Date.now();
    if (now - this.lastPruneAt < PRUNE_INTERVAL_MS) return;
    this.lastPruneAt = now;
    const keys = await this.blobs.list(META_SCOPE, 'f_').catch(() => []);
    await Promise.all(
      keys
        .filter((key) => key.endsWith(META_SUFFIX))
        .map(async (key) => {
          const fileId = key.slice(0, -META_SUFFIX.length);
          if (!isFileId(fileId)) return;
          const meta = await this.readMeta(fileId).catch(() => undefined);
          if (meta !== undefined && isExpired(meta, now)) {
            await this.removeEntry(fileId).catch(() => undefined);
          }
        }),
    );
  }
}
