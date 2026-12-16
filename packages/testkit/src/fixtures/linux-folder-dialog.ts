import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { until } from './wait';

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
  const key = (value: string) => xdotool('key', '--window', id, value);
  await xdotool('windowfocus', '--sync', id);
  if (folder === undefined) {
    await key('Escape');
  } else {
    await key('ctrl+l');
    await key('ctrl+a');
    await xdotool('type', '--window', id, '--delay', '2', pathToFileURL(folder).href);
    await key('Return');
  }
  let confirmed = false;
  await until('the native Add folder dialog to close', async () => {
    if ((await find()) === undefined) return true;
    if (folder !== undefined && !confirmed) {
      confirmed = true;
      await key('Return');
    }
    return undefined;
  });
}
