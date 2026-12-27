import { writeFileSync } from 'node:fs';

const TERMINAL_DEVICE = process.platform === 'win32' ? 'CON' : '/dev/tty';

export function notify(line) {
  const text = line + '\n';
  try {
    writeFileSync(TERMINAL_DEVICE, text);
  } catch {
    process.stdout.write(text);
  }
}
