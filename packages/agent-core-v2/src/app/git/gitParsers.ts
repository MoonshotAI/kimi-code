import type {
  FsGitStatus,
  FsGitStatusResponse,
  FsPullRequest,
  GitCommitSummary,
  GitFileChange,
  GitFileStatusCode,
  GitLineStats,
  GitRefSummary,
} from './git';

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
  let detached = false;
  const entries = Object.create(null) as Record<string, FsGitStatus>;

  for (let i = 0; i < records.length; i++) {
    const record = records[i]!;
    if (record.length === 0) continue;
    if (record.startsWith('## ')) {
      const parsed = parseBranchHeader(record.slice(3));
      branch = parsed.branch;
      ahead = parsed.ahead;
      behind = parsed.behind;
      upstream = parsed.upstream;
      detached = parsed.detached;
      continue;
    }

    if (record.length < 4) continue;
    const xy = record.slice(0, 2);
    const repoPath = record.slice(3);
    const wirePath = pathPrefix !== '' && repoPath.startsWith(pathPrefix)
      ? repoPath.slice(pathPrefix.length)
      : repoPath;

    if (xy.startsWith('R') || xy.startsWith('C')) {
      i++;
    }
    if (filter !== undefined && !filter.has(wirePath)) continue;
    const status = collapseXY(xy);
    entries[wirePath] = status;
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
    detached,
  };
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

function parseBranchHeader(rest: string): {
  branch: string;
  ahead: number;
  behind: number;
  upstream?: string;
  detached: boolean;
} {
  if (rest.startsWith('HEAD (no branch)')) {
    return { branch: '', ahead: 0, behind: 0, detached: true };
  }
  if (rest.startsWith('No commits yet on ')) {
    const unborn = rest.slice('No commits yet on '.length);
    const dots = unborn.indexOf('...');
    return { branch: dots >= 0 ? unborn.slice(0, dots) : unborn, ahead: 0, behind: 0, detached: false };
  }
  let branch = rest;
  let ahead = 0;
  let behind = 0;

  const bracket = rest.indexOf(' [');
  if (bracket >= 0) {
    branch = rest.slice(0, bracket);
    const sliced = rest.slice(bracket + 2, rest.length - 1);
    const aheadMatch = sliced.match(/ahead (\d+)/);
    const behindMatch = sliced.match(/behind (\d+)/);
    if (aheadMatch !== null) ahead = Number.parseInt(aheadMatch[1] ?? '0', 10) || 0;
    if (behindMatch !== null) behind = Number.parseInt(behindMatch[1] ?? '0', 10) || 0;
  }

  const dots = branch.indexOf('...');
  let upstream: string | undefined;
  if (dots >= 0) {
    upstream = branch.slice(dots + 3);
    branch = branch.slice(0, dots);
  }
  return { branch, ahead, behind, upstream, detached: false };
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

function stripPrefix(repoPath: string, pathPrefix: string): string {
  return pathPrefix !== '' && repoPath.startsWith(pathPrefix) ? repoPath.slice(pathPrefix.length) : repoPath;
}

function nthSpaceIndex(record: string, count: number): number {
  let index = -1;
  for (let n = 0; n < count; n++) {
    index = record.indexOf(' ', index + 1);
    if (index < 0) return -1;
  }
  return index;
}

function statusCode(letter: string): GitFileStatusCode {
  switch (letter) {
    case 'M': return 'modified';
    case 'A': return 'added';
    case 'D': return 'deleted';
    case 'R': return 'renamed';
    case 'C': return 'copied';
    case 'T': return 'typechange';
    case '?': return 'untracked';
    case 'U': return 'conflicted';
    default: return 'unchanged';
  }
}

export function collapseFileChange(index_status: GitFileStatusCode, worktree_status: GitFileStatusCode): FsGitStatus {
  if (index_status === 'conflicted' || worktree_status === 'conflicted') return 'conflicted';
  if (worktree_status === 'untracked') return 'untracked';
  const set = new Set([index_status, worktree_status]);
  if (set.has('deleted')) return 'deleted';
  if (set.has('modified') || set.has('typechange')) return 'modified';
  if (set.has('renamed') || set.has('copied')) return 'renamed';
  if (set.has('added')) return 'added';
  return 'clean';
}

export interface ParsedPorcelainV2 {
  branch: string;
  ahead: number;
  behind: number;
  upstream?: string;
  head?: string;
  detached: boolean;
  files: GitFileChange[];
  hasConflicts: boolean;
}

export function parsePorcelainV2(stdout: string, pathPrefix = ''): ParsedPorcelainV2 {
  const records = stdout.split('\0');
  let branch = '';
  let ahead = 0;
  let behind = 0;
  let upstream: string | undefined;
  let head: string | undefined;
  let detached = false;
  let hasConflicts = false;
  const files: GitFileChange[] = [];
  const stagedDeletions = new Map<string, GitFileChange>();

  for (let i = 0; i < records.length; i++) {
    const record = records[i]!;
    if (record.length === 0) continue;
    if (record.startsWith('# ')) {
      if (record.startsWith('# branch.oid ')) {
        const oid = record.slice('# branch.oid '.length);
        if (oid !== '(initial)' && /^[0-9a-f]{7,64}$/i.test(oid)) head = oid.slice(0, 7);
      } else if (record.startsWith('# branch.head ')) {
        const name = record.slice('# branch.head '.length);
        if (name === '(detached)') detached = true;
        else branch = name;
      } else if (record.startsWith('# branch.upstream ')) {
        upstream = record.slice('# branch.upstream '.length);
      } else if (record.startsWith('# branch.ab ')) {
        const match = /^# branch\.ab \+(\d+) -(\d+)$/.exec(record);
        if (match !== null) {
          ahead = Number.parseInt(match[1]!, 10) || 0;
          behind = Number.parseInt(match[2]!, 10) || 0;
        }
      }
      continue;
    }
    const tag = record.charAt(0);
    if (tag === '!') continue;
    if (tag === '?') {
      const path = stripPrefix(record.slice(2), pathPrefix);
      const removed = stagedDeletions.get(path);
      if (removed !== undefined) {
        removed.worktree_status = 'untracked';
        continue;
      }
      files.push({
        path,
        index_status: 'unchanged',
        worktree_status: 'untracked',
      });
      continue;
    }
    if (tag === '1' || tag === '2') {
      const sep = nthSpaceIndex(record, tag === '1' ? 8 : 9);
      if (sep < 0) continue;
      const xy = record.slice(2, 4);
      const path = stripPrefix(record.slice(sep + 1), pathPrefix);
      let renamed_from: string | undefined;
      if (tag === '2') {
        const orig = records[i + 1];
        if (orig !== undefined) {
          renamed_from = stripPrefix(orig, pathPrefix);
          i++;
        }
      }
      const file: GitFileChange = {
        path,
        index_status: statusCode(xy.charAt(0)),
        worktree_status: statusCode(xy.charAt(1)),
        ...(renamed_from !== undefined ? { renamed_from } : {}),
      };
      if (file.index_status === 'deleted') stagedDeletions.set(path, file);
      files.push(file);
      continue;
    }
    if (tag === 'u') {
      const sep = nthSpaceIndex(record, 10);
      if (sep < 0) continue;
      hasConflicts = true;
      files.push({
        path: stripPrefix(record.slice(sep + 1), pathPrefix),
        index_status: 'conflicted',
        worktree_status: 'conflicted',
      });
    }
  }

  return {
    branch,
    ahead,
    behind,
    upstream,
    head,
    detached,
    files,
    hasConflicts,
  };
}

export function parseNumstatZ(stdout: string, pathPrefix = ''): Map<string, GitLineStats> {
  const records = stdout.split('\0');
  const out = new Map<string, GitLineStats>();
  for (let i = 0; i < records.length; i++) {
    const record = records[i]!;
    if (record.length === 0) continue;
    const firstTab = record.indexOf('\t');
    const secondTab = record.indexOf('\t', firstTab + 1);
    if (firstTab < 0 || secondTab < 0) continue;
    const addedText = record.slice(0, firstTab);
    const deletedText = record.slice(firstTab + 1, secondTab);
    let path = record.slice(secondTab + 1);
    if (path === '') {
      const newPath = records[i + 2];
      if (newPath === undefined) break;
      path = newPath;
      i += 2;
    }
    const binary = addedText === '-' && deletedText === '-';
    out.set(stripPrefix(path, pathPrefix), {
      additions: parseNumstatCount(addedText),
      deletions: parseNumstatCount(deletedText),
      ...(binary ? { binary: true } : {}),
    });
  }
  return out;
}

export function parseDiffNameStatusZ(
  stdout: string,
  pathPrefix = '',
): Array<{ path: string; status: GitFileStatusCode; renamed_from?: string }> {
  const records = stdout.split('\0');
  const out: Array<{ path: string; status: GitFileStatusCode; renamed_from?: string }> = [];
  for (let i = 0; i < records.length; i++) {
    const code = records[i]!;
    if (code.length === 0) continue;
    const kind = code.charAt(0);
    if (kind === 'R' || kind === 'C') {
      const oldPath = records[i + 1];
      const newPath = records[i + 2];
      if (oldPath === undefined || newPath === undefined) break;
      out.push({
        path: stripPrefix(newPath, pathPrefix),
        status: statusCode(kind),
        renamed_from: stripPrefix(oldPath, pathPrefix),
      });
      i += 2;
      continue;
    }
    const path = records[i + 1];
    if (path === undefined) break;
    out.push({ path: stripPrefix(path, pathPrefix), status: kind === 'U' ? 'conflicted' : statusCode(kind) });
    i += 1;
  }
  return out;
}

export function parseGitLog(stdout: string, localShas: ReadonlySet<string>): GitCommitSummary[] {
  const commits: GitCommitSummary[] = [];
  for (const rawRecord of stdout.split('\x1e')) {
    const record = rawRecord.replace(/^\r?\n/, '');
    if (record.trim().length === 0) continue;
    const fields = record.split('\0');
    if (fields.length < 8) continue;
    const [sha = '', shortSha = '', parents = '', author = '', email = '', date = '', subject = ''] = fields;
    const body = fields.slice(7).join('\0').replace(/\r?\n$/, '');
    if (!/^[0-9a-f]{40,64}$/i.test(sha)) continue;
    commits.push({
      sha,
      short_sha: shortSha || sha.slice(0, 7),
      parents: parents.split(' ').filter((p) => p.length > 0),
      author,
      email,
      date,
      subject,
      body,
      local: localShas.has(sha),
    });
  }
  return commits;
}

export function parseGitRefs(stdout: string, headBranch: string): GitRefSummary[] {
  const refs: GitRefSummary[] = [];
  for (const line of stdout.split('\n')) {
    if (line.length === 0) continue;
    const [fullName = '', sha = '', upstream = '', symref = '', headMark = ''] = line.split('\0');
    if (symref !== '' || !/^[0-9a-f]{40,64}$/i.test(sha)) continue;
    let name: string;
    let kind: GitRefSummary['kind'];
    if (fullName.startsWith('refs/heads/')) {
      name = fullName.slice('refs/heads/'.length);
      kind = 'local';
    } else if (fullName.startsWith('refs/remotes/')) {
      name = fullName.slice('refs/remotes/'.length);
      kind = 'remote';
    } else {
      continue;
    }
    refs.push({
      name,
      full_name: fullName,
      kind,
      sha,
      ...(upstream !== '' ? { upstream } : {}),
      ...(kind === 'local' && (headMark === '*' || name === headBranch) ? { is_head: true } : {}),
    });
  }
  return refs;
}
