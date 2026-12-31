import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MUX_PERSIST_SECONDS = 60;
const MUX_CONTROL_PATH_MAX_BYTES = 80;
const MUX_HASH_HEX_LENGTH = 40;

interface SshMultiplexOptions {
  readonly platform?: NodeJS.Platform;
  readonly directory?: string;
}

function resolveControlPath(options: SshMultiplexOptions): string | undefined {
  const platform = options.platform ?? process.platform;
  if (platform === 'win32') return undefined;
  const uid = typeof process.getuid === 'function' ? String(process.getuid()) : 'user';
  const preferred = options.directory ?? join(tmpdir(), `kimi-ssh-mux-${uid}`);
  const candidates = [...new Set([preferred, join('/tmp', `km-${uid}`)])];
  for (const directory of candidates) {
    const expandedBytes = Buffer.byteLength(join(directory, 'cm-'), 'utf8') + MUX_HASH_HEX_LENGTH;
    if (expandedBytes > MUX_CONTROL_PATH_MAX_BYTES) continue;
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
    } catch {
      continue;
    }
    return join(directory, 'cm-%C');
  }
  return undefined;
}

export function sshMultiplexArgs(options: SshMultiplexOptions = {}): string[] {
  const controlPath = resolveControlPath(options);
  if (controlPath === undefined) return [];
  return [
    '-o',
    'ControlMaster=auto',
    '-o',
    `ControlPath=${controlPath}`,
    '-o',
    `ControlPersist=${String(MUX_PERSIST_SECONDS)}`,
    '-o',
    'ClearAllForwardings=yes',
  ];
}

export function sshMultiplexExitArgs(options: SshMultiplexOptions = {}): string[] {
  const controlPath = resolveControlPath(options);
  return controlPath === undefined ? [] : ['-o', `ControlPath=${controlPath}`, '-O', 'exit'];
}
