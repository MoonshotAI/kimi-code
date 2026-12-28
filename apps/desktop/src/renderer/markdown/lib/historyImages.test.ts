import { afterEach, describe, expect, it, vi } from 'vitest';
import { createImageObjectUrl, releaseImageObjectUrl, retainImageObjectUrl } from '../../core/lib';
import { createHistoryImageCache, imageResolverToken, tagImageResolver } from './historyImages';

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubObjectUrls() {
  let seq = 0;
  const create = vi.fn(() => `blob:tracked-${++seq}`);
  const revoke = vi.fn();
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: create, revokeObjectURL: revoke }));
  return { create, revoke };
}

describe('history image reuse', () => {
  it('reuses only successful results for the same content and message', () => {
    const cache = createHistoryImageCache();
    const key = {};
    const results = new Map([['ok.png', 'data:image/png;base64,AA'], ['failed.png', ''], ['missing.png', 'missing.png'], ['big.png', 'blob:local-image']]);
    cache.set(key, 'original', results);
    results.set('ok.png', 'changed');
    expect(cache.get(key, 'original')).toEqual(new Map([['ok.png', 'data:image/png;base64,AA']]));
    expect(cache.get({}, 'original')).toBeUndefined();
    expect(cache.get(key, 'edited')).toBeUndefined();
    expect(cache.get(key, 'original')).toBeUndefined();
  });

  it('isolates caches belonging to different conversations', () => {
    const first = createHistoryImageCache();
    const second = createHistoryImageCache();
    const key = {};
    first.set(key, 'body', new Map([['a.png', 'data:image/png;base64,AA']]));
    expect(second.get(key, 'body')).toBeUndefined();
  });

  it('evicts the least recently used content at the image count limit', () => {
    const cache = createHistoryImageCache();
    const keys = Array.from({ length: 129 }, () => ({}));
    for (const key of keys.slice(0, 128)) cache.set(key, 'body', new Map([['a.png', 'data:image/png;base64,AA']]));
    expect(cache.get(keys[0]!, 'body')).toBeDefined();
    cache.set(keys[128]!, 'body', new Map([['b.png', 'data:image/png;base64,BB']]));
    expect(cache.get(keys[0]!, 'body')).toBeDefined();
    expect(cache.get(keys[1]!, 'body')).toBeUndefined();
    expect(cache.get(keys[128]!, 'body')).toBeDefined();
  });

  it('counts multiple images in one message and rejects an oversized group', () => {
    const cache = createHistoryImageCache();
    const first = {};
    const second = {};
    const images = new Map(Array.from({ length: 128 }, (_, i) => [`${i}.png`, `data:image/png;base64,${i}`]));
    cache.set(first, 'body', images);
    cache.set(second, 'body', new Map([['new.png', 'data:image/png;base64,AA']]));
    expect(cache.get(first, 'body')).toBeUndefined();
    images.set('extra.png', 'data:image/png;base64,BB');
    cache.set(first, 'body', images);
    expect(cache.get(first, 'body')).toBeUndefined();
    expect(cache.get(second, 'body')).toBeDefined();
  });

  it('limits retained string bytes and does not charge replaced entries twice', () => {
    const cache = createHistoryImageCache();
    const first = {};
    const second = {};
    const large = 'data:image/png;base64,' + 'A'.repeat(6 * 1024 * 1024);
    const images = new Map([['a.png', large]]);
    cache.set(first, 'body', images);
    cache.set(first, 'body', images);
    cache.set(second, 'body', images);
    expect(cache.get(first, 'body')).toBeDefined();
    expect(cache.get(second, 'body')).toBeDefined();
    cache.set({}, 'body', images);
    expect(cache.get(first, 'body')).toBeUndefined();
    expect(cache.get(second, 'body')).toBeDefined();
    cache.set(first, 'body', new Map([['huge.png', large.repeat(3)]]));
    expect(cache.get(first, 'body')).toBeUndefined();
    expect(cache.get(second, 'body')).toBeDefined();
  });

  it('retains tracked blob URLs across producer release and revokes them on dispose', () => {
    const { revoke } = stubObjectUrls();
    const cache = createHistoryImageCache();
    const key = {};
    const url = createImageObjectUrl(new Blob([new Uint8Array(1024)], { type: 'image/png' }));

    cache.set(key, 'body', new Map([['shot.png', url]]));
    releaseImageObjectUrl(url);
    expect(revoke).not.toHaveBeenCalled();
    expect(cache.get(key, 'body')).toEqual(new Map([['shot.png', url]]));

    cache.set(key, 'body updated', new Map([['shot.png', url]]));
    expect(revoke).not.toHaveBeenCalled();
    expect(cache.get(key, 'body updated')).toEqual(new Map([['shot.png', url]]));

    cache.dispose();
    expect(revoke).toHaveBeenCalledExactlyOnceWith(url);
    expect(cache.get(key, 'body updated')).toBeUndefined();
  });

  it('ignores writes after dispose so late async responses cannot leak blob URLs', () => {
    const { revoke } = stubObjectUrls();
    const cache = createHistoryImageCache();
    cache.dispose();
    const url = createImageObjectUrl(new Blob([new Uint8Array(64)], { type: 'image/png' }));

    cache.set({}, 'body', new Map([['shot.png', url]]));
    releaseImageObjectUrl(url);

    expect(revoke).toHaveBeenCalledExactlyOnceWith(url);
  });

  it('evicts least recently used blob entries at the blob byte limit without revoking active consumers', () => {
    const { revoke } = stubObjectUrls();
    const cache = createHistoryImageCache();
    const makeSizedBlob = (size: number) => ({ size } as Blob);
    const firstKey = {};
    const secondKey = {};
    const thirdKey = {};
    const sharedKey = {};

    const first = createImageObjectUrl(makeSizedBlob(30 * 1024 * 1024));
    const second = createImageObjectUrl(makeSizedBlob(30 * 1024 * 1024));
    const third = createImageObjectUrl(makeSizedBlob(30 * 1024 * 1024));

    cache.set(firstKey, 'body', new Map([['a.png', first]]));
    cache.set(secondKey, 'body', new Map([['b.png', second]]));
    cache.set(sharedKey, 'body', new Map([['b-copy.png', second]]));
    releaseImageObjectUrl(first);
    releaseImageObjectUrl(second);

    const holdFirst = retainImageObjectUrl(first);
    expect(holdFirst).toBeDefined();

    cache.set(thirdKey, 'body', new Map([['c.png', third]]));
    releaseImageObjectUrl(third);
    expect(cache.get(firstKey, 'body')).toBeUndefined();
    expect(cache.get(secondKey, 'body')).toEqual(new Map([['b.png', second]]));
    expect(cache.get(sharedKey, 'body')).toEqual(new Map([['b-copy.png', second]]));
    expect(cache.get(thirdKey, 'body')).toEqual(new Map([['c.png', third]]));
    expect(revoke).not.toHaveBeenCalled();

    holdFirst!();
    expect(revoke).toHaveBeenCalledExactlyOnceWith(first);

    const oversized = createImageObjectUrl(makeSizedBlob(70 * 1024 * 1024));
    cache.set({}, 'body', new Map([['huge.png', oversized]]));
    releaseImageObjectUrl(oversized);
    expect(revoke).toHaveBeenCalledWith(oversized);
    expect(cache.get(secondKey, 'body')).toBeDefined();

    const beforeClear = cache.generation();
    cache.clear();
    expect(cache.generation()).toBe(beforeClear + 1);
    expect(revoke).toHaveBeenCalledWith(second);
    expect(revoke).toHaveBeenCalledWith(third);
    cache.dispose();
    expect(cache.generation()).toBe(beforeClear + 2);
  });

  it('releases sole and shared blob references accurately on delete', () => {
    const { revoke } = stubObjectUrls();
    const cache = createHistoryImageCache();
    const makeSizedBlob = (size: number) => ({ size } as Blob);
    const keyA = {};
    const keyB = {};
    const keyC = {};

    const shared = createImageObjectUrl(makeSizedBlob(40 * 1024 * 1024));
    const replacement = createImageObjectUrl(makeSizedBlob(40 * 1024 * 1024));

    cache.set(keyA, 'body-a', new Map([['a.png', shared], ['a-dup.png', shared]]));
    cache.set(keyB, 'body-b', new Map([['b.png', shared]]));
    releaseImageObjectUrl(shared);

    cache.delete(keyA);
    expect(cache.get(keyA, 'body-a')).toBeUndefined();
    expect(cache.get(keyB, 'body-b')).toEqual(new Map([['b.png', shared]]));
    expect(revoke).not.toHaveBeenCalled();

    cache.delete(keyB);
    expect(cache.get(keyB, 'body-b')).toBeUndefined();
    expect(revoke).toHaveBeenCalledExactlyOnceWith(shared);

    cache.set(keyC, 'body-c', new Map([['c.png', replacement]]));
    releaseImageObjectUrl(replacement);
    expect(cache.get(keyC, 'body-c')).toEqual(new Map([['c.png', replacement]]));
    expect(revoke).toHaveBeenCalledTimes(1);

    cache.delete(keyC);
    expect(revoke).toHaveBeenCalledWith(replacement);
  });

  it('invalidates cached entries when the resolver identity or token changes', () => {
    const { revoke } = stubObjectUrls();
    const cache = createHistoryImageCache();
    const key = {};
    const url = createImageObjectUrl(new Blob([new Uint8Array(64)], { type: 'image/png' }));
    const resolverV1 = tagImageResolver(async (src: string) => src, 'cwd:v1');
    const resolverV2 = tagImageResolver(async (src: string) => src, 'cwd:v2');

    expect(imageResolverToken(resolverV1)).toBe('cwd:v1');
    expect(imageResolverToken(resolverV2)).toBe('cwd:v2');
    expect(imageResolverToken(async (src: string) => src)).toBeUndefined();

    cache.set(key, 'body', new Map([['shot.png', url]]), imageResolverToken(resolverV1));
    releaseImageObjectUrl(url);
    expect(cache.get(key, 'body', imageResolverToken(resolverV1))).toEqual(new Map([['shot.png', url]]));
    expect(revoke).not.toHaveBeenCalled();

    expect(cache.get(key, 'body', imageResolverToken(resolverV2))).toBeUndefined();
    expect(revoke).toHaveBeenCalledExactlyOnceWith(url);
    expect(cache.get(key, 'body', imageResolverToken(resolverV1))).toBeUndefined();
  });

  it('assigns distinct monotonic generations across separate cache instances', () => {
    const first = createHistoryImageCache();
    const second = createHistoryImageCache();

    expect(second.generation()).toBeGreaterThan(first.generation());
    first.dispose();
    const third = createHistoryImageCache();
    expect(third.generation()).toBeGreaterThan(first.generation());
    expect(third.generation()).toBeGreaterThan(second.generation());
    second.dispose();
    third.dispose();
  });
});
