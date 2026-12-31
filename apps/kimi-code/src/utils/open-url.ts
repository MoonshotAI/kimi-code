import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';

import { resolveCommandPath } from '#/utils/process/resolve-command';

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'kimi-code:']);
const WINDOWS_OPEN_SCRIPT =
  'try { Start-Process -FilePath $env:KIMI_CODE_OPEN_URL -ErrorAction Stop } catch { exit 1 }';

export interface ExternalBrowserEnvironment {
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly resolveCommand?: (name: string) => string | undefined;
  readonly fileExists?: (path: string) => boolean;
}

function nonEmptyEnv(env: NodeJS.ProcessEnv, key: string): boolean {
  const val = env[key];
  return typeof val === 'string' && val.trim().length > 0;
}

export function canOpenExternalBrowser(options: ExternalBrowserEnvironment = {}): boolean {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const resolveCommand = options.resolveCommand ?? resolveCommandPath;
  const fileExists = options.fileExists ?? existsSync;

  if (
    nonEmptyEnv(env, 'SSH_CONNECTION') ||
    nonEmptyEnv(env, 'SSH_CLIENT') ||
    nonEmptyEnv(env, 'SSH_TTY')
  ) {
    return false;
  }

  if (platform === 'darwin') {
    return resolveCommand('open') !== undefined;
  }
  if (platform === 'win32') {
    return resolveCommand('powershell.exe') !== undefined;
  }

  const isWsl = nonEmptyEnv(env, 'WSL_DISTRO_NAME') || nonEmptyEnv(env, 'WSL_INTEROP');
  if (isWsl) {
    return resolveCommand('xdg-open') !== undefined;
  }

  const inContainer =
    fileExists('/.dockerenv') ||
    fileExists('/run/.containerenv') ||
    nonEmptyEnv(env, 'CONTAINER') ||
    nonEmptyEnv(env, 'KUBERNETES_SERVICE_HOST');
  if (inContainer && !nonEmptyEnv(env, 'BROWSER')) {
    return false;
  }

  if (!nonEmptyEnv(env, 'DISPLAY') && !nonEmptyEnv(env, 'WAYLAND_DISPLAY')) {
    return false;
  }

  return resolveCommand('xdg-open') !== undefined;
}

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
