import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { describe, expect, it } from 'vitest';

import { descendantsOf, readTerminalProcesses } from '../../../src/main/terminal/processes';

describe.runIf(process.platform === 'win32')('Windows process query', () => {
  it('reads start times and finds a real child of this process', async () => {
    const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: ['pipe', 'ignore', 'ignore'] });
    try {
      await once(child, 'spawn');
      const entries = await readTerminalProcesses('win32');
      const self = entries.find(entry => entry.pid === process.pid);
      const found = descendantsOf(entries, process.pid).find(entry => entry.pid === child.pid);
      expect(found?.binary).toBe('node');
      expect(found?.startedAt).toBeGreaterThanOrEqual(self!.startedAt!);
    } finally {
      child.kill();
      await once(child, 'exit');
    }
  }, 20_000);
});
