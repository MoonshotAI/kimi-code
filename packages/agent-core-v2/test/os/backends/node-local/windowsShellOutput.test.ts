import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';

import { describe, expect, it, onTestFinished } from 'vitest';

import { HostProcessService } from '#/os/backends/node-local/hostProcessService';

describe.runIf(process.platform === 'win32')('Git Bash task output on Windows', () => {
  const bash = 'C:\\Program Files\\Git\\bin\\bash.exe';
  const service = new HostProcessService();

  async function workspace(base = tmpdir()) {
    const dir = await mkdtemp(join(base, 'task output '));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    return dir;
  }

  async function run(cwd: string, command: string, outputFile: string) {
    const child = await service.spawn(bash, ['-c', command], { cwd, outputFile });
    try {
      expect(await child.wait()).toBe(0);
    } finally {
      await child.dispose();
    }
  }

  it('reads the exact file named by a native Windows path', async () => {
    const dir = await workspace();
    const ready = join(dir, 'release');
    await writeFile(ready, 'ready');
    const output = join(dir, 'output.log');
    const quoted = ready.replaceAll("'", "'\\''");
    await run(dir, `printf '%s\\n' 'D:\\archive\\notes\\test\\report.txt'; if [ -e '${quoted}' ]; then echo done; fi`, output);
    expect(await readFile(output, 'utf8')).toBe('D:\\archive\\notes\\test\\report.txt\ndone\n');
  });

  it('uses the same drive as the host when the output path starts at the drive root', async () => {
    const dir = await workspace(process.cwd());
    const drive = parse(dir).root;
    const output = join(dir, "it's output.log");
    await run(dir, 'echo ready', output.slice(drive.length - 1));
    expect(await readFile(output, 'utf8')).toBe('ready\n');
  });

  it('preserves consecutive backslashes and digits in command text', async () => {
    const dir = await workspace();
    const output = join(dir, 'copy.log');
    const text = 'D:\\2026\\07\\01\\build\\\\notes';
    await run(dir, `printf '%s' '${text}'`, output);
    expect(await readFile(output, 'utf8')).toBe(text);
  });
});
