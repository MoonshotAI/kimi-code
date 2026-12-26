import { onScopeDispose, shallowReactive, watch } from 'vue';
import { createImageObjectUrl, releaseImageObjectUrl } from '../../core/lib';

const bitmap = /^data:(image\/(?:png|gif|jpe?g|webp|avif|bmp));base64,/i;
const inlineLimit = 2 * 1024 * 1024;

export function isDirectImage(url: string): boolean {
  return url.startsWith('blob:') || bitmap.test(url);
}

function bitmapUrl(data: string): string | undefined {
  const header = bitmap.exec(data);
  const decode = (Uint8Array as Uint8ArrayConstructor & { fromBase64?: (s: string) => Uint8Array<ArrayBuffer> }).fromBase64;
  if (!header || !decode || typeof URL.createObjectURL !== 'function') return;
  try {
    const bytes = decode(data.slice(header[0].length));
    return createImageObjectUrl(new Blob([bytes], { type: header[1] }));
  } catch {
    return;
  }
}

export function useLocalImageUrls(sources: () => (string | undefined)[]) {
  const objects = shallowReactive(new Map<string, string>());
  watch(sources, (urls) => {
    const active = new Set(urls.filter((url): url is string => !!url && url.length > inlineLimit));
    for (const [data, url] of objects) {
      if (!active.has(data)) {
        objects.delete(data);
        releaseImageObjectUrl(url);
      }
    }
    for (const data of active) {
      if (objects.has(data)) continue;
      const url = bitmapUrl(data);
      if (url) objects.set(data, url);
    }
  }, { immediate: true });
  onScopeDispose(() => {
    for (const url of objects.values()) releaseImageObjectUrl(url);
  });
  return (url: string) => objects.get(url) ?? url;
}
