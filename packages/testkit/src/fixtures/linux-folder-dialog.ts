import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { until } from '#/fixtures/wait';

const execute = promisify(execFile);

async function xdotool(...args: string[]): Promise<string> {
  const { stdout } = await execute('xdotool', args, { timeout: 3_000 });
  return stdout.trim();
}

export async function answerLinuxFolderDialog(pid: number, folder: string | undefined): Promise<void> {
  if (process.platform !== 'linux' || !Number.isSafeInteger(pid) || pid < 1) throw new Error('A Linux Electron process is required.');
  const find = async () => {
    try {
      const id = await xdotool('search', '--all', '--onlyvisible', '--pid', String(pid), '--name', '^Add$');
      if (!/^\d+$/.test(id)) throw new Error(`Expected one native Add dialog for process ${pid}, found ${JSON.stringify(id)}.`);
      return id;
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 1 && 'stderr' in error && !error.stderr) return undefined;
      throw error;
    }
  };
  const id = await until('Electron to show the native Add folder dialog', find);
  await xdotool('windowfocus', '--sync', id);
  const input = async (...args: string[]) => {
    if (await xdotool('getwindowfocus') !== id) throw new Error('The native Add dialog lost focus.');
    await xdotool(...args);
  };
  if (folder === undefined) {
    await input('key', 'Escape');
  } else {
    await input('key', 'ctrl+l');
    await input('key', 'ctrl+a');
    for (const part of folder.match(/[ -~]+|[^ -~]/gu) ?? []) {
      const code = part.codePointAt(0)!;
      if (code >= 32 && code <= 126) await input('type', '--delay', '5', '--', part);
      else await input('key', 'ctrl+shift+u', ...code.toString(16).split(''), 'space');
    }
    await input('key', 'alt+o');
  }
  await until('the native Add folder dialog to close', async () => {
    if ((await find()) === undefined) return true;
    if (folder !== undefined) await input('key', 'alt+o');
    return undefined;
  }, { intervalMs: 350 });
}
