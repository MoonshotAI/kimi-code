import { createImageObjectUrl, releaseImageObjectUrl, retainImageObjectUrl } from '../../core/lib';

const bitmap = /^data:(image\/(?:png|gif|jpe?g|webp|avif|bmp));base64,/i;
const inlineLimit = 2 * 1024 * 1024;
const displayed = new Map<string, string>();
const blobInvalidators = new Set<(url: string) => void>();
const MAX_REVOKED_URLS = 128;
const revokedBlobUrls = new Set<string>();

function releaseOnce(url: string): () => void {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    releaseImageObjectUrl(url);
  };
}

export function noteCreatedLocalImageBlobUrl(url: string): void {
  revokedBlobUrls.delete(url);
}

export function noteRevokedLocalImageBlobUrl(url: string): void {
  if (!url.startsWith('blob:')) return;
  if (revokedBlobUrls.has(url)) revokedBlobUrls.delete(url);
  else if (revokedBlobUrls.size >= MAX_REVOKED_URLS) {
    const oldest = revokedBlobUrls.values().next().value;
    if (oldest !== undefined) revokedBlobUrls.delete(oldest);
  }
  revokedBlobUrls.add(url);
}

export function isRevokedLocalImageBlobUrl(url: string): boolean {
  return revokedBlobUrls.has(url);
}

export function registerLocalImageBlobInvalidator(invalidate: (url: string) => void): () => void {
  blobInvalidators.add(invalidate);
  return () => {
    blobInvalidators.delete(invalidate);
  };
}

export function invalidateLocalImageBlobUrl(url: string): void {
  if (!url.startsWith('blob:')) return;
  for (const invalidate of blobInvalidators) invalidate(url);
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
    let url = '';
    url = createImageObjectUrl(new Blob([bytes], { type: header[1] }), () => {
      noteRevokedLocalImageBlobUrl(url);
      onRevoke?.();
    });
    noteCreatedLocalImageBlobUrl(url);
    return url;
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
