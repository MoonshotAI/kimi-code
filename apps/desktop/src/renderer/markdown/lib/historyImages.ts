import type { InjectionKey } from 'vue';
import { imageObjectUrlBytes, retainImageObjectUrl } from '../../core/lib';

const MAX_IMAGES = 128;
const MAX_STRING_BYTES = 32 * 1024 * 1024;
const MAX_BLOB_BYTES = 64 * 1024 * 1024;
const IMAGE_RESOLVER_TOKEN = Symbol('image-resolver-token');

type TaggedImageResolver = ((src: string) => Promise<string>) & {
  [IMAGE_RESOLVER_TOKEN]?: unknown;
};

export function tagImageResolver<T extends (src: string) => Promise<string>>(fn: T, token: unknown): T {
  (fn as TaggedImageResolver)[IMAGE_RESOLVER_TOKEN] = token;
  return fn;
}

export function imageResolverToken(fn: ((src: string) => Promise<string>) | undefined): unknown {
  return (fn as TaggedImageResolver | undefined)?.[IMAGE_RESOLVER_TOKEN];
}

type ImageEntry = {
  text: string;
  resolver?: unknown;
  images: Map<string, string>;
  stringBytes: number;
  blobUrls: string[];
  releases: (() => void)[];
};

export interface HistoryImageCache {
  get(key: object, text: string, resolver?: unknown): ReadonlyMap<string, string> | undefined;
  set(key: object, text: string, resolved: ReadonlyMap<string, string>, resolver?: unknown): void;
  delete(key: object): void;
  clear(): void;
  dispose(): void;
  generation(): number;
}

let nextGeneration = 1;

export function createHistoryImageCache(): HistoryImageCache {
  const entries = new Map<object, ImageEntry>();
  const retainedBlobs = new Map<string, { refs: number; bytes: number }>();
  let stringBytes = 0;
  let blobBytes = 0;
  let count = 0;
  let disposed = false;
  let currentGeneration = nextGeneration++;

  const remove = (key: object) => {
    const entry = entries.get(key);
    if (!entry) return;
    entries.delete(key);
    stringBytes -= entry.stringBytes;
    count -= entry.images.size;
    for (const url of entry.blobUrls) {
      const tracked = retainedBlobs.get(url);
      if (!tracked) continue;
      tracked.refs -= 1;
      if (tracked.refs <= 0) {
        retainedBlobs.delete(url);
        blobBytes -= tracked.bytes;
      }
    }
    for (const release of entry.releases) release();
  };

  const clearAll = () => {
    for (const key of entries.keys()) remove(key);
  };

  return {
    get(key: object, text: string, resolver?: unknown): ReadonlyMap<string, string> | undefined {
      if (disposed) return;
      const entry = entries.get(key);
      if (!entry) return;
      if (entry.text !== text || entry.resolver !== resolver) {
        remove(key);
        return;
      }
      entries.delete(key);
      entries.set(key, entry);
      return entry.images;
    },
    set(key: object, text: string, resolved: ReadonlyMap<string, string>, resolver?: unknown): void {
      if (disposed) return;
      const images = new Map<string, string>();
      const blobUrls: string[] = [];
      const releases: (() => void)[] = [];
      const uniqueBlobs = new Set<string>();
      let entryStringBytes = 2 * text.length;
      let entryBlobBytes = 0;

      for (const [src, url] of resolved) {
        if (!url || url === src) continue;
        if (url.startsWith('blob:')) {
          const release = retainImageObjectUrl(url);
          if (!release) continue;
          releases.push(release);
          blobUrls.push(url);
          images.set(src, url);
          entryStringBytes += 2 * (src.length + url.length);
          if (!uniqueBlobs.has(url)) {
            uniqueBlobs.add(url);
            entryBlobBytes += imageObjectUrlBytes(url) ?? 0;
          }
        } else {
          images.set(src, url);
          entryStringBytes += 2 * (src.length + url.length);
        }
      }

      if (!images.size || images.size > MAX_IMAGES || entryStringBytes > MAX_STRING_BYTES || entryBlobBytes > MAX_BLOB_BYTES) {
        for (const release of releases) release();
        remove(key);
        return;
      }

      remove(key);
      entries.set(key, { text, resolver, images, stringBytes: entryStringBytes, blobUrls, releases });
      stringBytes += entryStringBytes;
      count += images.size;
      for (const url of blobUrls) {
        const tracked = retainedBlobs.get(url);
        if (tracked) {
          tracked.refs += 1;
        } else {
          const size = imageObjectUrlBytes(url) ?? 0;
          retainedBlobs.set(url, { refs: 1, bytes: size });
          blobBytes += size;
        }
      }

      while (stringBytes > MAX_STRING_BYTES || blobBytes > MAX_BLOB_BYTES || count > MAX_IMAGES) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined || oldest === key) break;
        remove(oldest);
      }
    },
    delete(key: object): void {
      remove(key);
    },
    clear(): void {
      currentGeneration = nextGeneration++;
      clearAll();
    },
    dispose(): void {
      disposed = true;
      currentGeneration = nextGeneration++;
      clearAll();
    },
    generation(): number {
      return currentGeneration;
    },
  };
}

export const HistoryImageCacheKey: InjectionKey<HistoryImageCache> = Symbol('history-images');
