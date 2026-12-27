import { createImageObjectUrl, releaseImageObjectUrl, retainImageObjectUrl } from '../../core/lib';

const bitmap = /^data:(image\/(?:png|gif|jpe?g|webp|avif|bmp));base64,/i;
const inlineLimit = 2 * 1024 * 1024;
const displayed = new Map<string, string>();

function releaseOnce(url: string): () => void {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    releaseImageObjectUrl(url);
  };
}

export function isDirectImage(url: string): boolean {
  return url.startsWith('blob:') || bitmap.test(url);
}

export function displayImageUrl(source: string): string {
  return displayed.get(source) ?? source;
}

function bitmapUrl(source: string, onRevoke?: () => void): string | undefined {
  if (source.length <= inlineLimit || typeof URL.createObjectURL !== 'function') return;
  const header = bitmap.exec(source);
  const decode = (Uint8Array as Uint8ArrayConstructor & { fromBase64?: (s: string) => Uint8Array<ArrayBuffer> }).fromBase64;
  if (!header || !decode) return;
  try {
    const bytes = decode(source.slice(header[0].length));
    return createImageObjectUrl(new Blob([bytes], { type: header[1] }), onRevoke);
  } catch {
    return;
  }
}

export function materializeLocalImage(source: string): { url: string; release?: () => void } {
  if (source.startsWith('blob:')) return { url: source, release: retainImageObjectUrl(source) };
  const url = bitmapUrl(source);
  if (!url) return { url: source };
  return { url, release: releaseOnce(url) };
}

export function acquireLocalImage(source: string, opts?: { convert?: boolean }) {
  const cached = displayed.get(source);
  if (cached) return { url: cached, release: retainImageObjectUrl(cached) };
  if (opts?.convert === false) return { url: source, release: retainImageObjectUrl(source) };
  const url = bitmapUrl(source, () => displayed.delete(source));
  if (!url) return { url: source, release: retainImageObjectUrl(source) };
  displayed.set(source, url);
  return { url, release: releaseOnce(url) };
}
