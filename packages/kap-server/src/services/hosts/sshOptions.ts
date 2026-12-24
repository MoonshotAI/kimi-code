import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MUX_PERSIST_SECONDS = 60;
const MUX_CONTROL_PATH_MAX_BYTES = 80;

export function sshMultiplexArgs(
  options: { platform?: NodeJS.Platform; directory?: string } = {},
): string[] {
  const platform = options.platform ?? process.platform;
  if (platform === 'win32') return [];
  const uid = typeof process.getuid === 'function' ? String(process.getuid()) : 'user';
  const preferred = options.directory ?? join(tmpdir(), `kimi-ssh-mux-${uid}`);
  const candidates = [...new Set([preferred, join('/tmp', `km-${uid}`)])];
  for (const directory of candidates) {
    // %C expands to a 40-char hash. OpenSSH also binds a temporary socket at
    // "<ControlPath>.<16 chars>" (+17 bytes), which must fit sun_path (104 on macOS, 108 on Linux).
    const expandedBytes = Buffer.byteLength(join(directory, 'cm-'), 'utf8') + 40;
    if (expandedBytes > MUX_CONTROL_PATH_MAX_BYTES) continue;
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
    } catch {
      continue;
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
  return [];
}
