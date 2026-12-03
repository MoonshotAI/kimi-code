import { mkdir, mkdtemp, readdir, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';

export const PRODUCT_RECORD_MAX_BYTES = 16 * 1024 * 1024;

const SESSION_FOLDERS_LEFT_OUT = new Set(['file-history', 'presence']);

export interface TestHome {
  readonly root: string;
  readonly home: string;
  readonly dataDir: string;
  readonly workspace: string;
  remove(): Promise<void>;
}

export async function createTestHome(prefix = 'testkit'): Promise<TestHome> {
  const root = await mkdtemp(join(await realpath(tmpdir()), `${prefix}-`));
  const home = join(root, 'home');
  const dataDir = join(root, 'kimi-code-home');
  const workspace = join(root, 'workspace');
  await Promise.all([mkdir(home), mkdir(dataDir), mkdir(workspace)]);
  return {
    root,
    home,
    dataDir,
    workspace,
    remove: () => removeDirectory(root),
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
  const records = await Promise.all(named.map(([name, path]) => productRecord(name, path)));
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

async function productRecord(name: string, path: string): Promise<ProductRecord | undefined> {
  const size = await stat(path).then((stats) => stats.size, () => undefined);
  if (size === undefined) return undefined;
  return size > PRODUCT_RECORD_MAX_BYTES
    ? { name: `${name}.too-large.txt`, body: `${path} was not attached: it has ${size} bytes, over the limit of ${PRODUCT_RECORD_MAX_BYTES} bytes.` }
    : { name, path };
}

export function osHomeEnv(home: string): Record<string, string> {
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

export async function removeDirectory(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
