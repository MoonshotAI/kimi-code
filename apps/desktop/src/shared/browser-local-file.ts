import { pathToFileURL } from 'node:url';
import { win32 } from 'node:path';

export function localFileAddressUrl(address: string, platform: NodeJS.Platform = process.platform): string | null {
  const input = address.trim();
  if (/^file:/i.test(input)) {
    let url: URL;
    try {
      url = new URL(input);
    } catch {
      return null;
    }
    if (url.hostname !== '' && url.hostname.toLowerCase() !== 'localhost') return null;
    return url.href;
  }
  if (input.includes('\0')) return null;
  const windows = platform === 'win32';
  const absolute = windows ? /^[A-Za-z]:[\\/]/.test(input) && win32.isAbsolute(input) : input.startsWith('/');
  return absolute ? pathToFileURL(input, { windows }).href : null;
}
