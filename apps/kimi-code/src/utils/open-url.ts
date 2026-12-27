import { execFile } from 'node:child_process';

import { resolveCommandPath } from '#/utils/process/resolve-command';

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'kimi-code:']);
const WINDOWS_OPEN_SCRIPT =
  'try { Start-Process -FilePath $env:KIMI_CODE_OPEN_URL -ErrorAction Stop } catch { exit 1 }';

export function openUrl(url: string, onError?: (error: Error) => void): void {
  if (/[\u0000-\u001F\u007F]/.test(url)) {
    onError?.(new Error('Refusing to open a URL containing control characters'));
    return;
  }
  let protocol: string;
  try {
    protocol = new URL(url).protocol.toLowerCase();
  } catch {
    onError?.(new Error('Refusing to open an invalid URL'));
    return;
  }
  if (!ALLOWED_PROTOCOLS.has(protocol)) {
    onError?.(new Error(`Refusing to open unsupported URL protocol: ${protocol}`));
    return;
  }
  const command: [string, string[]] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? [
            'powershell.exe',
            [
              '-NoProfile',
              '-NonInteractive',
              '-EncodedCommand',
              Buffer.from(WINDOWS_OPEN_SCRIPT, 'utf16le').toString('base64'),
            ],
          ]
        : ['xdg-open', [url]];
  const executable = resolveCommandPath(command[0]);
  if (executable === undefined) {
    onError?.(new Error(`Cannot find ${command[0]}`));
    return;
  }
  const options =
    process.platform === 'win32'
      ? { windowsHide: true, env: { ...process.env, KIMI_CODE_OPEN_URL: url } }
      : { windowsHide: true };
  execFile(executable, command[1], options, (error) => {
    if (error) onError?.(error);
  });
}
