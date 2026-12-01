import { afterEach, describe, expect, it } from 'bun:test';
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openSuperAgentDaemonLog } from '#/cli/sub/superagent/daemon';
import { enforceLogSizeCap, watchLogSize } from '#/cli/sub/web/ensure-daemon';

const dirs: string[] = [];

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kimi-daemon-log-cap-'));
  dirs.push(dir);
  return dir;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('daemon log size cap', () => {
  it('truncates a log that exceeded the cap', () => {
    const path = join(tempDir(), 'daemon.log');
    writeFileSync(path, 'x'.repeat(4096));

    expect(enforceLogSizeCap(path, 1024)).toBe(true);
    expect(statSync(path).size).toBe(0);
  });

  it('leaves a log under the cap alone', () => {
    const path = join(tempDir(), 'daemon.log');
    writeFileSync(path, 'x'.repeat(512));

    expect(enforceLogSizeCap(path, 1024)).toBe(false);
    expect(statSync(path).size).toBe(512);
  });

  it('ignores a log that does not exist', () => {
    expect(enforceLogSizeCap(join(tempDir(), 'missing.log'), 1024)).toBe(false);
  });

  it('caps a log that keeps growing while the daemon runs', async () => {
    const path = join(tempDir(), 'daemon.log');
    writeFileSync(path, '');
    const stop = watchLogSize(path, 1024, 5);
    const fd = openSync(path, 'a');
    let peak = 0;
    for (let index = 0; index < 40; index += 1) {
      writeSync(fd, 'x'.repeat(512));
      peak = Math.max(peak, statSync(path).size);
      await sleep(2);
    }
    await sleep(25);
    stop();
    closeSync(fd);

    expect(peak).toBeLessThan(40 * 512);
    expect(statSync(path).size).toBeLessThanOrEqual(1024 + 512);
  });

  it('opens the superagent daemon log in append mode so a truncate holds', () => {
    const path = join(tempDir(), 'daemon.log');
    writeFileSync(path, 'old\n');

    const fd = openSuperAgentDaemonLog(path);
    writeSync(fd, 'new\n');
    closeSync(fd);

    expect(readFileSync(path, 'utf8')).toBe('old\nnew\n');
  });
});
