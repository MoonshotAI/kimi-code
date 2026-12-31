import { dirname, isAbsolute, join, normalize, relative, resolve } from 'pathe';

import type { ToolReturn } from '@moonshot-ai/core/tool/types';
import {
  acquireOrWhenReady,
  type IAgentEnvironmentService,
} from '#/agent/environmentBinding/agentEnvironment';
import { failedToolReturn } from '#/agent/toolExecutor/toolPrepared';
import { withToolWorkspace } from '#/features/files/tools/toolWorkspace';
import type { Environment } from '#/environment/environment';
import type { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import type { RgProbe } from '#/os/backends/node-local/tools/rgLocator';
import { MAX_OUTPUT_BYTES, runRgOnce, type RunRgOutcome } from '#/os/backends/node-local/tools/runRg';
import type { IHostEnvironment } from '#/os/interface/hostEnvironment';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import type { IHostProcessService } from '#/os/interface/hostProcess';
import type { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import {
  isWithinDirectory,
  normalizeUserPath,
  resolvePathAccessPath,
  SENSITIVE_DOT_VARIANT_SUFFIXES,
  type PathClass,
  type WorkspaceConfig,
} from '#/tool/path-access';

const VCS_DIRECTORIES_TO_EXCLUDE = ['.git', '.svn', '.hg', '.bzr', '.jj', '.sl'] as const;
const SENSITIVE_KEY_BASENAMES = ['id_rsa', 'id_ed25519', 'id_ecdsa'] as const;
const GLOBS_TO_EXCLUDE: readonly string[] = [
  ...VCS_DIRECTORIES_TO_EXCLUDE,
  '**/.env',
  ...SENSITIVE_KEY_BASENAMES.flatMap((name) => [
    `**/${name}`,
    `**/${name}[-_]*`,
    ...SENSITIVE_DOT_VARIANT_SUFFIXES.map((suffix) => `**/${name}${suffix}`),
  ]),
  '**/.aws/credentials',
  '**/.aws/credentials/**',
  '**/.gcp/credentials',
  '**/.gcp/credentials/**',
];
const MAX_REPORTED_SKIPS = 5;
const SKIPPED_PATH_RE = /\(os error \d+\)$/;
// Out of threads, memory or file descriptors: any part of the search may be missing.
const RESOURCE_EXHAUSTED_RE = /resource temporarily unavailable|too many open files|cannot allocate memory|\(os error (?:8|14|1450|1455)\)/i;

export interface SearchToolContext {
  readonly env: IHostEnvironment;
  readonly workspace: WorkspaceConfig;
  readonly expectedGeneration: string | undefined;
  readonly root: string;
}

export async function prepareSearchToolContext(
  environment: IAgentEnvironmentService,
  workspaceCtx: ISessionWorkspaceContext,
  skillCatalog: ISessionSkillCatalog | undefined,
  rawPath: string | undefined,
): Promise<SearchToolContext> {
  return withToolWorkspace(environment, workspaceCtx, skillCatalog, ({ expectedGeneration, view, env, workspace }) => {
    const path = rawPath === undefined
      ? undefined
      : resolvePathAccessPath(rawPath, {
          env,
          shellPathBridge: view.shellPathBridge,
          workspace,
          operation: 'search',
          policy: { guardMode: 'absolute-outside-allowed', checkSensitive: false },
        });
    return { env, workspace, expectedGeneration, root: path ?? workspace.workspaceDir };
  });
}

export async function withPinnedSearchEnvironment<T>(
  service: IAgentEnvironmentService,
  expectedGeneration: string | undefined,
  run: (environment: Environment, fs: IHostFileSystem, processService: IHostProcessService) => Promise<T>,
): Promise<T | ToolReturn> {
  const lease = await acquireOrWhenReady(service, ['fs', 'process']);
  try {
    if (
      expectedGeneration !== undefined &&
      lease.environment.identity.generation !== expectedGeneration
    ) {
      return failedToolReturn('Environment changed before execution. Retry the tool call.');
    }
    return await run(lease.environment, lease.environment.fs!, lease.environment.process!);
  } finally {
    lease.dispose();
  }
}

export function createRgProbe(processService: IHostProcessService, cwd: string): RgProbe {
  return {
    exec: async (args) => {
      const [command, ...rest] = args;
      if (command === undefined) return { exitCode: -1 };
      const proc = await processService.spawn(command, rest, { cwd });
      try {
        proc.stdin.end();
      } catch {
      }
      proc.stdout.resume();
      proc.stderr.resume();
      const exitCode = await proc.wait();
      try {
        void proc.dispose();
      } catch {
      }
      return { exitCode };
    },
  };
}

export function relativizeIfUnder(candidate: string, base: string, pathClass: PathClass): string {
  const normCandidate = normalize(candidate);
  const normBase = normalize(base);
  const comparableCandidate = pathClass === 'win32' ? normCandidate.toLowerCase() : normCandidate;
  const comparableBase = pathClass === 'win32' ? normBase.toLowerCase() : normBase;
  if (comparableCandidate === comparableBase) return '.';
  const prefix = comparableBase.endsWith('/') ? comparableBase : comparableBase + '/';
  if (comparableCandidate.startsWith(prefix)) {
    return normCandidate.slice(prefix.length);
  }
  return normCandidate;
}

// Windows cannot start a process in a directory whose path reaches MAX_PATH.
export function rgSearchCwd(searchRoot: string, pathClass: PathClass): string {
  let cwd = searchRoot;
  while (pathClass === 'win32' && cwd.length >= 260) {
    const parent = dirname(cwd);
    if (parent === cwd) break;
    cwd = parent;
  }
  return cwd;
}

export function rgOperand(searchRoot: string, cwd: string, pathClass: PathClass): string {
  if (cwd === searchRoot) return '.';
  // ripgrep strips the resolved working directory from absolute paths, so a link above the workspace
  // would leave them whole and no glob would match. Windows needs the absolute form for long paths.
  return pathClass === 'win32' && searchRoot.length >= 260 ? searchRoot : `./${relative(cwd, searchRoot)}`;
}

export function anchorPattern(pattern: string, searchRoot: string, pathClass: PathClass): string {
  if (pattern.startsWith('!')) return `!${anchorPattern(pattern.slice(1), searchRoot, pathClass)}`;
  const slashed = pathClass === 'win32' ? pattern.replaceAll('\\', '/') : pattern;
  const dotted = /^(?:\.\/+)+/.exec(slashed);
  if (dotted !== null) return `/${slashed.slice(dotted[0].length)}`;
  const absolute = normalizeUserPath(slashed, pathClass);
  // A backslash separates folders on Windows, except where it can only be meant to escape, as in `\[id\]`.
  if (!isAbsolute(absolute)) return pathClass === 'win32' ? pattern.replaceAll(/\\(?![[\]!])/g, '/') : pattern;
  const relativePattern = stripDirectoryPrefix(absolute, normalize(searchRoot), pathClass);
  return relativePattern === undefined ? pattern : `/${relativePattern}`;
}

export function stripDirectoryPrefix(path: string, directory: string, pathClass: PathClass): string | undefined {
  const prefix = directory.endsWith('/') ? directory : `${directory}/`;
  const head = path.slice(0, prefix.length);
  const matches = pathClass === 'win32' ? head.toLowerCase() === prefix.toLowerCase() : head === prefix;
  return matches ? path.slice(prefix.length) : undefined;
}

export interface RgFileFilter {
  readonly searchRoot: string;
  readonly cwd: string;
  /** Already anchored with `anchorPattern`. */
  readonly pattern: string | undefined;
  /** The same pattern read from `cwd`, for a caller who repeats the search path in it. */
  readonly patternFromCwd?: string;
  readonly includeIgnored: boolean;
  /** From `gitignoreAppliesWithoutRepository`. */
  readonly gitignoreWithoutRepository: boolean;
}

/**
 * ripgrep reads .gitignore files only inside a repository. Elsewhere it has to be told to, but then it
 * also obeys those in every parent directory, even above a repository: a home directory that keeps
 * dotfiles under version control often ignores `*`, which would hide every project below it.
 */
export async function gitignoreAppliesWithoutRepository(
  fs: IHostFileSystem,
  searchRoot: string,
  workspace: WorkspaceConfig,
  pathClass: PathClass,
): Promise<boolean> {
  const exists = async (path: string) => {
    try {
      await fs.stat(path);
      return true;
    } catch {
      return false;
    }
  };
  const resolveLinks = async (path: string) => {
    try {
      return await fs.realpath(path);
    } catch {
      return path;
    }
  };
  const [start, ...roots] = await Promise.all(
    [searchRoot, workspace.workspaceDir, ...workspace.additionalDirs].map(resolveLinks),
  );
  const owned = [start!, ...roots];
  for (let directory = start!; ; directory = dirname(directory)) {
    const [git, jj, gitignore] = await Promise.all(
      ['.git', '.jj', '.gitignore'].map((name) => exists(join(directory, name))),
    );
    if (git || jj) return false;
    if (gitignore && !owned.some((root) => isWithinDirectory(directory, root, pathClass))) return false;
    if (dirname(directory) === directory) return true;
  }
}

/**
 * The folder that a caller may have written the file pattern from instead of the search path: the
 * workspace folder around it, its repository, or else its parent.
 */
export async function patternBase(
  fs: IHostFileSystem,
  searchRoot: string,
  workspace: WorkspaceConfig,
  pathClass: PathClass,
): Promise<string> {
  const folder = [workspace.workspaceDir, ...workspace.additionalDirs].find((root) => isWithinDirectory(searchRoot, root, pathClass));
  return folder ?? (await findRulesRoot(fs, dirname(searchRoot), [], pathClass)) ?? dirname(searchRoot);
}

/**
 * Moves the plain folder names at the start of a pattern into the search root. `node_modules/react/**`
 * names its folder as clearly as a search path does, and ripgrep would not enter it from above when it
 * is ignored. A symbolic link stays in the pattern, because it can lead out of the folder that the
 * search was allowed to read.
 */
export async function enterNamedDirectories(
  fs: IHostFileSystem,
  directory: string,
  pattern: string | undefined,
): Promise<{ readonly directory: string; readonly pattern: string | undefined }> {
  const segments = pattern?.replace(/^\//, '').split('/') ?? [];
  let named = 0;
  while (named < segments.length - 1 && isPlainFolderName(segments[named]!)) named += 1;
  if (segments.at(-1) === '') return { directory, pattern };
  for (; named > 0; named -= 1) {
    const candidate = join(directory, ...segments.slice(0, named));
    try {
      const [root, target, { isDirectory }] = await Promise.all([fs.realpath(directory), fs.realpath(candidate), fs.stat(candidate)]);
      if (isDirectory && normalize(target) === join(root, ...segments.slice(0, named))) {
        return { directory: candidate, pattern: `/${segments.slice(named).join('/')}` };
      }
    } catch {
    }
  }
  return { directory, pattern };
}

export function isPlainFolderName(segment: string): boolean {
  return !/^\.{0,2}$|[*?[\]{}!\\]/.test(segment) && !VCS_DIRECTORIES_TO_EXCLUDE.some((name) => name === segment.toLowerCase());
}

/**
 * Whether the caller named a folder that the ignore rules exclude, such as `node_modules/react`, or one
 * where they leave nothing to see, such as `.venv` with its own `*`. Applying them there would only hide
 * what was asked for. Hidden files do not count: a folder with ignored contents often keeps a `.gitkeep`.
 */
export async function isIgnoredDirectory(
  fs: IHostFileSystem,
  processService: IHostProcessService,
  rgPath: string,
  filter: RgFileFilter,
  workspace: WorkspaceConfig,
  pathClass: PathClass,
  signal: AbortSignal,
): Promise<boolean> {
  const { searchRoot, cwd } = filter;
  if (filter.includeIgnored || isWithinDirectory(workspace.workspaceDir, searchRoot, pathClass)) return false;
  const listsNothing = async (directory: string, directoryCwd: string, args: readonly string[]) => {
    try {
      const run = await runRgOnce(
        processService,
        [rgPath, '--files', '--quiet', ...args, rgOperand(directory, directoryCwd, pathClass)],
        signal,
        { cwd: directoryCwd },
      );
      return run.kind === 'result' && run.exitCode === 1 && !run.timedOut;
    } catch {
      return false;
    }
  };
  const isExcluded = async () => {
    const top = await findRulesRoot(fs, searchRoot, [workspace.workspaceDir, ...workspace.additionalDirs], pathClass);
    if (top === undefined || top === searchRoot) return false;
    const topCwd = rgSearchCwd(top, pathClass);
    const [exclusions, only] = [rgFileFilterArgs({ ...filter, searchRoot: top, cwd: topCwd, pattern: undefined }), onlyDirectoryGlobs(relative(top, searchRoot))];
    return listsNothing(top, topCwd, [...only.flatMap((glob) => ['--glob', rebasePattern(glob, top, topCwd)]), ...exclusions]);
  };
  const visible = [...rgFileFilterArgs({ ...filter, pattern: undefined }), '--glob', rebasePattern('!.*', searchRoot, cwd)];
  return (await Promise.all([listsNothing(searchRoot, cwd, visible), isExcluded()])).includes(true);
}

// The closest folder above whose ignore rules decide about `directory`: its repository or one of `roots`.
async function findRulesRoot(
  fs: IHostFileSystem,
  directory: string,
  roots: readonly string[],
  pathClass: PathClass,
): Promise<string | undefined> {
  for (let current = directory; ; current = dirname(current)) {
    if (roots.some((root) => isWithinDirectory(root, current, pathClass))) return current;
    for (const name of ['.git', '.jj']) {
      try {
        await fs.stat(join(current, name));
        return current;
      } catch {
      }
    }
    if (dirname(current) === current) return undefined;
  }
}

/**
 * Globs that list the files of one folder and only if the ignore rules let ripgrep reach it: they match
 * the contents but not the folder itself. The negative ones keep ripgrep out of the folders beside the
 * path. Naming the path in a positive glob instead would override the ignore rules.
 */
function onlyDirectoryGlobs(path: string): string[] {
  const globs: string[] = [];
  let parent = '';
  for (const name of path.split('/')) {
    let start = `${parent}/`;
    for (const character of name) {
      if (!/[\\^\]!-]/.test(character)) globs.push(`!${start}[!${character}]*`);
      start += escapeGlob(character);
    }
    globs.push(`!${start}?*`);
    parent = start;
  }
  return [...globs, `${parent}/**`];
}

function escapeGlob(text: string): string {
  return text.replace(/[\\*?[\]{}!]/g, '\\$&');
}

// The last matching --glob wins, so the exclusions have to follow the caller's pattern.
export function rgFileFilterArgs(filter: RgFileFilter): string[] {
  const { searchRoot, cwd, pattern, patternFromCwd, includeIgnored, gitignoreWithoutRepository } = filter;
  const args = ['--no-config', '--hidden'];
  if (includeIgnored) args.push('--no-ignore');
  else if (gitignoreWithoutRepository) args.push('--no-require-git');
  if (pattern !== undefined && !matchesEveryFile(pattern)) {
    args.push('--glob', rebasePattern(pattern, searchRoot, cwd));
    if (patternFromCwd !== undefined) args.push('--glob', patternFromCwd);
  }
  for (const glob of GLOBS_TO_EXCLUDE) {
    args.push('--glob', rebasePattern(`!${glob}`, searchRoot, cwd));
  }
  return args;
}

function matchesEveryFile(pattern: string): boolean {
  return /^(?:\*|\/?\*\*(?:\/\*\*)*(?:\/\*)?)?$/.test(pattern);
}

function rebasePattern(pattern: string, searchRoot: string, cwd: string): string {
  if (cwd === searchRoot) return pattern;
  const negative = pattern.startsWith('!');
  const body = negative ? pattern.slice(1) : pattern;
  if (body.length === 0) return pattern;
  const prefix = escapeGlob(relative(cwd, searchRoot));
  const anchored = body.startsWith('/') || body.replace(/\/$/, '').includes('/');
  return `${negative ? '!' : ''}${prefix}/${anchored ? body.replace(/^\//, '') : `**/${body}`}`;
}

/**
 * ripgrep lets a positive --glob bring back files and whole directories that ignore files exclude.
 * Lists what the ignore rules allow and returns the `paths` they exclude, or undefined when that
 * could not be determined.
 */
export async function findIgnoredPaths(
  processService: IHostProcessService,
  rgPath: string,
  filter: RgFileFilter,
  paths: Iterable<string>,
  pathClass: PathClass,
  signal: AbortSignal,
): Promise<ReadonlySet<string> | undefined> {
  const { searchRoot, cwd, pattern, includeIgnored } = filter;
  const unseen = new Set(paths);
  if (
    unseen.size === 0 ||
    includeIgnored ||
    pattern === undefined ||
    pattern.startsWith('!') ||
    matchesEveryFile(pattern)
  ) {
    return new Set();
  }
  const decoder = new TextDecoder();
  let pending = '';
  let run: RunRgOutcome;
  try {
    run = await runRgOnce(
      processService,
      [
        rgPath,
        '--files',
        '--null',
        ...rgFileFilterArgs({ ...filter, pattern: undefined }),
        rgOperand(searchRoot, cwd, pathClass),
      ],
      signal,
      {
        cwd,
        onStdout: (chunk) => {
          const records = (pending + decoder.decode(chunk, { stream: true })).split('\0');
          pending = records.pop() ?? '';
          for (const path of records) unseen.delete(path);
          return unseen.size > 0;
        },
      },
    );
  } catch {
    return undefined;
  }
  if (run.kind === 'aborted') return undefined;
  if (unseen.size === 0) return unseen;
  // Every listed path ends with a NUL, so leftover text means that the list was cut short.
  const complete = pending === '' && !run.timedOut && (run.exitCode === 0 || run.exitCode === 1 || describeSkippedPaths(run.stderrText) !== undefined);
  return complete ? unseen : undefined;
}

/**
 * ripgrep exits with 2 both when it rejects the search and when it searched everything except a few
 * paths it could not read. Returns a bounded description of those paths, or undefined for a rejection.
 */
export function describeSkippedPaths(stderr: string): string | undefined {
  const lines = stderr.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '');
  const skipped = lines.filter((line) => SKIPPED_PATH_RE.test(line));
  if (skipped.length === 0 || RESOURCE_EXHAUSTED_RE.test(stderr)) return undefined;
  if (lines.some((line) => !SKIPPED_PATH_RE.test(line) && !/: line \d+: error parsing glob /.test(line))) return undefined;
  const more = skipped.length - MAX_REPORTED_SKIPS;
  return skipped.slice(0, MAX_REPORTED_SKIPS).join('\n') + (more > 0 ? `\n(+${String(more)} more)` : '');
}

export interface SearchOutputFilter {
  readonly separator: '\n' | '\0';
  readonly isDenied: (path: string) => boolean;
  readonly pathsOf: (record: string) => readonly string[];
  readonly isWhole?: (record: string) => boolean;
}

export async function runRgWithoutDenied(
  processService: IHostProcessService,
  args: readonly string[],
  signal: AbortSignal,
  cwd: string,
  filter: SearchOutputFilter | undefined,
): Promise<RunRgOutcome> {
  if (filter === undefined) return runRgOnce(processService, args, signal, { cwd });
  const { separator, isDenied, pathsOf, isWhole = () => true } = filter;
  const denies = (record: string) => pathsOf(record).some((path) => isDenied(resolve(cwd, path)));
  const decoder = new TextDecoder();
  const kept: string[] = [];
  let bytes = 0;
  let pending = '';
  let startOfName = '';
  let insideDenied = false;
  let truncated = false;
  const keep = (part: string, isLast = false) => {
    if (!isLast && !isWhole(part)) {
      startOfName += part;
      return;
    }
    const isSeparator = !isLast && /^--\r?\n$/.test(part);
    const start = isSeparator ? '' : startOfName;
    if (!isSeparator) startOfName = '';
    const record = start + part;
    if (denies(record) || pathsOf(part).some((path) => isDenied(resolve(cwd, start + path)))) return;
    bytes += Buffer.byteLength(record);
    if (bytes > MAX_OUTPUT_BYTES) truncated = true;
    else kept.push(record);
  };
  const onStdout = (chunk: Buffer): boolean => {
    const records = (pending + decoder.decode(chunk, { stream: true })).split(separator);
    pending = records.pop() ?? '';
    for (const record of records) {
      if (insideDenied) insideDenied = false;
      else keep(record + separator);
      if (truncated) return false;
    }
    if (insideDenied) pending = '';
    else if (pending.length > MAX_OUTPUT_BYTES) {
      truncated = !denies(startOfName + pending);
      insideDenied = !truncated;
      pending = '';
      startOfName = '';
    }
    return !truncated;
  };
  const run = await runRgOnce(processService, args, signal, { cwd, onStdout });
  if (run.kind === 'aborted') return run;
  if (startOfName + pending !== '' && !truncated && !run.timedOut) keep(pending, true);
  const errors = run.stderrText.split(/\n(?=rg: )/).filter((line) => line.trim() !== '');
  const shown = errors.filter((line) => !errorNamesDeniedPath(line, (path) => isDenied(resolve(cwd, path))));
  const stdoutText = kept.join('');
  return {
    ...run,
    stdoutText,
    bufferTruncated: truncated,
    ...(shown.length === errors.length ? {} : { stderrText: shown.join('\n') }),
    ...(errors.length > 0 && shown.length === 0 ? { exitCode: stdoutText === '' ? 1 : 0 } : {}),
  };
}

function errorNamesDeniedPath(line: string, isDenied: (path: string) => boolean): boolean {
  const text = line.trim();
  if (!SKIPPED_PATH_RE.test(text) && !/: line \d+: error parsing glob /.test(text)) return false;
  const named = text.replace(/^rg: /, '');
  return [...named.matchAll(/: /g)].some(({ index }) => isDenied(named.slice(0, index)));
}

export function deniedPathsNotice(tools: string): string {
  return `Files covered by a ${tools} deny rule are never included in the results.`;
}

export function ignoredPathsNotice(count: number): string {
  return `${String(count)} matching ${count === 1 ? 'file is' : 'files are'} excluded by ignore files such as .gitignore; set include_ignored to include ${count === 1 ? 'it' : 'them'}.`;
}
