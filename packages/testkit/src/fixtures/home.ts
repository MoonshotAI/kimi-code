import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, open, readdir, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { TestkitError } from '#/errors';

export const PRODUCT_RECORD_MAX_BYTES = 16 * 1024 * 1024;

export const UNUSUAL_PATH_PART = ' 测';

export function shortPathOf(longPath: string): string {
  if (process.platform !== 'win32') throw new TestkitError(`8.3 short names exist only on Windows, so ${longPath} has none here`);
  const result = spawnSync('cmd.exe', ['/d', '/u', '/v:off', '/s', '/c', '"for %I in ("%TESTKIT_LONG_PATH%") do @echo %~sI"'], {
    env: { ...process.env, TESTKIT_LONG_PATH: longPath },
    windowsVerbatimArguments: true,
  });
  const stderr = result.stderr.toString('utf16le').trim();
  if (result.status !== 0 || stderr !== '') {
    throw new TestkitError(`cmd.exe could not give the 8.3 short name of ${longPath} (exit ${result.status}): ${stderr}`, { cause: result.error });
  }
  const shortPath = result.stdout.toString('utf16le').trim();
  if (shortPath === longPath) {
    throw new TestkitError(`${longPath} has no 8.3 short name: every part already fits 8.3, or the volume does not create short names`);
  }
  return shortPath;
}

const SESSION_FOLDERS_LEFT_OUT = new Set(['file-history', 'presence']);

export const REMOVE_RETRY_BUDGET_MS = 5_000;
const REMOVE_RETRY_DELAY_MS = 100;
const REMOVE_ATTEMPTS = REMOVE_RETRY_BUDGET_MS / REMOVE_RETRY_DELAY_MS + 1;
const HELD_FILE_CODES = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY', 'EMFILE', 'ENFILE']);

export interface TestHome {
  readonly root: string;
  readonly home: string;
  readonly dataDir: string;
  readonly workspace: string;
  linkDirectory(target: string, path: string): Promise<void>;
  remove(onFirstFailure?: (error: NodeJS.ErrnoException) => void): Promise<void>;
}

export async function createTestHome(prefix = 'testkit'): Promise<TestHome> {
  const root = await mkdtemp(join(await realpath(tmpdir()), `${prefix}${UNUSUAL_PATH_PART}-`));
  const home = join(root, 'home');
  const dataDir = join(root, 'kimi-code-home');
  const workspace = join(root, 'workspace');
  await Promise.all([mkdir(home), mkdir(dataDir), mkdir(workspace)]);
  const links: string[] = [];
  return {
    root,
    home,
    dataDir,
    workspace,
    linkDirectory: async (target, path) => {
      links.push(path);
      await symlink(target, path, 'junction');
    },
    remove: onFirstFailure => removeDirectory(root, onFirstFailure, links),
  };
}

export type ProductRecord = { readonly name: string; readonly path: string } | { readonly name: string; readonly body: string };

export async function productRecords(home: TestHome): Promise<readonly ProductRecord[]> {
  const logs = join(home.dataDir, 'logs');
  const sessions = join(home.dataDir, 'sessions');
  const named: (readonly [name: string, path: string])[] = [];
  for (const file of await filesUnder(logs)) named.push([`product-log-${file}`, join(logs, file)]);
  for (const file of await filesUnder(sessions)) {
    const name = sessionRecordName(file);
    if (name !== undefined) named.push([name, join(sessions, file)]);
  }
  const records = await Promise.all(named.map(([name, path]) => productRecord(home, name, path)));
  return records.filter((record) => record !== undefined);
}

async function filesUnder(root: string): Promise<readonly string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .toSorted();
}

function sessionRecordName(file: string): string | undefined {
  const [, session, ...inside] = file.split('/');
  if (session === undefined || inside.length === 0 || inside.some((part) => SESSION_FOLDERS_LEFT_OUT.has(part))) return undefined;
  return `product-session-${session.replace(/^session_/, '').slice(0, 8)}/${inside.join('/')}`;
}

async function productRecord(home: TestHome, name: string, path: string): Promise<ProductRecord | undefined> {
  const file = await open(path).catch(() => undefined);
  if (file === undefined) return undefined;
  try {
    const { size } = await file.stat();
    if (size > PRODUCT_RECORD_MAX_BYTES) {
      return { name: `${name}.too-large.txt`, body: `${path} was not attached: it has ${size} bytes, over the limit of ${PRODUCT_RECORD_MAX_BYTES} bytes.` };
    }
    const snapshot = join(home.root, 'product-records', relative(home.dataDir, path));
    await mkdir(dirname(snapshot), { recursive: true });
    await writeFile(snapshot, await file.readFile());
    return { name, path: snapshot };
  } finally {
    await file.close();
  }
}

export function osHomeEnv(home: string) {
  return {
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_CACHE_HOME: join(home, '.cache'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
  };
}

async function unlinkAll(links: readonly string[]): Promise<void> {
  for (const link of links) {
    try {
      await unlink(link);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}

export async function removeDirectory(path: string, onFirstFailure?: (error: NodeJS.ErrnoException) => void, links: readonly string[] = []): Promise<void> {
  const deadline = Date.now() + REMOVE_RETRY_BUDGET_MS;
  for (let attempt = 1; ; attempt += 1) {
    try {
      await unlinkAll(links);
      await rm(path, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt === 1 && onFirstFailure) {
        try {
          onFirstFailure(error as NodeJS.ErrnoException);
        } catch {}
      }
      if (!HELD_FILE_CODES.has((error as NodeJS.ErrnoException).code ?? '')) throw error;
      if (attempt === REMOVE_ATTEMPTS || Date.now() >= deadline) {
        throw new TestkitError(
          `Could not remove ${path} within ${REMOVE_RETRY_BUDGET_MS / 1000} s, because something still holds or protects a file in it: ${(error as Error).message}`,
          { cause: error },
        );
      }
      await sleep(REMOVE_RETRY_DELAY_MS);
    }
  }
}
