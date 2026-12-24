import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MUX_PERSIST_SECONDS = 60;

export function sshMultiplexArgs(
  options: { platform?: NodeJS.Platform; directory?: string } = {},
): string[] {
  const platform = options.platform ?? process.platform;
  if (platform === 'win32') return [];
  const uid = typeof process.getuid === 'function' ? String(process.getuid()) : 'user';
  const directory = options.directory ?? join(tmpdir(), `kimi-ssh-mux-${uid}`);
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
  } catch {
    return [];
  }
  return [
    '-o',
    'ControlMaster=auto',
    '-o',
    `ControlPath=${join(directory, 'cm-%C')}`,
    '-o',
    `ControlPersist=${String(MUX_PERSIST_SECONDS)}`,
  ];
}
