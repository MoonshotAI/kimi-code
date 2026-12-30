/** Reading what people paste as a repository address, and what git says back. Pure: no files, no processes. */

export type RepoTransport = 'https' | 'http' | 'ssh' | 'git' | 'file';

export interface RepoAddress {
  /** What git is given. It may hold a user name or a password, so never log or show it. */
  readonly url: string;
  /** The address without a user name or password, for showing and logging. */
  readonly shown: string;
  readonly transport: RepoTransport;
  readonly host: string;
  /** The repository's path on the host without `.git`, such as `owner/name`. */
  readonly path: string;
  /** The folder name a clone gets. */
  readonly name: string;
  /** The branch named by a web page address such as `/tree/<branch>`. It may run into a folder path. */
  readonly branch?: string;
}

export interface ParseOptions {
  /** Accept `file://` addresses. Only tests set this. */
  readonly allowFile?: boolean;
}

const WEB_HOSTS_WITH_OWNER = new Set(['github.com', 'gitlab.com', 'bitbucket.org', 'codeberg.org']);
const HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/i;
const SAFE_PATH = /^[\w.~%+@/-]+$/;
const DOMAIN = /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i;

/** Reads an address: https, ssh, `git@host:owner/name`, `owner/name` (GitHub) or a pasted `git clone` command. */
export function parseRepoAddress(raw: string, options: ParseOptions = {}): RepoAddress | undefined {
  const words = raw.trim().replace(/^\$\s+/, '').split(/\s+/).filter((word) => word !== '').map(unquote);
  if (words.length === 0) return undefined;
  if (words[0] === 'git' && words[1] === 'clone') return fromCloneCommand(words.slice(2), options);
  if (words.length !== 1) return undefined;
  return parseOne(words[0]!, options);
}

function fromCloneCommand(words: readonly string[], options: ParseOptions): RepoAddress | undefined {
  let branch: string | undefined;
  for (let index = 0; index < words.length; index++) {
    const word = words[index]!;
    if (word === '-b' || word === '--branch') {
      branch = words[++index];
      continue;
    }
    if (word.startsWith('--branch=')) {
      branch = word.slice('--branch='.length);
      continue;
    }
    if (word === '--') continue;
    if (word.startsWith('-')) {
      if (/^--(?:depth|origin|reference|separate-git-dir|template|config|jobs|filter|upload-pack)$/.test(word)) index++;
      if (/^-[ocju]$/.test(word)) index++;
      continue;
    }
    const address = parseOne(word, options);
    if (address === undefined) return undefined;
    return branch !== undefined && isBranchName(branch) ? { ...address, branch } : address;
  }
  return undefined;
}

function parseOne(text: string, options: ParseOptions): RepoAddress | undefined {
  if (text.startsWith('-') || /[\s\u0000-\u001f\u007f]/.test(text)) return undefined;
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text)?.[1]?.toLowerCase();
  if (scheme !== undefined) return fromUrl(text, scheme, options);
  const scp = /^(?:([\w.-]+)@)?([^@/:]+):(?!\/\/)(.+)$/.exec(text);
  if (scp !== undefined && scp !== null && scp[2]!.length > 1) {
    const [, user, host, path] = scp;
    if (!HOST.test(host!)) return undefined;
    return build({
      transport: 'ssh',
      host: host!.toLowerCase(),
      rawPath: path!,
      url: text,
      shown: `${shownUser(user)}${host!.toLowerCase()}:${path!}`,
      web: false,
    });
  }
  const bare = /^([^/]+)\/(.+)$/.exec(text);
  if (bare === null) return undefined;
  if (DOMAIN.test(bare[1]!)) return fromUrl(`https://${text}`, 'https', options);
  if (!/^[\w][\w.-]*\/[\w.-]+$/.test(text)) return undefined;
  return fromUrl(`https://github.com/${text}`, 'https', options);
}

function fromUrl(text: string, scheme: string, options: ParseOptions): RepoAddress | undefined {
  if (scheme === 'file') {
    if (options.allowFile !== true) return undefined;
    let path: string;
    try {
      path = decodeURIComponent(new URL(text).pathname).replace(/\/+$/, '');
    } catch {
      return undefined;
    }
    const name = folderName(path.split('/').pop() ?? '');
    if (name === undefined || !path.startsWith('/')) return undefined;
    return { url: text, shown: text, transport: 'file', host: 'localhost', path, name };
  }
  if (scheme !== 'https' && scheme !== 'http' && scheme !== 'ssh' && scheme !== 'git') return undefined;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  const host = url.hostname.toLowerCase();
  if (host === '' || !HOST.test(host)) return undefined;
  const port = url.port === '' ? '' : `:${url.port}`;
  const rawPath = decodeURIComponentSafe(url.pathname.replace(/^\/+/, ''));
  if (rawPath === undefined) return undefined;
  const web = scheme === 'https' || scheme === 'http';
  const kept = scheme === 'ssh' ? shownUser(url.username === '' ? undefined : decodeURIComponentSafe(url.username)) : '';
  const parsed = build({
    transport: scheme,
    host,
    rawPath,
    url: '',
    shown: '',
    web,
  });
  if (parsed === undefined) return undefined;
  const repoPath = web ? webRepoPath(host, parsed.path, rawPath) : rawPath.replace(/\/+$/, '');
  const auth = url.username === '' ? '' : `${url.username}${url.password === '' ? '' : `:${url.password}`}@`;
  const gitPath = web && WEB_HOSTS_WITH_OWNER.has(host) ? `${parsed.path}.git` : repoPath;
  return {
    ...parsed,
    url: `${scheme}://${auth}${host}${port}/${gitPath}`,
    shown: `${scheme}://${kept}${host}${port}/${gitPath}`,
  };
}

interface BuildInput {
  readonly transport: RepoTransport;
  readonly host: string;
  readonly rawPath: string;
  readonly url: string;
  readonly shown: string;
  readonly web: boolean;
}

function build(input: BuildInput): RepoAddress | undefined {
  let path = input.rawPath.replace(/[?#].*$/, '').replace(/\/+$/, '');
  let branch: string | undefined;
  if (input.web) {
    const tree = /^(.+?)\/(?:-\/)?tree\/(.+)$/.exec(path);
    if (tree !== null) {
      path = tree[1]!;
      branch = tree[2]!.replace(/\/+$/, '');
    }
    path = path.replace(/\/-(?:\/.*)?$/, '');
    if (WEB_HOSTS_WITH_OWNER.has(input.host) && input.host !== 'gitlab.com') path = path.split('/').slice(0, 2).join('/');
  }
  path = path.replace(/^\/+/, '').replace(/\.git$/, '');
  if (path === '' || !SAFE_PATH.test(path) || path.split('/').some((part) => part === '..' || part === '')) return undefined;
  if (WEB_HOSTS_WITH_OWNER.has(input.host) && !path.includes('/')) return undefined;
  const name = folderName(path.split('/').pop() ?? '');
  if (name === undefined) return undefined;
  return {
    url: input.url,
    shown: input.shown,
    transport: input.transport,
    host: input.host,
    path,
    name,
    ...(branch !== undefined && isBranchName(branch) ? { branch } : {}),
  };
}

function webRepoPath(host: string, path: string, rawPath: string): string {
  if (WEB_HOSTS_WITH_OWNER.has(host)) return path;
  const clean = rawPath.replace(/[?#].*$/, '').replace(/\/+$/, '');
  const tree = /^(.+?)\/(?:-\/)?tree\/.+$/.exec(clean);
  return (tree?.[1] ?? clean).replace(/\/-(?:\/.*)?$/, '');
}

function shownUser(user: string | undefined): string {
  return user === 'git' ? 'git@' : '';
}

function folderName(segment: string): string | undefined {
  const name = segment.replace(/\.git$/, '').replace(/[^\w.-]+/g, '-');
  if (name === '' || name === '.' || name === '..' || name.startsWith('.') || name.startsWith('-')) return undefined;
  return name;
}

function unquote(word: string): string {
  return /^(['"]).*\1$/.test(word) && word.length >= 2 ? word.slice(1, -1) : word;
}

function decodeURIComponentSafe(text: string): string | undefined {
  try {
    return decodeURIComponent(text);
  } catch {
    return undefined;
  }
}

export function isBranchName(name: string): boolean {
  return (
    name !== '' &&
    !name.startsWith('-') &&
    !name.startsWith('/') &&
    !name.endsWith('/') &&
    !name.endsWith('.lock') &&
    !name.includes('..') &&
    !name.includes('@{') &&
    !/[\s\u0000-\u001f\u007f~^:?*[\\]/.test(name)
  );
}

/** One key for the same repository however it is written: host and path, lower case. */
export function repoKey(address: Pick<RepoAddress, 'host' | 'path'>): string {
  return `${address.host}/${address.path.replace(/^~\//, '')}`.toLowerCase();
}

/** Replaces a user name or password in any address inside `text`, for git messages that are logged. */
export function redactAddresses(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, '$1');
}

export interface RemoteRefs {
  readonly defaultBranch?: string;
  readonly branches: readonly string[];
}

/** Reads `git ls-remote --symref <address> HEAD refs/heads/*`. */
export function readRemoteRefs(output: string): RemoteRefs {
  let defaultBranch: string | undefined;
  const branches: string[] = [];
  for (const line of output.split('\n')) {
    const symref = /^ref: refs\/heads\/(\S+)\tHEAD$/.exec(line);
    if (symref !== null) {
      defaultBranch = symref[1];
      continue;
    }
    const branch = /^[0-9a-f]{40,64}\trefs\/heads\/(\S+)$/.exec(line);
    if (branch !== null) branches.push(branch[1]!);
  }
  branches.sort((a, b) => (a === defaultBranch ? -1 : b === defaultBranch ? 1 : a.localeCompare(b)));
  return { ...(defaultBranch === undefined ? {} : { defaultBranch }), branches };
}

/** The branch a web page address names: the longest start of `/tree/<rest>` that is a branch. */
export function branchFromTree(tree: string, branches: readonly string[]): string | undefined {
  const parts = tree.split('/');
  for (let length = parts.length; length > 0; length--) {
    const candidate = parts.slice(0, length).join('/');
    if (branches.includes(candidate)) return candidate;
  }
  return undefined;
}

export type CloneFailureReason =
  | 'access'
  | 'offline'
  | 'connection_lost'
  | 'disk_full'
  | 'branch_missing'
  | 'git_missing'
  | 'failed';

/** Sorts git's message (run with `LC_ALL=C`) into the few cases people can act on. */
export function classifyGitFailure(stderr: string): CloneFailureReason {
  const text = stderr.toLowerCase();
  if (/no space left on device|disk quota exceeded|enospc/.test(text)) return 'disk_full';
  if (/remote branch .* not found in upstream/.test(text)) return 'branch_missing';
  if (
    /could not resolve host|could not resolve hostname|network is unreachable|failed to connect|couldn't connect|connection refused|connection timed out|operation timed out|no route to host|tls connect error|ssl_connect|name or service not known|nodename nor servname|temporary failure in name resolution/.test(
      text,
    )
  ) {
    return 'offline';
  }
  if (
    /early eof|hung up unexpectedly|rpc failed|transfer closed|connection reset|unexpected disconnect|invalid index-pack output|broken pipe|curl \d+ .*(?:recv|send)/.test(
      text,
    )
  ) {
    return 'connection_lost';
  }
  if (
    /authentication failed|could not read (?:username|password)|terminal prompts disabled|permission denied|repository not found|not found|does not appear to be a git repository|host key verification failed|access denied|forbidden|returned error: 40[134]|invalid username or password|could not read from remote repository/.test(
      text,
    )
  ) {
    return 'access';
  }
  return 'failed';
}

/** The last line git wrote that says what went wrong, without addresses' user names or passwords. */
export function lastGitError(stderr: string): string {
  const lines = stderr
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !/^(?:cloning into|remote: (?:enumerating|counting|compressing|total))/i.test(line));
  const fatal = lines.findLast((line) => /^(?:fatal|error):/i.test(line));
  return redactAddresses((fatal ?? lines.at(-1) ?? '').replace(/^(?:fatal|error):\s*/i, '')).slice(0, 300);
}

/** What someone runs once in a terminal so git can sign in to the host. */
export function signInCommand(address: Pick<RepoAddress, 'transport' | 'host'>): string | undefined {
  if (address.transport === 'ssh') return `ssh -T git@${address.host}`;
  if (address.host === 'github.com') return 'gh auth login';
  return undefined;
}

export type ClonePhase = 'connecting' | 'downloading' | 'writing';

export interface CloneProgressState {
  readonly phase: ClonePhase;
  readonly percent: number;
  readonly receivedBytes?: number;
}

const UNIT_BYTES: Record<string, number> = { bytes: 1, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3 };

/** Follows `git clone --progress` output. Downloading fills the bar to 80 %, writing the files the rest. */
export class CloneProgress {
  private rest = '';
  private state: CloneProgressState = { phase: 'connecting', percent: 0 };

  get current(): CloneProgressState {
    return this.state;
  }

  push(text: string): void {
    const lines = (this.rest + text).split(/[\r\n]/);
    this.rest = lines.pop() ?? '';
    for (const line of lines) this.read(line);
    if (this.rest.length > 4096) this.rest = '';
  }

  private read(line: string): void {
    const step = /^(Receiving objects|Resolving deltas|Updating files|Checking out files):\s+(\d{1,3})%/.exec(line.trim());
    if (step === null) return;
    const share = Math.min(100, Number(step[2])) / 100;
    if (step[1] === 'Receiving objects') {
      const size = /(\d+(?:\.\d+)?) (bytes|KiB|MiB|GiB)/i.exec(line);
      const receivedBytes =
        size === null ? this.state.receivedBytes : Math.round(Number(size[1]) * (UNIT_BYTES[size[2]!.toLowerCase()] ?? 1));
      this.set('downloading', share * 80, receivedBytes);
      return;
    }
    if (step[1] === 'Resolving deltas') this.set('writing', 80 + share * 10, this.state.receivedBytes);
    else this.set('writing', 90 + share * 10, this.state.receivedBytes);
  }

  private set(phase: ClonePhase, percent: number, receivedBytes: number | undefined): void {
    this.state = {
      phase,
      percent: Math.max(this.state.percent, Math.round(percent * 10) / 10),
      ...(receivedBytes === undefined ? {} : { receivedBytes }),
    };
  }
}
