import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { TestkitError, WaitTimeoutError } from '#/errors';
import { TIMEOUTS } from '#/fixtures/timeouts';
import { until } from '#/fixtures/wait';

const run = promisify(execFile);
const LISTING_BUFFER = 64 * 1024 * 1024;
const COMMAND_SHOWN = 300;
const WINDOWS_QUERY_ATTEMPT_MS = 10_000;
const POSIX_FIXED_FIELDS = 4;
const POSIX_START_FIELDS = 5;
const POSIX_COLUMNS = ['pid=', 'ppid=', 'pgid=', 'stat=', 'lstart=', 'args='].flatMap((column) => ['-o', column]);
const WINDOWS_PROCESS_QUERY = [
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;',
  'Get-CimInstance Win32_Process | ForEach-Object {',
  '[pscustomobject]@{ pid = [int]$_.ProcessId; parent = [int]$_.ParentProcessId;',
  "started = if ($_.CreationDate) { [string]$_.CreationDate.ToFileTimeUtc() } else { '0' };",
  'executable = $_.ExecutablePath;',
  'activity = "$($_.KernelModeTime + $_.UserModeTime) $($_.ReadOperationCount + $_.WriteOperationCount + $_.OtherOperationCount)";',
  'command = if ($_.CommandLine) { $_.CommandLine } else { $_.Name } } } | ConvertTo-Json -Compress',
].join(' ');

export interface ProcessEntry {
  readonly pid: number;
  readonly parent: number;
  readonly group?: number;
  readonly started: string;
  readonly command: string;
  readonly executable?: string;
  readonly activity?: string;
}

export interface LeftoverOptions {
  readonly timeoutMs?: number;
  readonly onListing?: (table: readonly ProcessEntry[], survivors: readonly ProcessEntry[]) => void;
  readonly describe?: (entry: ProcessEntry) => string;
  readonly settle?: (left: readonly ProcessEntry[]) => Promise<boolean>;
  readonly exclude?: (table: readonly ProcessEntry[]) => readonly ProcessEntry[];
}

export async function listProcesses(timeoutMs: number = TIMEOUTS.server): Promise<readonly ProcessEntry[]> {
  return process.platform === 'win32' ? listWindowsProcesses(timeoutMs) : listPosixProcesses();
}

export function processTree(root: number, table: readonly ProcessEntry[], platform: NodeJS.Platform = process.platform): readonly ProcessEntry[] {
  return processSubtrees(
    table.filter((entry) => entry.pid === root),
    table,
    platform,
  );
}

export async function childProcessTree(child: number | undefined, onListing?: LeftoverOptions['onListing']): Promise<readonly ProcessEntry[]> {
  if (child === undefined) return [];
  const table = await listProcesses();
  const root = table.find((entry) => entry.pid === child);
  if (root === undefined) {
    onListing?.(table, []);
    return [];
  }
  if (root.parent !== process.pid) {
    throw new TestkitError(
      `Process ${child} is not a child of this test process (its parent is ${root.parent}), so the processes it starts cannot be told apart from the rest of the machine: ${describeProcess(root)}`,
    );
  }
  const tree = processTree(child, table);
  onListing?.(table, tree);
  return tree;
}

export async function processesLeftBehind(tree: readonly ProcessEntry[], options: LeftoverOptions = {}): Promise<readonly ProcessEntry[]> {
  if (tree.length === 0) return [];
  const follow = trackProcesses(tree, options.exclude);
  let survivors = tree;
  try {
    await until(
      'the processes the product started to exit',
      async () => {
        const table = await listProcesses();
        survivors = follow(table);
        options.onListing?.(table, survivors);
        return survivors.length === 0;
      },
      { timeoutMs: options.timeoutMs ?? TIMEOUTS.wait, intervalMs: process.platform === 'win32' ? 1_000 : 200 },
    );
  } catch (error) {
    if (!(error instanceof WaitTimeoutError) || error.cause !== undefined) throw error;
  }
  return survivors;
}

export function trackProcesses(
  tree: readonly ProcessEntry[],
  exclude?: (table: readonly ProcessEntry[]) => readonly ProcessEntry[],
): (table: readonly ProcessEntry[]) => readonly ProcessEntry[] {
  let known = tree;
  return (table) => {
    const self = table.find((entry) => entry.pid === process.pid);
    const visible = exclude === undefined ? table : exclude(table);
    const others = visible.filter((entry) => entry !== self);
    const identities = new Set(known.map(identity));
    const alive = others.filter((entry) => identities.has(identity(entry)));
    const groups = new Set(alive.flatMap((entry) => (entry.group === undefined || self?.group === undefined || entry.group === self.group ? [] : [entry.group])));
    known = processSubtrees([...alive, ...others.filter((entry) => entry.group !== undefined && groups.has(entry.group))], others);
    return known;
  };
}

export async function stopProcesses(entries: readonly ProcessEntry[], describe = describeProcess): Promise<void> {
  if (entries.length === 0) return;
  const wanted = new Set(entries.map(identity));
  const failures = (await listProcesses()).flatMap((entry) => (wanted.has(identity(entry)) ? forceStop(entry, describe) : []));
  if (failures.length > 0) throw new TestkitError(`Could not stop ${failures.length} process(es):\n${failures.join('\n')}`);
}

export async function stopLeftoverProcesses(tree: readonly ProcessEntry[], options?: LeftoverOptions): Promise<string | undefined> {
  const left = await processesLeftBehind(tree, options);
  if (left.length === 0 || (await options?.settle?.(left)) === true) return undefined;
  const listed = left.map((entry) => `- ${(options?.describe ?? describeProcess)(entry)}`).join('\n');
  try {
    await stopProcesses(left, options?.describe);
    return `${left.length} process(es); the test stopped them:\n${listed}`;
  } catch (error) {
    return `${left.length} process(es):\n${listed}\n${error instanceof Error ? error.message : String(error)}`;
  }
}

export function describeProcess(entry: ProcessEntry): string {
  const group = entry.group === undefined ? '' : `, group ${entry.group}`;
  const command = entry.command.length > COMMAND_SHOWN ? `${entry.command.slice(0, COMMAND_SHOWN)}…` : entry.command;
  return `pid ${entry.pid} (parent ${entry.parent}${group}): ${command}`;
}

export function processSubtrees(
  roots: readonly ProcessEntry[],
  table: readonly ProcessEntry[],
  platform: NodeJS.Platform = process.platform,
): readonly ProcessEntry[] {
  const children = new Map<number, ProcessEntry[]>();
  for (const entry of table) {
    if (entry.pid === entry.parent) continue;
    const siblings = children.get(entry.parent);
    if (siblings === undefined) children.set(entry.parent, [entry]);
    else siblings.push(entry);
  }
  const found = new Map(roots.map((root) => [identity(root), root]));
  const queue = [...found.values()];
  for (let index = 0; index < queue.length; index += 1) {
    const parent = queue[index]!;
    for (const child of children.get(parent.pid) ?? []) {
      const key = identity(child);
      if (found.has(key) || !startedNoEarlier(child, parent, platform)) continue;
      found.set(key, child);
      queue.push(child);
    }
  }
  return [...found.values()];
}

function identity(entry: ProcessEntry): string {
  return `${entry.pid}@${entry.started}`;
}

export function startedNoEarlier(child: ProcessEntry, parent: ProcessEntry, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== 'win32') return true;
  return BigInt(child.started) >= BigInt(parent.started);
}

function forceStop(entry: ProcessEntry, describe: (entry: ProcessEntry) => string): string[] {
  try {
    process.kill(entry.pid, 'SIGKILL');
    return [];
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH' ? [] : [`- ${describe(entry)}: ${String(error)}`];
  }
}

async function listPosixProcesses(): Promise<readonly ProcessEntry[]> {
  const { stdout } = await run('ps', ['-A', '-ww', ...POSIX_COLUMNS], {
    maxBuffer: LISTING_BUFFER,
    timeout: TIMEOUTS.server,
    env: { ...process.env, LC_ALL: undefined, LC_TIME: 'C' },
  });
  return stdout.split('\n').flatMap(posixEntry);
}

function posixEntry(line: string): ProcessEntry[] {
  const fields = line.trim().split(/\s+/);
  if (fields.length < POSIX_FIXED_FIELDS + POSIX_START_FIELDS) return [];
  const [pid, parent, group] = fields.slice(0, 3).map(Number) as [number, number, number];
  const state = fields[3]!;
  if (![pid, parent, group].every(Number.isSafeInteger) || state.startsWith('Z')) return [];
  const startEnd = POSIX_FIXED_FIELDS + POSIX_START_FIELDS;
  return [{ pid, parent, group, started: fields.slice(POSIX_FIXED_FIELDS, startEnd).join(' '), command: fields.slice(startEnd).join(' ') }];
}

async function queryWindowsProcesses(timeoutMs: number): Promise<string> {
  const encoded = Buffer.from(WINDOWS_PROCESS_QUERY, 'utf16le').toString('base64');
  const query = async (timeout: number): Promise<string> =>
    (await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { maxBuffer: LISTING_BUFFER, timeout, windowsHide: true })).stdout;
  const attempts = timeoutMs <= WINDOWS_QUERY_ATTEMPT_MS ? [timeoutMs] : [WINDOWS_QUERY_ATTEMPT_MS, timeoutMs - WINDOWS_QUERY_ATTEMPT_MS];
  const failures: string[] = [];
  let cause: unknown;
  for (const timeout of attempts) {
    try {
      return await query(timeout);
    } catch (error) {
      failures.push(queryFailure(error, timeout));
      cause = error;
    }
  }
  throw new TestkitError(`PowerShell could not list the Windows processes: ${failures.join('; then ')}`, { cause });
}

export function queryFailure(error: unknown, timeoutMs: number): string {
  const { killed, code, signal, stderr } = error as { killed?: boolean; code?: number | string | null; signal?: string | null; stderr?: string };
  if (killed === true && code === null) return `no answer within ${timeoutMs} ms`;
  const reported = [...(stderr ?? '').matchAll(/<S S="Error">([^<]*)<\/S>/g)].map(([, text]) => text).join('').replaceAll(/(?:_x[\dA-F]{4}_|\s)+/g, ' ').trim();
  const said = reported === '' && !(stderr ?? '').startsWith('#< CLIXML') ? (stderr ?? '').trim() : reported;
  return `it ended with ${code ?? signal ?? String(error)}${said === '' ? ' and reported no error' : `: ${said.slice(0, COMMAND_SHOWN)}`}`;
}

async function listWindowsProcesses(timeoutMs: number): Promise<readonly ProcessEntry[]> {
  const stdout = await queryWindowsProcesses(timeoutMs);
  const parsed: unknown = JSON.parse(stdout);
  const records: readonly unknown[] = Array.isArray(parsed) ? parsed : [parsed];
  return records.flatMap((record) => {
    const { pid, parent, started, command, executable, activity } = record as Record<string, unknown>;
    if (typeof pid !== 'number' || typeof parent !== 'number') return [];
    return [{
      pid, parent,
      started: typeof started === 'string' ? started : '0',
      command: typeof command === 'string' ? command : '',
      ...(typeof executable === 'string' ? { executable } : {}),
      ...(typeof activity === 'string' ? { activity } : {}),
    }];
  });
}
