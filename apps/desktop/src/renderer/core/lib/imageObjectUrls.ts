const owners = new Map<string, { count: number; bytes: number; onRevoke?: () => void }>();

export function createImageObjectUrl(blob: Blob, onRevoke?: () => void): string {
  const url = URL.createObjectURL(blob);
  owners.set(url, { count: 1, bytes: blob.size, onRevoke });
  return url;
}

export function imageObjectUrlBytes(url: string): number | undefined {
  return owners.get(url)?.bytes;
}

export function retainImageObjectUrl(url: string): (() => void) | undefined {
  if (!url.startsWith('blob:')) return;
  const owner = owners.get(url);
  if (!owner) return;
  owner.count++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    releaseImageObjectUrl(url);
  };
}

export function releaseImageObjectUrl(url: string): void {
  const owner = owners.get(url);
  if (!owner || --owner.count > 0) return;
  owners.delete(url);
  owner.onRevoke?.();
  URL.revokeObjectURL(url);
}
