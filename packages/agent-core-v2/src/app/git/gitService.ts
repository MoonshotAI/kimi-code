import { join, normalize, resolve } from 'pathe';
import {
  type FsDiffResponse,
  type FsGitStatus,
  type FsGitStatusResponse,
  type FsPullRequest,
  type FsPullRequestLookup,
  type PullRequestLookupOptions,
  type GitCommitSummary,
  type GitFileChange,
  type GitLineStats,
  type GitRepoOperation,
  type GitRevisionChangesOptions,
  type FsGitRevisionResponse,
  type GitScopedDiffOptions,
  type GitStatusOptions,
  type GitUnavailableReason,
  type PullRequestDetailsLookup,
  IGitService,
  READ_ONLY_GIT_ENV,
} from './git';

import { IEnvironmentService, type EnvironmentResolver } from '#/app/environment/environment';
import { LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import { resolveProgramPath } from '#/environment/programPath';
import { Error2, ErrorCodes } from '#/errors';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import {
  collapseFileChange,
  countTextLines,
  parseDiffNameStatusZ,
  parseGitLog,
  parseGitRefs,
  parseHeadBranch,
  parseNumstat,
  parseNumstatZ,
  parsePorcelain,
  parsePorcelainV2,
  parseMergeRequestDetails,
  parseMergeRequestUrl,
  parsePullRequest,
  parsePullRequestDetails,
} from './gitParsers';
import { findGitWorkTree, type GitWorkTree } from './workTree';

const DIFF_MAX_BYTES = 1_048_576;
const SHA1_EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const LOG_FORMAT = '%H%x00%h%x00%P%x00%an%x00%ae%x00%aI%x00%s%x00%b%x1e';
const REF_FORMAT = '%(refname)%00%(objectname)%00%(upstream:short)%00%(symref)%00%(HEAD)';
const MAX_COMMIT_LIMIT = 200;
const MAX_CONTEXT_LINES = 2_000;

const GIT_SPAWN_TIMEOUT_MS = 30_000;
const PR_SPAWN_TIMEOUT_MS = 5_000;
const PULL_REQUEST_TTL_MS = 60_000;
const UNTRACKED_STATS_MAX_BYTES = 1_048_576;
const UNTRACKED_STATS_MAX_FILES = 2_000;
const RECREATED_STATS_MAX_FILES = 50;

export class GitService implements IGitService {
  declare readonly _serviceBrand: undefined;

  private readonly pullRequestCache = new Map<
    string,
    { branch: string; value: FsPullRequestLookup; fetchedAt: number }
  >();
  private readonly mergeBaseCache = new Map<string, string>();
  private readonly emptyTreeCache = new Map<string, string>();
  private readonly runningCommands = new Map<string, Promise<RunResult>>();

  constructor(
    @IEnvironmentService private readonly resolver: EnvironmentResolver,
    @IHostFileSystem private readonly fs: IHostFileSystem,
    private readonly environmentId: string = LOCAL_ENVIRONMENT_ID,
  ) {}

  async status(cwd: string, options: GitStatusOptions = {}): Promise<FsGitStatusResponse> {
    const detailed = options.includeFileDetails === true;
    const scopeToCwd = options.scopeToCwd === true && !(await this.isWorkTreeRoot(cwd));
    const pathPrefix = await this.readPathPrefix(cwd, scopeToCwd);
    const statusArgs = ['status', '--porcelain=v2', '--branch', '-z'];
    if (detailed) statusArgs.push('--untracked-files=all');
    if (scopeToCwd) statusArgs.push('--', '.');
    const porc = await this.runCommand('git', statusArgs, cwd);
    if (porc.exitCode !== 0) {
      throw await this.statusUnavailable(cwd, porc.stderr.trim() || `git status exit ${porc.exitCode}`);
    }

    let result: FsGitStatusResponse;
    let v2Files: GitFileChange[] | undefined;
    let hasConflicts = false;
    if (detailed) {
      const parsed = parsePorcelainV2(porc.stdout, pathPrefix);
      const entries = Object.create(null) as Record<string, FsGitStatus>;
      for (const file of parsed.files) {
        if (options.pathFilter !== undefined && !options.pathFilter.has(file.path)) continue;
        entries[file.path] = collapseFileChange(file.index_status, file.worktree_status);
      }
      result = {
        branch: parsed.branch,
        ahead: parsed.ahead,
        behind: parsed.behind,
        entries,
        additions: 0,
        deletions: 0,
        pullRequest: null,
        upstream: parsed.upstream,
        detached: parsed.detached,
      };
      if (parsed.head !== undefined) result.head = parsed.head;
      v2Files = options.pathFilter === undefined
        ? parsed.files
        : parsed.files.filter((file) => options.pathFilter!.has(file.path));
      hasConflicts = parsed.hasConflicts;
    } else {
      result = parsePorcelain(porc.stdout, options.pathFilter, pathPrefix);
    }
    const hasHead = result.head !== undefined;

    const records = porc.stdout.split('\0');
    const dirty = records.some((record) => record.length > 0 && !record.startsWith('# '));
    if (dirty && options.includeStats !== false) {
      const paths = options.pathFilter === undefined ? [] : [...options.pathFilter].toSorted();
      const scope = paths.length > 0 ? paths : scopeToCwd ? ['.'] : [];
      const failures: string[] = [];
      let uncommittedStats: ReadonlyMap<string, GitLineStats> | null = null;
      if (hasHead) {
        const numstat = await this.runCommand(
          'git',
          detailed
            ? ['diff-index', '-M', '--numstat', '-z', 'HEAD', '--', ...scope]
            : ['diff-index', '-M', '--numstat', 'HEAD', '--', ...scope],
          cwd,
        );
        if (numstat.exitCode === 0) {
          if (detailed) {
            uncommittedStats = parseNumstatZ(numstat.stdout, pathPrefix);
            for (const stat of uncommittedStats.values()) {
              result.additions += stat.additions;
              result.deletions += stat.deletions;
            }
          } else {
            const stats = parseNumstat(numstat.stdout);
            result.additions = stats.additions;
            result.deletions = stats.deletions;
          }
        } else {
          failures.push(commandFailure('git diff --numstat', numstat));
        }
      }
      if (v2Files !== undefined) {
        for (const file of v2Files) {
          const net = uncommittedStats?.get(file.path);
          if (net !== undefined) file.uncommitted_stats = net;
        }
        const baseTree = hasHead ? 'HEAD' : await this.resolveEmptyTree(cwd);
        const [staged, unstaged] = await Promise.all([
          this.runCommand(
            'git',
            ['diff-index', '--cached', '-M', '--numstat', '-z', baseTree, '--', ...scope],
            cwd,
          ),
          this.runCommand('git', ['diff-files', '-M', '--numstat', '-z', '--', ...scope], cwd),
        ]);
        const staged_stats = staged.exitCode === 0 ? parseNumstatZ(staged.stdout, pathPrefix) : null;
        const unstaged_stats = unstaged.exitCode === 0 ? parseNumstatZ(unstaged.stdout, pathPrefix) : null;
        if (staged_stats === null) failures.push(commandFailure('git diff-index --cached --numstat', staged));
        if (unstaged_stats === null) failures.push(commandFailure('git diff-files --numstat', unstaged));
        for (const file of v2Files) {
          const s = staged_stats?.get(file.path);
          const u = unstaged_stats?.get(file.path);
          if (s !== undefined) file.staged_stats = s;
          if (u !== undefined) file.unstaged_stats = u;
        }
      }
      if (options.includeUntracked === true && records.some((record) => record.startsWith('? '))) {
        const untracked = await this.untrackedAdditions(cwd, scope, pathPrefix);
        if (untracked.failure === undefined) {
          result.additions += untracked.additions;
          if (v2Files !== undefined) {
            for (const file of v2Files) {
              const lines = untracked.byFile.get(file.path);
              if (lines !== undefined) file.unstaged_stats = { additions: lines, deletions: 0 };
            }
          }
        } else {
          failures.push(untracked.failure);
        }
      }
      const recreated = (v2Files ?? []).filter((file) => file.index_status === 'deleted' && file.worktree_status === 'untracked');
      if (recreated.length > 0) {
        const toPath = await this.filePathResolver(cwd, options.scopeToCwd);
        const stats = await this.recreatedStats(cwd, 'HEAD', recreated.map((file) => file.path), toPath, options.scopeToCwd);
        for (const file of recreated) {
          const net = stats.get(file.path);
          if (net === undefined) delete file.uncommitted_stats;
          else file.uncommitted_stats = net;
        }
      }
      if (failures.length > 0) result.stats_error = failures.join('\n');
    }
    if (v2Files !== undefined) result.files = v2Files;

    const extras: Promise<void>[] = [];
    if (options.includeRepoOperation === true) {
      extras.push(
        this.readRepoOperation(cwd, hasConflicts).then((operation) => {
          result.operation = operation;
        }),
      );
    }
    const commitLimit = Math.min(MAX_COMMIT_LIMIT, Math.max(0, Math.floor(options.commitLimit ?? 0)));
    if (commitLimit > 0 && hasHead) {
      extras.push(
        this.readCommits(cwd, commitLimit, result.upstream).then((commits) => {
          result.commits = commits;
        }),
      );
    }
    if (options.includeRefs === true) {
      extras.push(
        this.readRefs(cwd, result.branch).then(({ refs, defaultBranch }) => {
          result.refs = refs;
          if (defaultBranch !== undefined) result.default_branch = defaultBranch;
        }),
      );
    }
    if (extras.length > 0) await Promise.all(extras);

    if (options.includePullRequest === false) {
      result.pullRequest = null;
    } else {
      const lookup = await this.readPullRequest(cwd, result.branch);
      result.pullRequest = lookup.pullRequest;
      result.pull_request_status = lookup.status;
      result.pull_request_error = lookup.error;
    }
    return result;
  }

  private async filePathResolver(cwd: string, scopeToCwd: boolean | undefined): Promise<(path: string) => string> {
    if (scopeToCwd === true) return (path) => join(cwd, path);
    const up = await this.runCommand('git', ['rev-parse', '--show-cdup'], cwd);
    const top = up.exitCode === 0 ? join(cwd, up.stdout.replace(/\r?\n$/, '')) : cwd;
    return (path) => join(top, path);
  }

  private async recreatedStats(
    cwd: string,
    treeish: string,
    paths: readonly string[],
    toPath: (path: string) => string,
    scopeToCwd: boolean | undefined,
  ): Promise<Map<string, GitLineStats>> {
    const stats = new Map<string, GitLineStats>();
    const queue = paths.slice(0, RECREATED_STATS_MAX_FILES);
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < queue.length) {
        const path = queue[cursor++]!;
        const blob = await this.runCommand('git', ['show', `${treeish}:${scopeToCwd === true ? './' : ''}${path}`], cwd);
        if (blob.exitCode !== 0) continue;
        const res = await this.runCommand(
          'git',
          ['diff', '--no-color', '--no-index', '--numstat', '--', '-', toPath(path)],
          cwd,
          { stdin: blob.stdout },
        );
        if (res.exitCode !== 0 && res.exitCode !== 1) continue;
        const counted = /^(\d+|-)\t(\d+|-)\t/.exec(res.stdout);
        if (counted === null) {
          if (res.exitCode === 0) stats.set(path, { additions: 0, deletions: 0 });
        } else if (counted[1] === '-') {
          stats.set(path, { additions: 0, deletions: 0, binary: true });
        } else {
          stats.set(path, { additions: Number(counted[1]), deletions: Number(counted[2]) });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(8, queue.length) }, () => worker()));
    return stats;
  }

  private async recreatedDiffArgs(
    cwd: string,
    treeish: string,
    relPath: string,
    contextFlag: string,
  ): Promise<{ args: string[]; stdin?: string }> {
    const spec = `${treeish}:./${relPath}`;
    const probe = await this.runCommand('git', ['cat-file', '-e', spec], cwd);
    if (probe.exitCode !== 0) {
      return { args: ['diff', '--no-color', '--no-index', contextFlag, '--', '/dev/null', relPath] };
    }
    const blob = await this.runCommand('git', ['show', spec], cwd);
    if (blob.exitCode !== 0) {
      throw this.gitUnavailable(cwd, blob.stderr.trim() || `git show exit ${blob.exitCode}`);
    }
    return { args: ['diff', '--no-color', '--no-index', contextFlag, '--', '-', relPath], stdin: blob.stdout };
  }

  private async untrackedAdditions(
    cwd: string,
    scope: readonly string[],
    pathPrefix = '',
  ): Promise<{ additions: number; byFile: Map<string, number>; failure?: string }> {
    const listed = await this.runCommand(
      'git',
      ['ls-files', '--others', '--exclude-standard', '-z', '--', ...(scope.length > 0 ? scope : [':/'])],
      cwd,
    );
    if (listed.exitCode !== 0) {
      return { additions: 0, byFile: new Map(), failure: commandFailure('git ls-files --others', listed) };
    }
    const counted = await this.countLines(listed.stdout.split('\0').filter((file) => file.length > 0), (rel) => join(cwd, rel));
    const byFile = new Map<string, number>();
    let additions = 0;
    for (const [rel, lines] of counted) {
      additions += lines;
      byFile.set(pathPrefix !== '' && rel.startsWith(pathPrefix) ? rel.slice(pathPrefix.length) : rel, lines);
    }
    return { additions, byFile };
  }

  private async countLines(paths: readonly string[], toPath: (path: string) => string): Promise<Map<string, number>> {
    const queue = paths.slice(0, UNTRACKED_STATS_MAX_FILES);
    const counted = new Map<string, number>();
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < queue.length) {
        const path = queue[cursor++]!;
        const file = toPath(path);
        try {
          const stat = await this.fs.stat(file);
          if (!stat.isFile || stat.size > UNTRACKED_STATS_MAX_BYTES) continue;
          counted.set(path, countTextLines(await this.fs.readBytes(file)));
        } catch {
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(8, queue.length) }, () => worker()));
    return counted;
  }

  async currentBranch(cwd: string): Promise<string | null> {
    const directory = await this.fs.stat(cwd).catch(() => undefined);
    if (directory?.isDirectory !== true) return null;
    const resolved = await this.fs.realpath(cwd).catch(() => undefined);
    if (resolved === undefined) return null;
    const workTree = await findGitWorkTree(this.fs, resolved);
    if (workTree === null) return null;
    const head = await this.fs.readText(join(workTree.controlDirPath, 'HEAD')).catch(() => undefined);
    return head === undefined ? null : parseHeadBranch(head);
  }

  async pullRequest(cwd: string): Promise<FsPullRequest | null> {
    return (await this.pullRequestLookup(cwd)).pullRequest;
  }

  async pullRequestLookup(cwd: string, options: PullRequestLookupOptions = {}): Promise<FsPullRequestLookup> {
    if (options.branch !== undefined) return this.readPullRequest(cwd, options.branch, { ...options, named: true });
    const branch = await this.currentBranch(cwd);
    if (branch === null) throw this.gitUnavailable(cwd, 'not a git work tree');
    return this.readPullRequest(cwd, branch, options);
  }

  async pullRequestDetails(cwd: string, selector?: string): Promise<PullRequestDetailsLookup> {
    const res = await this.runCommand(
      'gh',
      ['pr', 'view', ...(selector !== undefined ? [selector] : []), '--json', 'number,url,title,state,isDraft'],
      cwd,
      {
        env: { GH_NO_UPDATE_NOTIFIER: '1', GH_PROMPT_DISABLED: '1' },
        timeoutMs: PR_SPAWN_TIMEOUT_MS,
        shareKey: selector ?? '',
      },
    );
    return classifyPullRequestDetails(res);
  }

  async mergeRequestDetails(cwd: string, url: string): Promise<PullRequestDetailsLookup> {
    const parsed = parseMergeRequestUrl(url);
    if (parsed === null) return { pullRequest: null, status: 'failed', error: `Invalid merge request URL: ${url}` };
    const res = await this.runCommand(
      'glab',
      ['mr', 'view', String(parsed.iid), '-R', parsed.repoUrl, '--output', 'json'],
      cwd,
      { timeoutMs: PR_SPAWN_TIMEOUT_MS, shareKey: parsed.url },
    );
    return classifyMergeRequestDetails(res, parsed.url);
  }

  async diff(cwd: string, relPath: string, absPath: string): Promise<FsDiffResponse> {
    await this.ensureInsideWorkTree(cwd);

    const statusRes = await this.runCommand('git', ['status', '--porcelain=v1', '--', relPath], cwd);
    if (statusRes.exitCode !== 0) {
      throw this.gitUnavailable(cwd, statusRes.stderr.trim() || `git status exit ${statusRes.exitCode}`);
    }
    const untracked = statusRes.stdout.startsWith('??');

    const headRes = await this.runCommand('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], cwd);
    const hasHead = headRes.exitCode === 0;

    let diffStdout: string;
    if (untracked || !hasHead) {
      const res = await this.runCommand(
        'git',
        ['diff', '--no-color', '--no-index', '--', '/dev/null', relPath],
        cwd,
      );
      if (res.exitCode !== 0 && res.exitCode !== 1) {
        throw this.gitUnavailable(cwd, res.stderr.trim() || `git diff exit ${res.exitCode}`);
      }
      diffStdout = res.stdout;
    } else {
      const res = await this.runCommand('git', ['diff-index', '-M', '-p', '--no-color', 'HEAD', '--', relPath], cwd);
      if (res.exitCode !== 0) {
        throw this.gitUnavailable(cwd, res.stderr.trim() || `git diff exit ${res.exitCode}`);
      }
      if (res.stdout.length === 0 && statusRes.stdout.length === 0) {
        const exists = await this.fs.lstat(absPath).then(
          () => true,
          () => false,
        );
        if (!exists) {
          throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `path not found: ${relPath}`, {
            details: { path: relPath },
          });
        }
      }
      diffStdout = res.stdout;
    }

    const truncated = diffStdout.length > DIFF_MAX_BYTES;
    return {
      path: relPath,
      diff: truncated ? diffStdout.slice(0, DIFF_MAX_BYTES) : diffStdout,
      truncated,
    };
  }

  async revisionChanges(cwd: string, req: GitRevisionChangesOptions): Promise<FsGitRevisionResponse> {
    await this.ensureInsideWorkTree(cwd);
    const pathPrefix = await this.readPathPrefix(cwd, req.scopeToCwd);
    const paths = req.pathFilter === undefined ? [] : [...req.pathFilter].toSorted();
    const scope = paths.length > 0 ? paths : req.scopeToCwd === true ? ['.'] : [];

    if (req.scope === 'commit') {
      if (req.ref === undefined || req.ref.trim() === '') {
        throw new Error2(ErrorCodes.VALIDATION_FAILED, 'commit ref is required');
      }
      const sha = await this.resolveCommit(cwd, req.ref);
      const [commit] = await this.readCommits(cwd, 1, undefined, sha);
      const parent = commit?.parents[0];
      const [names, stats] = await Promise.all([
        this.runCommand('git', commitRangeArgs(parent, sha, '--name-status', '-z', scope), cwd),
        this.runCommand('git', commitRangeArgs(parent, sha, '--numstat', '-z', scope), cwd),
      ]);
      if (names.exitCode !== 0) {
        throw this.gitUnavailable(cwd, names.stderr.trim() || `git diff-tree exit ${names.exitCode}`);
      }
      return { ...collectRevisionFiles(names.stdout, stats, pathPrefix, req.pathFilter), commit };
    }

    if (req.base === undefined || req.base.trim() === '') {
      throw new Error2(ErrorCodes.VALIDATION_FAILED, 'base ref is required');
    }
    const mergeBase = await this.resolveMergeBase(cwd, req.base);
    const [names, stats, untracked] = await Promise.all([
      this.runCommand('git', ['diff-index', '--no-color', '-M', '--name-status', '-z', mergeBase, '--', ...scope], cwd),
      this.runCommand('git', ['diff-index', '--no-color', '-M', '--numstat', '-z', mergeBase, '--', ...scope], cwd),
      this.runCommand('git', ['ls-files', '--others', '--exclude-standard', '--full-name', '-z', '--', ...(scope.length > 0 ? scope : [':/'])], cwd),
    ]);
    if (names.exitCode !== 0) {
      throw this.gitUnavailable(cwd, names.stderr.trim() || `git diff-index exit ${names.exitCode}`);
    }
    const collected = collectRevisionFiles(names.stdout, stats, pathPrefix, req.pathFilter);
    const byPath = new Map(collected.files.map((file) => [file.path, file]));
    const fresh: GitFileChange[] = [];
    const recreated: GitFileChange[] = [];
    if (untracked.exitCode === 0) {
      for (const raw of untracked.stdout.split('\0')) {
        if (raw.length === 0) continue;
        const path = pathPrefix !== '' && raw.startsWith(pathPrefix) ? raw.slice(pathPrefix.length) : raw;
        if (req.pathFilter !== undefined && !req.pathFilter.has(path)) continue;
        const existing = byPath.get(path);
        if (existing !== undefined) {
          if (existing.index_status === 'deleted') {
            existing.index_status = 'modified';
            collected.additions -= existing.staged_stats?.additions ?? 0;
            collected.deletions -= existing.staged_stats?.deletions ?? 0;
            delete existing.staged_stats;
            recreated.push(existing);
          }
          continue;
        }
        const created: GitFileChange = { path, index_status: 'unchanged', worktree_status: 'untracked' };
        collected.files.push(created);
        fresh.push(created);
        byPath.set(path, created);
      }
    }
    if (fresh.length > 0 || recreated.length > 0) {
      const toPath = await this.filePathResolver(cwd, req.scopeToCwd);
      const [lines, rewritten] = await Promise.all([
        this.countLines(fresh.map((file) => file.path), toPath),
        this.recreatedStats(cwd, mergeBase, recreated.map((file) => file.path), toPath, req.scopeToCwd),
      ]);
      for (const file of fresh) {
        const additions = lines.get(file.path);
        if (additions === undefined) continue;
        file.unstaged_stats = { additions, deletions: 0 };
        collected.additions += additions;
      }
      for (const file of recreated) {
        const stats = rewritten.get(file.path);
        if (stats === undefined) continue;
        file.staged_stats = stats;
        collected.additions += stats.additions;
        collected.deletions += stats.deletions;
      }
    }
    return { ...collected, merge_base: mergeBase, base: req.base };
  }

  async scopedDiff(cwd: string, options: GitScopedDiffOptions): Promise<FsDiffResponse> {
    await this.ensureInsideWorkTree(cwd);
    const ctx = Math.min(
      MAX_CONTEXT_LINES,
      Math.max(0, Number.isFinite(options.contextLines) ? Math.floor(options.contextLines!) : 3),
    );
    const contextFlag = `-U${ctx}`;
    const worktreeScope = options.scope === 'uncommitted' || options.scope === 'unstaged' || options.scope === 'branch';

    let untracked = false;
    let recreated = false;
    let statusEmpty = true;
    let originalPath = options.originalPath;
    if (worktreeScope) {
      const statusRes = await this.runCommand(
        'git',
        ['status', '--porcelain=v2', '--untracked-files=all', '-z', '--', options.relPath],
        cwd,
      );
      if (statusRes.exitCode !== 0) {
        throw this.gitUnavailable(cwd, statusRes.stderr.trim() || `git status exit ${statusRes.exitCode}`);
      }
      const parsed = parsePorcelainV2(statusRes.stdout);
      const file = parsed.files.find((entry) => entry.path === options.relPath) ?? parsed.files[0];
      untracked = file?.worktree_status === 'untracked';
      recreated = untracked && file?.index_status === 'deleted';
      statusEmpty = parsed.files.length === 0;
      originalPath ??= file?.renamed_from;
      if (originalPath === undefined && file?.index_status === 'added') {
        originalPath = await this.resolveIndexRenameSource(cwd, options.relPath);
      }
    }
    if (originalPath === undefined && options.scope === 'staged') {
      originalPath = await this.resolveIndexRenameSource(cwd, options.relPath);
    }
    const diffPaths = originalPath !== undefined && originalPath !== options.relPath
      ? [options.relPath, originalPath]
      : [options.relPath];

    let args: string[];
    let allowExitOne = false;
    let stdin: string | undefined;
    let stdinHeader = false;
    if (options.scope === 'branch') {
      if (options.base === undefined || options.base.trim() === '') {
        throw new Error2(ErrorCodes.VALIDATION_FAILED, 'base ref is required');
      }
      const mergeBase = await this.resolveMergeBase(cwd, options.base);
      if (untracked) {
        ({ args, stdin } = await this.recreatedDiffArgs(cwd, mergeBase, options.relPath, contextFlag));
        stdinHeader = stdin !== undefined;
        allowExitOne = true;
      } else {
        args = ['diff-index', '--no-color', '-M', '-p', contextFlag, mergeBase, '--', ...diffPaths];
      }
    } else if (recreated && options.scope === 'uncommitted') {
      ({ args, stdin } = await this.recreatedDiffArgs(cwd, 'HEAD', options.relPath, contextFlag));
      stdinHeader = stdin !== undefined;
      allowExitOne = true;
    } else if (untracked) {
      args = ['diff', '--no-color', '--no-index', contextFlag, '--', '/dev/null', options.relPath];
      allowExitOne = true;
    } else if (options.scope === 'commit') {
      if (options.ref === undefined || options.ref.trim() === '') {
        throw new Error2(ErrorCodes.VALIDATION_FAILED, 'commit ref is required');
      }
      const sha = await this.resolveCommit(cwd, options.ref);
      const [commit] = await this.readCommits(cwd, 1, undefined, sha);
      args = commitRangeArgs(commit?.parents[0], sha, '-p', contextFlag, diffPaths);
    } else if (options.scope === 'staged') {
      const head = await this.runCommand('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], cwd);
      const baseTree = head.exitCode === 0 ? 'HEAD' : await this.resolveEmptyTree(cwd);
      args = ['diff-index', '--cached', '--no-color', '-M', '-p', contextFlag, baseTree, '--', ...diffPaths];
    } else if (options.scope === 'unstaged') {
      args = ['diff-files', '--no-color', '-M', '-p', contextFlag, '--', ...diffPaths];
    } else {
      const head = await this.runCommand('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], cwd);
      if (head.exitCode !== 0) {
        args = ['diff', '--no-color', '--no-index', contextFlag, '--', '/dev/null', options.relPath];
        allowExitOne = true;
      } else {
        args = ['diff-index', '--no-color', '-M', '-p', contextFlag, 'HEAD', '--', ...diffPaths];
      }
    }

    const res = await this.runCommand('git', args, cwd, stdin === undefined ? {} : { stdin });
    if (res.exitCode !== 0 && !(allowExitOne && res.exitCode === 1)) {
      throw this.gitUnavailable(cwd, res.stderr.trim() || `git diff exit ${res.exitCode}`);
    }
    if (worktreeScope && !untracked && res.stdout.length === 0 && statusEmpty && originalPath === undefined) {
      const exists = await this.fs.lstat(options.absPath).then(
        () => true,
        () => false,
      );
      if (!exists) {
        throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `path not found: ${options.relPath}`, {
          details: { path: options.relPath },
        });
      }
    }
    const output = stdinHeader
      ? res.stdout
          .replace(`diff --git a/- b/${options.relPath}`, `diff --git a/${options.relPath} b/${options.relPath}`)
          .replace(/^--- a\/-$/m, `--- a/${options.relPath}`)
      : res.stdout;
    const truncated = output.length > DIFF_MAX_BYTES;
    const diff = truncated ? output.slice(0, DIFF_MAX_BYTES) : output;
    const binary = diff.includes('\nBinary files ') || diff.includes('\nGIT binary patch\n');
    return {
      path: options.relPath,
      diff,
      truncated,
      ...(binary ? { binary: true } : {}),
    };
  }

  private async resolveIndexRenameSource(cwd: string, relPath: string): Promise<string | undefined> {
    const renames = await this.runCommand(
      'git',
      ['diff-index', '--cached', '-M', '--diff-filter=R', '--name-status', '-z', 'HEAD'],
      cwd,
    );
    if (renames.exitCode !== 0) return undefined;
    return parseDiffNameStatusZ(renames.stdout).find((entry) => entry.path === relPath)?.renamed_from;
  }

  private async resolveEmptyTree(cwd: string): Promise<string> {
    const cached = this.emptyTreeCache.get(cwd);
    if (cached !== undefined) return cached;
    const res = await this.runCommand('git', ['hash-object', '-t', 'tree', '--stdin'], cwd, { stdin: '' });
    const oid = res.stdout.trim();
    const tree = res.exitCode === 0 && /^[0-9a-f]{40,64}$/i.test(oid) ? oid : SHA1_EMPTY_TREE;
    if (this.emptyTreeCache.size >= 64) this.emptyTreeCache.clear();
    this.emptyTreeCache.set(cwd, tree);
    return tree;
  }

  private async ensureInsideWorkTree(cwd: string): Promise<void> {
    const inside = await this.runCommand('git', ['rev-parse', '--is-inside-work-tree'], cwd);
    if (inside.exitCode !== 0 || inside.stdout.trim() !== 'true') {
      throw this.gitUnavailable(cwd, inside.stderr.trim() || `git rev-parse exit ${inside.exitCode}`);
    }
  }

  private async readPathPrefix(cwd: string, scopeToCwd: boolean | undefined): Promise<string> {
    if (scopeToCwd !== true) return '';
    const prefix = await this.runCommand('git', ['rev-parse', '--show-prefix'], cwd);
    if (prefix.exitCode !== 0) {
      throw await this.statusUnavailable(cwd, prefix.stderr.trim() || `git rev-parse exit ${prefix.exitCode}`);
    }
    return prefix.stdout.replace(/\r?\n$/, '');
  }

  private async resolveCommit(cwd: string, ref: string): Promise<string> {
    const res = await this.runCommand(
      'git',
      ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`],
      cwd,
    );
    const sha = res.stdout.trim();
    if (res.exitCode !== 0 || !/^[0-9a-f]{40,64}$/i.test(sha)) {
      throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `unknown commit: ${ref}`, { details: { ref } });
    }
    return sha;
  }

  private async resolveMergeBase(cwd: string, base: string): Promise<string> {
    const head = await this.runCommand('git', ['rev-parse', '--verify', 'HEAD'], cwd);
    if (head.exitCode !== 0) {
      throw this.gitUnavailable(cwd, 'cannot compare a branch before the first commit');
    }
    const headSha = head.stdout.trim();
    const baseSha = await this.resolveCommit(cwd, base);
    const key = `${headSha}:${baseSha}`;
    const cached = this.mergeBaseCache.get(key);
    if (cached !== undefined) return cached;
    const res = await this.runCommand('git', ['merge-base', headSha, baseSha], cwd);
    const mb = res.exitCode === 0 ? res.stdout.trim() : baseSha;
    const resolved = /^[0-9a-f]{40,64}$/i.test(mb) ? mb : baseSha;
    if (this.mergeBaseCache.size >= 256) this.mergeBaseCache.clear();
    this.mergeBaseCache.set(key, resolved);
    return resolved;
  }

  private async readCommits(cwd: string, limit: number, upstream: string | undefined, sha?: string): Promise<GitCommitSummary[]> {
    const logArgs = sha !== undefined
      ? ['log', '-1', `--format=${LOG_FORMAT}`, sha]
      : ['log', '-n', String(limit), `--format=${LOG_FORMAT}`, 'HEAD'];
    const localArgs = upstream !== undefined && upstream !== ''
      ? ['rev-list', `${upstream}..HEAD`]
      : undefined;
    const [logRes, localRes] = await Promise.all([
      this.runCommand('git', logArgs, cwd),
      localArgs !== undefined ? this.runCommand('git', localArgs, cwd) : Promise.resolve(undefined),
    ]);
    if (logRes.exitCode !== 0) return [];
    const localShas = new Set(
      localRes !== undefined && localRes.exitCode === 0
        ? localRes.stdout.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
        : [],
    );
    return parseGitLog(logRes.stdout, localShas);
  }

  private async readRefs(cwd: string, branch: string): Promise<{ refs: ReturnType<typeof parseGitRefs>; defaultBranch?: string }> {
    const [listed, originHead] = await Promise.all([
      this.runCommand('git', ['for-each-ref', `--format=${REF_FORMAT}`, 'refs/heads', 'refs/remotes'], cwd),
      this.runCommand('git', ['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD'], cwd),
    ]);
    if (listed.exitCode !== 0) return { refs: [] };
    let defaultBranch = originHead.exitCode === 0 ? originHead.stdout.trim() : undefined;
    if (defaultBranch === '') defaultBranch = undefined;
    if (defaultBranch === undefined) {
      const refs = parseGitRefs(listed.stdout, branch);
      for (const candidate of ['origin/main', 'origin/master', 'main', 'master']) {
        if (refs.some((ref) => ref.name === candidate)) {
          defaultBranch = candidate;
          break;
        }
      }
      return { refs, defaultBranch };
    }
    return { refs: parseGitRefs(listed.stdout, branch), defaultBranch };
  }

  private async readRepoOperation(cwd: string, hasConflicts: boolean): Promise<GitRepoOperation | null> {
    const gitDirRes = await this.runCommand('git', ['rev-parse', '--git-dir'], cwd);
    if (gitDirRes.exitCode !== 0) return null;
    const gitDir = resolve(cwd, gitDirRes.stdout.trim());
    const statDir = async (name: string): Promise<boolean> =>
      this.fs.stat(join(gitDir, name)).then((s) => s.isDirectory, () => false);
    const statFile = async (name: string): Promise<boolean> =>
      this.fs.stat(join(gitDir, name)).then((s) => s.isFile, () => false);
    const readInt = async (name: string): Promise<number | undefined> => {
      try {
        const n = Number.parseInt((await this.fs.readText(join(gitDir, name))).trim(), 10);
        return Number.isFinite(n) && n > 0 ? n : undefined;
      } catch {
        return undefined;
      }
    };
    const readFirstLine = async (name: string): Promise<string | undefined> => {
      try {
        const text = (await this.fs.readText(join(gitDir, name))).split('\n', 1)[0]?.trim() ?? '';
        return text === '' ? undefined : text;
      } catch {
        return undefined;
      }
    };

    const [rebaseMerge, rebaseApply, mergeHead, cherryPick, revert, bisect] = await Promise.all([
      statDir('rebase-merge'),
      statDir('rebase-apply'),
      statFile('MERGE_HEAD'),
      statFile('CHERRY_PICK_HEAD'),
      statFile('REVERT_HEAD'),
      statFile('BISECT_LOG'),
    ]);
    if (rebaseMerge) {
      const [step, total, onto] = await Promise.all([
        readInt('rebase-merge/msgnum'),
        readInt('rebase-merge/end'),
        readFirstLine('rebase-merge/onto-name'),
      ]);
      return {
        kind: 'rebase',
        ...(step !== undefined ? { step } : {}),
        ...(total !== undefined ? { total } : {}),
        ...(onto !== undefined ? { onto } : {}),
      };
    }
    if (rebaseApply) {
      const [step, total] = await Promise.all([readInt('rebase-apply/next'), readInt('rebase-apply/last')]);
      return {
        kind: 'rebase',
        ...(step !== undefined ? { step } : {}),
        ...(total !== undefined ? { total } : {}),
      };
    }
    if (mergeHead) return { kind: 'merge' };
    if (cherryPick) return { kind: 'cherry-pick' };
    if (revert) return { kind: 'revert' };
    if (bisect) return { kind: 'bisect' };
    if (hasConflicts) return { kind: 'merge' };
    return null;
  }

  findWorkTree(cwd: string): Promise<GitWorkTree | null> {
    return findGitWorkTree(this.fs, cwd);
  }

  private async isWorkTreeRoot(cwd: string): Promise<boolean> {
    return (await findGitWorkTree(this.fs, cwd))?.root === normalize(cwd);
  }

  private async readPullRequest(
    cwd: string,
    branch: string,
    { named = false, maxAgeMs = PULL_REQUEST_TTL_MS }: { readonly named?: boolean; readonly maxAgeMs?: number } = {},
  ): Promise<FsPullRequestLookup> {
    if (branch === '') return { pullRequest: null, status: 'none' };
    const cacheKey = named ? `${cwd}\0${branch}` : cwd;
    const cached = this.pullRequestCache.get(cacheKey);
    const now = Date.now();
    if (cached !== undefined && cached.branch === branch && now - cached.fetchedAt < maxAgeMs) {
      return cached.value;
    }

    const res = await this.runCommand(
      'gh',
      ['pr', 'view', ...(named ? [branch] : []), '--json', 'number,url,state,isDraft'],
      cwd,
      {
        env: { GH_NO_UPDATE_NOTIFIER: '1', GH_PROMPT_DISABLED: '1' },
        timeoutMs: PR_SPAWN_TIMEOUT_MS,
        shareKey: branch,
      },
    );
    const value = classifyPullRequestLookup(res);
    this.pullRequestCache.set(cacheKey, { branch, value, fetchedAt: now });
    return value;
  }

  private runCommand(
    cmd: string,
    args: readonly string[],
    cwd: string,
    options: RunOptions = {},
  ): Promise<RunResult> {
    const key = JSON.stringify([
      cmd,
      args,
      cwd,
      options.env ?? null,
      options.timeoutMs ?? null,
      options.stdin ?? null,
      options.shareKey ?? null,
    ]);
    const running = this.runningCommands.get(key);
    if (running !== undefined) return running;
    const started = this.executeCommand(cmd, args, cwd, options).finally(() => {
      this.runningCommands.delete(key);
    });
    this.runningCommands.set(key, started);
    return started;
  }

  private async executeCommand(
    cmd: string,
    args: readonly string[],
    cwd: string,
    options: RunOptions,
  ): Promise<RunResult> {
    const program = this.environmentId === LOCAL_ENVIRONMENT_ID ? localProgramPath(cmd, cwd) : cmd;
    if (program === undefined) {
      return { exitCode: -1, stdout: '', stderr: '', unavailable: true };
    }
    const lease = this.resolver.acquire({ environmentId: this.environmentId }, ['process']);
    const spawned = await lease.environment.process!
      .spawn(program, args, { cwd, env: { ...READ_ONLY_GIT_ENV, ...options.env } })
      .then(
        (proc) => ({ ok: true as const, proc }),
        () => ({ ok: false as const }),
      );
    if (!spawned.ok) {
      lease.dispose();
      return { exitCode: -1, stdout: '', stderr: '', unavailable: true };
    }
    const { proc } = spawned;
    if (options.stdin !== undefined) proc.stdin.end(options.stdin);

    const work = Promise.all([
      collect(proc.stdout),
      collect(proc.stderr),
      proc.wait().catch(() => -1),
    ] as const);
    work.catch(() => {});

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), options.timeoutMs ?? GIT_SPAWN_TIMEOUT_MS);
        timer.unref?.();
      });
      const result = await Promise.race([
        work.then(
          ([stdout, stderr, exitCode]) =>
            ({ kind: 'done' as const, stdout, stderr, exitCode }),
        ),
        timeout.then((kind) => ({ kind })),
      ]);
      if (result.kind === 'done') {
        return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr };
      }
      await proc.kill('SIGKILL').catch(() => {});
      const [stdout, stderr] = await work
        .then(([so, se]) => [so, se] as const)
        .catch(() => ['', ''] as const);
      return { exitCode: -1, stdout, stderr, timedOut: true };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      void proc.dispose();
      lease.dispose();
    }
  }

  private gitUnavailable(cwd: string, detail: string, reason?: GitUnavailableReason): Error2 {
    return new Error2(ErrorCodes.FS_GIT_UNAVAILABLE, `git unavailable at ${cwd}: ${detail}`, {
      details: { cwd, detail, ...(reason === undefined ? {} : { reason }) },
    });
  }

  private async statusUnavailable(cwd: string, detail: string): Promise<Error2> {
    const resolved = normalize(await this.fs.realpath(cwd).catch(() => cwd));
    const workTree = await findGitWorkTree(this.fs, resolved);
    const inWorkTree =
      workTree !== null && resolved !== workTree.dotGitPath && !resolved.startsWith(`${workTree.dotGitPath}/`);
    return this.gitUnavailable(cwd, detail, inWorkTree ? 'git_failed' : 'not_a_repository');
  }
}

interface RunResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly unavailable?: boolean;
  readonly timedOut?: boolean;
}

function commandFailure(command: string, result: RunResult): string {
  const detail = result.stderr.trim() || result.stdout.trim();
  if (result.timedOut === true) return `${command} timed out${detail === '' ? '' : `: ${detail}`}`;
  return `${command} exited with code ${result.exitCode}${detail === '' ? '' : `: ${detail}`}`;
}

function commitRangeArgs(
  parent: string | undefined,
  sha: string,
  modeFlag: '--name-status' | '--numstat' | '-p',
  extraFlag: string,
  scope: readonly string[],
): string[] {
  const common = ['diff-tree', '--no-commit-id', '--no-color', '-M', modeFlag, '-r', extraFlag];
  if (parent === undefined) return [...common, '--root', sha, '--', ...scope];
  return [...common, parent, sha, '--', ...scope];
}

function collectRevisionFiles(
  namesOut: string,
  stats: RunResult,
  pathPrefix: string,
  pathFilter: ReadonlySet<string> | undefined,
): { files: GitFileChange[]; additions: number; deletions: number } {
  const statsOk = stats.exitCode === 0;
  const statMap: ReadonlyMap<string, GitLineStats> =
    statsOk ? parseNumstatZ(stats.stdout, pathPrefix) : new Map<string, GitLineStats>();
  let additions = 0;
  let deletions = 0;
  const files: GitFileChange[] = [];
  for (const entry of parseDiffNameStatusZ(namesOut, pathPrefix)) {
    if (pathFilter !== undefined && !pathFilter.has(entry.path)) continue;
    const fileStats = statMap.get(entry.path);
    if (statsOk && fileStats === undefined && entry.status !== 'conflicted') continue;
    if (fileStats !== undefined) {
      additions += fileStats.additions;
      deletions += fileStats.deletions;
    }
    files.push({
      path: entry.path,
      index_status: entry.status,
      worktree_status: 'unchanged',
      ...(entry.renamed_from !== undefined ? { renamed_from: entry.renamed_from } : {}),
      ...(fileStats !== undefined ? { staged_stats: fileStats } : {}),
    });
  }
  return { files, additions, deletions };
}

const GH_NOT_SIGNED_IN = /gh auth login|not logged in|authentication required|GH_TOKEN/i;
const GH_NO_PULL_REQUEST =
  /no pull requests found|none of the git remotes|no git remotes found|not a github repository/i;

function classifyPullRequestLookup(result: RunResult): FsPullRequestLookup {
  if (result.unavailable === true) return { pullRequest: null, status: 'unavailable' };
  if (result.timedOut === true) {
    return { pullRequest: null, status: 'failed', error: commandFailure('gh pr view', result) };
  }
  if (result.exitCode === 0) {
    const pullRequest = parsePullRequest(result.stdout);
    return pullRequest === null
      ? { pullRequest, status: 'failed', error: result.stdout.trim() }
      : { pullRequest, status: 'found' };
  }
  if (result.exitCode === 4 || GH_NOT_SIGNED_IN.test(result.stderr)) {
    return { pullRequest: null, status: 'unavailable' };
  }
  if (GH_NO_PULL_REQUEST.test(result.stderr)) return { pullRequest: null, status: 'none' };
  return { pullRequest: null, status: 'failed', error: commandFailure('gh pr view', result) };
}

const GLAB_NOT_SIGNED_IN =
  /not authenticated|authentication required|unauthorized|401\b|403\b|please run glab auth login|glab auth login/i;
const GLAB_NO_MR = /merge request.*not found|404\b.*not found|no merge requests found/i;

function classifyPullRequestDetails(result: RunResult): PullRequestDetailsLookup {
  if (result.unavailable === true) return { pullRequest: null, status: 'unavailable' };
  if (result.timedOut === true) {
    return { pullRequest: null, status: 'failed', error: commandFailure('gh pr view', result) };
  }
  if (result.exitCode === 0) {
    const pullRequest = parsePullRequestDetails(result.stdout);
    return pullRequest === null
      ? { pullRequest: null, status: 'failed', error: result.stdout.trim() }
      : { pullRequest, status: 'found' };
  }
  if (result.exitCode === 4 || GH_NOT_SIGNED_IN.test(result.stderr)) {
    return { pullRequest: null, status: 'unavailable' };
  }
  if (GH_NO_PULL_REQUEST.test(result.stderr)) return { pullRequest: null, status: 'none' };
  return { pullRequest: null, status: 'failed', error: commandFailure('gh pr view', result) };
}

function classifyMergeRequestDetails(result: RunResult, fallbackUrl: string): PullRequestDetailsLookup {
  if (result.unavailable === true) return { pullRequest: null, status: 'unavailable' };
  if (result.timedOut === true) {
    return { pullRequest: null, status: 'failed', error: commandFailure('glab mr view', result) };
  }
  if (result.exitCode === 0) {
    const pullRequest = parseMergeRequestDetails(result.stdout, fallbackUrl);
    return pullRequest === null
      ? { pullRequest: null, status: 'failed', error: result.stdout.trim() }
      : { pullRequest, status: 'found' };
  }
  if (GLAB_NOT_SIGNED_IN.test(result.stderr)) return { pullRequest: null, status: 'unavailable' };
  if (GLAB_NO_MR.test(result.stderr)) return { pullRequest: null, status: 'none' };
  return { pullRequest: null, status: 'failed', error: commandFailure('glab mr view', result) };
}

interface RunOptions {
  readonly timeoutMs?: number;
  readonly env?: Record<string, string>;
  readonly stdin?: string;
  readonly shareKey?: string;
}

function localProgramPath(cmd: string, cwd: string): string | undefined {
  try {
    return resolveProgramPath(cmd, { cwd });
  } catch {
    return undefined;
  }
}

async function collect(stream: AsyncIterable<Uint8Array | string>): Promise<string> {
  const decoder = new TextDecoder();
  let out = '';
  for await (const chunk of stream) {
    out += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
  }
  out += decoder.decode();
  return out;
}
