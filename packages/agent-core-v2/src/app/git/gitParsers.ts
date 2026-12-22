import type { FsGitStatus, FsGitStatusResponse, FsPullRequest } from './git';

const SHORT_HEAD_LENGTH = 7;
const ENTRY_FIELDS_BEFORE_PATH: Readonly<Record<string, number>> = { '1': 8, '2': 9, u: 10, '?': 1, '!': 1 };

export function parsePorcelain(
  stdout: string,
  filter: ReadonlySet<string> | undefined,
  pathPrefix = '',
): FsGitStatusResponse {
  const records = stdout.split('\0');
  let branch = '';
  let ahead = 0;
  let behind = 0;
  let upstream: string | undefined;
  let head: string | undefined;
  let detached = false;
  const entries = Object.create(null) as Record<string, FsGitStatus>;

  for (let i = 0; i < records.length; i++) {
    const record = records[i]!;
    if (record.startsWith('# ')) {
      const space = record.indexOf(' ', 2);
      if (space < 0) continue;
      const value = record.slice(space + 1);
      switch (record.slice(2, space)) {
        case 'branch.oid':
          if (value !== '(initial)') head = value.slice(0, SHORT_HEAD_LENGTH);
          break;
        case 'branch.head':
          if (value === '(detached)') detached = true;
          else branch = value;
          break;
        case 'branch.upstream':
          upstream = value;
          break;
        case 'branch.ab': {
          const counts = /^\+(\d+) -(\d+)$/.exec(value);
          if (counts !== null) {
            ahead = Number.parseInt(counts[1]!, 10);
            behind = Number.parseInt(counts[2]!, 10);
          }
          break;
        }
      }
      continue;
    }

    const kind = record.charAt(0);
    const fields = ENTRY_FIELDS_BEFORE_PATH[kind];
    if (fields === undefined) continue;
    const pathStart = nthSpaceIndex(record, fields) + 1;
    if (pathStart === 0) continue;
    if (kind === '2') i++;
    const xy = fields === 1 ? kind + kind : record.slice(2, 4);
    const repoPath = record.slice(pathStart);
    const wirePath = pathPrefix !== '' && repoPath.startsWith(pathPrefix)
      ? repoPath.slice(pathPrefix.length)
      : repoPath;

    if (filter !== undefined && !filter.has(wirePath)) continue;
    entries[wirePath] = collapseXY(xy);
  }

  return {
    branch,
    ahead,
    behind,
    entries,
    additions: 0,
    deletions: 0,
    pullRequest: null,
    upstream,
    head,
    detached,
  };
}

function nthSpaceIndex(text: string, n: number): number {
  let index = -1;
  for (let found = 0; found < n; found++) {
    index = text.indexOf(' ', index + 1);
    if (index < 0) return -1;
  }
  return index;
}

export function parseNumstat(stdout: string): {
  additions: number;
  deletions: number;
} {
  let additions = 0;
  let deletions = 0;
  for (const line of stdout.split('\n')) {
    if (line.length === 0) continue;
    const [addedText, deletedText] = line.split('\t');
    additions += parseNumstatCount(addedText);
    deletions += parseNumstatCount(deletedText);
  }
  return { additions, deletions };
}

const BINARY_PROBE_BYTES = 8_000;

export function countTextLines(bytes: Uint8Array): number {
  if (bytes.length === 0) return 0;
  if (bytes.subarray(0, BINARY_PROBE_BYTES).includes(0)) return 0;
  let lines = 0;
  for (const byte of bytes) {
    if (byte === 0x0a) lines++;
  }
  return bytes.at(-1) === 0x0a ? lines : lines + 1;
}

function parseNumstatCount(value: string | undefined): number {
  if (value === undefined || value === '-') return 0;
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function parseHeadBranch(head: string): string {
  const match = /^ref:[\t ]*refs\/heads\/(.+?)[\t ]*$/.exec(head.split(/\r?\n/, 1)[0] ?? '');
  return match?.[1] ?? '';
}

function collapseXY(xy: string): FsGitStatus {
  if (xy === '??') return 'untracked';
  if (xy === '!!') return 'ignored';
  const x = xy.charAt(0);
  const y = xy.charAt(1);
  const set = new Set([x, y]);

  if (
    xy === 'DD' ||
    xy === 'AU' ||
    xy === 'UD' ||
    xy === 'UA' ||
    xy === 'DU' ||
    xy === 'AA' ||
    xy === 'UU'
  ) {
    return 'conflicted';
  }
  if (set.has('D')) return 'deleted';
  if (set.has('M') || set.has('T')) return 'modified';
  if (set.has('R')) return 'renamed';
  if (set.has('C')) return 'renamed';
  if (set.has('A')) return 'added';
  return 'clean';
}

export function parsePullRequest(stdout: string): FsPullRequest | null {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const number = record['number'];
  const url = record['url'];
  const state = record['state'];
  if (typeof number !== 'number' || !Number.isInteger(number) || number <= 0) return null;
  if (typeof url !== 'string' || !isSafeHttpUrl(url)) return null;
  if (typeof state !== 'string') return null;
  const normalized = state.toLowerCase();
  if (normalized !== 'open' && normalized !== 'merged' && normalized !== 'closed') return null;
  if (normalized === 'open' && record['isDraft'] === true) return { number, state: 'draft', url };
  return { number, state: normalized, url };
}

function isSafeHttpUrl(value: string): boolean {
  if (hasControlChars(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

function hasControlChars(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}
