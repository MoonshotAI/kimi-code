import { open, readdir, rename, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

export interface JournalEvent {
  readonly seq: number;
  readonly at: number;
  readonly type: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface JournalReplay {
  readonly events: readonly JournalEvent[];
  readonly validBytes: number;
  readonly tailSeq: number;
  readonly tornTail: boolean;
}

export interface JournalArchive {
  readonly index: number;
  readonly path: string;
}

const NEWLINE = 0x0a;
const JOURNAL_SUFFIX = '.jsonl';

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function decodeJournalLine(line: string, previousSeq: number): JournalEvent | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
  if (!isRecord(parsed)) return undefined;
  const seq = parsed['seq'];
  const at = parsed['at'];
  const type = parsed['type'];
  const payload = parsed['payload'];
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq <= previousSeq) return undefined;
  if (typeof at !== 'number' || !Number.isFinite(at)) return undefined;
  if (typeof type !== 'string' || type.length === 0) return undefined;
  if (!isRecord(payload)) return undefined;
  return { seq, at, type, payload };
}

export async function readJournal(path: string, afterSeq = 0): Promise<JournalReplay> {
  let raw: Buffer;
  try {
    raw = Buffer.from(await Bun.file(path).arrayBuffer());
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { events: [], validBytes: 0, tailSeq: 0, tornTail: false };
    }
    throw error;
  }
  const events: JournalEvent[] = [];
  let offset = 0;
  let validBytes = 0;
  let tailSeq = 0;
  let tornTail = false;
  while (offset < raw.length) {
    const newline = raw.indexOf(NEWLINE, offset);
    if (newline === -1) {
      tornTail = true;
      break;
    }
    const event = decodeJournalLine(raw.subarray(offset, newline).toString('utf8'), tailSeq);
    if (event === undefined) {
      tornTail = true;
      break;
    }
    if (event.seq > afterSeq) events.push(event);
    tailSeq = event.seq;
    validBytes = newline + 1;
    offset = newline + 1;
  }
  return { events, validBytes, tailSeq, tornTail };
}

export async function appendJournalEvent(path: string, event: JournalEvent): Promise<void> {
  const line = `${JSON.stringify({
    seq: event.seq,
    at: event.at,
    type: event.type,
    payload: event.payload,
  })}\n`;
  const handle = await open(path, 'a');
  try {
    await handle.writeFile(line, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export function journalArchivePath(path: string, index: number): string {
  const stem = path.endsWith(JOURNAL_SUFFIX)
    ? path.slice(0, path.length - JOURNAL_SUFFIX.length)
    : path;
  return `${stem}.${String(index)}${JOURNAL_SUFFIX}`;
}

function archiveIndexOf(path: string, name: string): number | undefined {
  const base = basename(path);
  const stem = base.endsWith(JOURNAL_SUFFIX)
    ? base.slice(0, base.length - JOURNAL_SUFFIX.length)
    : base;
  if (!name.startsWith(`${stem}.`) || !name.endsWith(JOURNAL_SUFFIX)) return undefined;
  const middle = name.slice(stem.length + 1, name.length - JOURNAL_SUFFIX.length);
  if (!/^\d+$/.test(middle)) return undefined;
  const index = Number(middle);
  return Number.isSafeInteger(index) && index > 0 ? index : undefined;
}

export async function listJournalArchives(path: string): Promise<readonly JournalArchive[]> {
  let names: string[];
  try {
    names = await readdir(dirname(path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const archives: JournalArchive[] = [];
  for (const name of names) {
    const index = archiveIndexOf(path, name);
    if (index !== undefined) archives.push({ index, path: join(dirname(path), name) });
  }
  return archives.toSorted((left, right) => left.index - right.index);
}

export async function journalFileSize(path: string): Promise<number> {
  try {
    const info = await stat(path);
    return info.size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error;
  }
}

export async function rotateJournal(path: string): Promise<string> {
  const archives = await listJournalArchives(path);
  const nextIndex = (archives.at(-1)?.index ?? 0) + 1;
  const target = journalArchivePath(path, nextIndex);
  await rename(path, target);
  return target;
}

export async function readJournalChain(
  paths: readonly string[],
  afterSeq = 0,
): Promise<JournalReplay> {
  const events: JournalEvent[] = [];
  let floor = afterSeq;
  let tailSeq = 0;
  let validBytes = 0;
  let tornTail = false;
  for (const [index, path] of paths.entries()) {
    const replay = await readJournal(path, floor);
    events.push(...replay.events);
    tailSeq = Math.max(tailSeq, replay.tailSeq);
    floor = Math.max(floor, replay.tailSeq);
    if (index === paths.length - 1) {
      validBytes = replay.validBytes;
      tornTail = replay.tornTail;
    }
  }
  return { events, validBytes, tailSeq, tornTail };
}

export async function truncateJournal(path: string, validBytes: number): Promise<void> {
  let handle;
  try {
    handle = await open(path, 'r+');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  try {
    await handle.truncate(validBytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
}
