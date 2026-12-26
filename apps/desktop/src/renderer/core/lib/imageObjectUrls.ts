const owners = new Map<string, number>();

export function createImageObjectUrl(blob: Blob): string {
  const url = URL.createObjectURL(blob);
  owners.set(url, 1);
  return url;
}

export function retainImageObjectUrl(url: string): (() => void) | undefined {
  if (!url.startsWith('blob:')) return;
  const count = owners.get(url);
  if (count === undefined) return;
  owners.set(url, count + 1);
  return () => releaseImageObjectUrl(url);
}

export function releaseImageObjectUrl(url: string): void {
  const count = owners.get(url);
  if (count === undefined) return;
  if (count > 1) {
    owners.set(url, count - 1);
    return;
  }
  owners.delete(url);
  URL.revokeObjectURL(url);
}
