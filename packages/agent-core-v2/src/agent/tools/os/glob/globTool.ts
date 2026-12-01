import { dirname, normalize, relative, resolve } from 'pathe';

import { ensureRgPath, rgUnavailableMessage, type RgProbe } from '#/os/backends/host/tools/rgLocator';
import type { Environment } from '#/environment/environment';
import {
  DEFAULT_TIMEOUT_MS,
  MAX_OUTPUT_BYTES,
  runRgOnce,
  shouldRetryRipgrepEagain,
} from '#/os/backends/host/tools/runRg';
import type { IHostEnvironment } from '#/os/interface/hostEnvironment';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { isHostFsNotFound } from '#/os/interface/hostFsErrors';
import type { IHostProcessService } from '#/os/interface/hostProcess';
import { acquireOrWhenReady, IAgentEnvironmentService, pinnedGeneration } from '#/agent/environmentBinding/agentEnvironment';
import { EnvironmentWorkspaceView } from '#/environment/environmentWorkspaceView';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { toInputJsonSchema } from '#/tool/input-schema';
import {
  isWithinDirectory,
  resolvePathAccessPath,
  type PathClass,
  isSensitiveFile,
  SENSITIVE_DOT_VARIANT_SUFFIXES,
  type WorkspaceConfig,
} from '#/tool/path-access';
import { literalRulePattern, matchesGlobRuleSubject } from '#/tool/rule-match';
import {
  DEFAULT_TOOL_RESULT_MAX_RETAINED_CHARS,
  RepoMutations,
  ToolAccesses,
  ToolSideEffects,
  type ExecutableToolResult,
  type ToolExecution,
} from '#/tool/toolContract';

import {
  type GlobInput,
  GlobInputSchema,
  IGlobTool,
  DEFAULT_HEAD_LIMIT,
  WINDOWS_PATH_HINT,
} from './glob';
import globDescription from './glob.md?raw';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IOAuthService } from '#/app/auth/auth';
import { registerAgentToolService } from '#/agent/toolRegistry/toolContribution';

const VCS_DIRECTORIES_TO_EXCLUDE = ['.git', '.svn', '.hg', '.bzr', '.jj', '.sl'] as const;
const RG_MAX_THREADS = 4;
const SCAN_CACHE_MAX_PATHS = 100_000;

interface GlobScan {
  readonly searchRoot: string;
  readonly truncatedOutput: boolean;
  readonly stdoutText: string;
  readonly kept: readonly string[];
  readonly filteredSensitive: number;
}

const SENSITIVE_KEY_BASENAMES = ['id_rsa', 'id_ed25519', 'id_ecdsa'] as const;
const SENSITIVE_GLOBS_TO_EXCLUDE: readonly string[] = [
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

export class GlobTool implements IGlobTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'Glob' as const;
  readonly sideEffect = ToolSideEffects.read;
  readonly repoMutation = RepoMutations.none;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(GlobInputSchema);
  private lastScan: GlobScan | undefined;
  constructor(
    @IAgentEnvironmentService private readonly environment: IAgentEnvironmentService,
    @ISessionWorkspaceContext private readonly workspaceCtx: ISessionWorkspaceContext,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @ISessionSkillCatalog private readonly skillCatalog?: ISessionSkillCatalog,
    @IOAuthService private readonly auth?: IOAuthService,
  ) {}

  get description(): string {
    return this.environment.inspect().host?.pathClass === 'win32'
      ? globDescription + WINDOWS_PATH_HINT
      : globDescription;
  }

  private workspaceConfig(view: EnvironmentWorkspaceView): WorkspaceConfig {
    return { workspaceDir: view.workDir, additionalDirs: view.additionalDirs };
  }

  async resolveExecution(args: GlobInput): Promise<ToolExecution> {
    const resolutionLease = await acquireOrWhenReady(this.environment, ['fs']);
    try {
      const inspected = resolutionLease.environment;
      const expectedGeneration = pinnedGeneration(inspected);
      const view = new EnvironmentWorkspaceView(inspected, {
        workDir: this.workspaceCtx.workDir,
        additionalDirs: [
          ...this.workspaceCtx.additionalDirs,
          ...(this.skillCatalog?.catalog.getSkillRoots() ?? []),
        ],
      });
      const env = { _serviceBrand: undefined, ...view.host, ready: Promise.resolve() };
      const workspace = this.workspaceConfig(view);
      let path: string | undefined;
      if (args.path !== undefined) {
        path = resolvePathAccessPath(args.path, {
          env,
          shellPathBridge: view.shellPathBridge,
          workspace,
          operation: 'search',
          policy: { guardMode: 'absolute-outside-allowed', checkSensitive: false },
        });
      }
      const searchRoots = [path ?? workspace.workspaceDir];

      const detailParts: string[] = [`pattern: ${args.pattern}`];
      if (args.path !== undefined) {
        detailParts.push(`path: ${args.path}`);
      }
      if (args.include_ignored === true) {
        detailParts.push('include_ignored: true');
      }

      return {
        accesses: ToolAccesses.searchTree(searchRoots[0]!),
        description: `Searching ${args.pattern}`,
        display: {
          kind: 'file_io',
          operation: 'glob',
          path: searchRoots[0]!,
          detail: detailParts.join(', '),
        },
        approvalRule: literalRulePattern(this.name, args.pattern),
        matchesRule: (ruleArgs) => matchesGlobRuleSubject(ruleArgs, args.pattern),
        execute: async ({ signal }) => {
          const lease = await acquireOrWhenReady(this.environment, ['fs', 'process']);
          try {
            if (expectedGeneration !== undefined && lease.environment.identity.generation !== expectedGeneration) {
              return { isError: true, output: 'Environment changed before execution. Retry the tool call.' };
            }
            return await this.execution(
              lease.environment,
              lease.environment.fs!,
              lease.environment.process!,
              env,
              workspace,
              args,
              signal,
              searchRoots,
            );
          } finally {
            lease.dispose();
          }
        },
      };
    } finally {
      resolutionLease.dispose();
    }
  }

  private async execution(
    environment: Environment,
    fs: IHostFileSystem,
    processService: IHostProcessService,
    env: IHostEnvironment,
    workspace: WorkspaceConfig,
    args: GlobInput,
    signal: AbortSignal,
    searchRoots: readonly string[],
  ): Promise<ExecutableToolResult> {
    const searchRoot = searchRoots[0] ?? workspace.workspaceDir;

    try {
      const st = await fs.stat(searchRoot);
      if (!st.isDirectory) {
        return { isError: true, output: `${searchRoot} is not a directory` };
      }
    } catch (error) {
      if (isHostFsNotFound(error)) {
        return { isError: true, output: `${searchRoot} does not exist` };
      }
      return { isError: true, output: error instanceof Error ? error.message : String(error) };
    }

    if (signal.aborted) {
      return { isError: true, output: 'Glob aborted' };
    }

    let rgPath: string;
    try {
      const resolution = await ensureRgPath(createRgProbe(processService, globSearchCwd(workspace.workspaceDir, env.pathClass)), {
        signal,
        allowCachedFallback: true,
        environment,
        resolveRegion: () => this.auth?.getRegion(),
      });
      rgPath = resolution.path;
      if (resolution.source !== 'system-path') {
        this.telemetry.track2('glob_tool_rg_fallback', {
          source: resolution.source,
          outcome: 'resolved',
        });
      }
    } catch (error) {
      if (signal.aborted) {
        return { isError: true, output: 'Glob aborted' };
      }
      this.telemetry.track2('glob_tool_rg_fallback', { outcome: 'failed' });
      return { isError: true, output: rgUnavailableMessage(error, environment) };
    }

    const searchCwd = globSearchCwd(searchRoot, env.pathClass);
    let run;
    try {
      run = await runRgOnce(processService, buildRgArgs(rgPath, args, false, searchRoot, searchCwd), signal, { cwd: searchCwd });
    } catch (error) {
      return { isError: true, output: formatSpawnError(error, environment) };
    }
    if (run.kind === 'aborted') {
      return { isError: true, output: 'Glob aborted' };
    }

    if (shouldRetryRipgrepEagain(run)) {
      try {
        run = await runRgOnce(processService, buildRgArgs(rgPath, args, true, searchRoot, searchCwd), signal, {
          cwd: searchCwd,
        });
      } catch (error) {
        return { isError: true, output: formatSpawnError(error, environment) };
      }
      if (run.kind === 'aborted') {
        return { isError: true, output: 'Glob aborted' };
      }
    }

    const { exitCode, stdoutText, stderrText, bufferTruncated, timedOut } = run;

    let traversalWarning: string | undefined;
    if (exitCode !== 0 && exitCode !== 1 && !timedOut && !bufferTruncated) {
      const rawPathsBeforeError = splitCompletePaths(stdoutText, true);
      if (rawPathsBeforeError.length === 0) {
        return { isError: true, output: formatGlobError(searchRoot, stderrText) };
      }
      traversalWarning = formatGlobWarning(stderrText);
    }
    if (signal.aborted) {
      return { isError: true, output: 'Glob aborted' };
    }

    const truncatedOutput = bufferTruncated || timedOut;
    const cachedScan =
      this.lastScan !== undefined &&
      this.lastScan.searchRoot === searchRoot &&
      this.lastScan.truncatedOutput === truncatedOutput &&
      this.lastScan.stdoutText === stdoutText
        ? this.lastScan
        : undefined;
    let kept: readonly string[];
    let filteredSensitive: number;
    if (cachedScan === undefined) {
      const rootPrefix = rootPrefixOf(searchRoot);
      const scanned: string[] = [];
      let sensitive = 0;
      for (const entry of splitCompletePaths(stdoutText, truncatedOutput)) {
        const p = isPlainRelativeEntry(entry) ? rootPrefix + entry.slice(2) : resolve(searchRoot, entry);
        if (isSensitiveFile(p)) {
          sensitive++;
        } else {
          scanned.push(p);
        }
      }
      kept = scanned;
      filteredSensitive = sensitive;
      if (scanned.length <= SCAN_CACHE_MAX_PATHS) {
        this.lastScan = {
          searchRoot,
          truncatedOutput,
          stdoutText,
          kept: scanned,
          filteredSensitive: sensitive,
        };
      }
    } else {
      kept = cachedScan.kept;
      filteredSensitive = cachedScan.filteredSensitive;
    }

    const offset = args.offset ?? 0;
    const headLimit = args.head_limit ?? DEFAULT_HEAD_LIMIT;
    const limited = headLimit === 0 ? kept.slice(offset) : kept.slice(offset, offset + headLimit);
    const partial = truncatedOutput || traversalWarning !== undefined;

    const pathClass = env.pathClass;
    const shouldRelativize = isWithinDirectory(searchRoot, workspace.workspaceDir, pathClass);
    const candidates = limited.map((p) =>
      shouldRelativize ? relativizeIfUnder(p, searchRoot, pathClass) : p,
    );

    const warnings: string[] = [];
    if (timedOut) {
      warnings.push(
        `Glob timed out after ${String(DEFAULT_TIMEOUT_MS / 1000)}s; partial results returned.`,
      );
    }
    if (bufferTruncated) {
      warnings.push(
        `[stdout truncated at ${String(MAX_OUTPUT_BYTES)} bytes; results may be incomplete — use a more specific pattern]`,
      );
    }
    if (traversalWarning !== undefined) {
      warnings.push(traversalWarning);
    }
    const pageNotices = (count: number, characterLimited: boolean) => {
      const lines = [...warnings];
      const footer: string[] = [];
      const truncated = characterLimited || offset + count < kept.length;
      if (count === 0) {
        if (kept.length > 0) {
          const resultSet = partial ? 'collected partial result set' : 'current result set';
          lines.push(
            `No more matches at offset=${String(offset)} in the ${resultSet} (${String(kept.length)} matches).`,
          );
        } else if (partial) {
          lines.push('No matches collected; search incomplete.');
        } else if (filteredSensitive > 0) {
          lines.push(
            `No non-sensitive matches found (${String(filteredSensitive)} sensitive file(s) filtered).`,
          );
        } else {
          lines.push('No matches found');
        }
      } else if (truncated || offset > 0 || partial) {
        const total = partial
          ? `${String(kept.length)} collected matches (partial result set)`
          : String(kept.length);
        lines.push(`Showing matches ${String(offset + 1)}–${String(offset + count)} of ${total}.`);
      }
      if (characterLimited)
        lines.push('Character limit reached; only complete paths are returned.');
      if (truncated) {
        lines.push(`Continue with the same search arguments and offset=${String(offset + count)}.`);
        if (!characterLimited)
          lines.push('To remove the match-count limit, omit offset and use head_limit=0.');
      }
      if (filteredSensitive > 0 && (kept.length > 0 || partial)) {
        footer.push(`Filtered ${String(filteredSensitive)} sensitive file(s).`);
      }
      if (!truncated && !partial && offset === 0 && headLimit > 0 && count === headLimit) {
        footer.push(`Found ${String(count)} matches`);
      }
      return { lines, footer };
    };
    const noticeChars = Math.max(
      ...[false, true].map((characterLimited) => {
        const { lines, footer } = pageNotices(candidates.length, characterLimited);
        return [...lines, ...footer].join('\n').length + 2;
      }),
    );
    let remaining = DEFAULT_TOOL_RESULT_MAX_RETAINED_CHARS - noticeChars;
    const displayLines: string[] = [];
    for (const path of candidates) {
      if (path.length + 1 > remaining) break;
      displayLines.push(path);
      remaining -= path.length + 1;
    }
    if (candidates.length > 0 && displayLines.length === 0) {
      return {
        isError: true,
        output:
          'Glob cannot fit a complete path and its diagnostics within the output limit. Narrow the search path or pattern.',
      };
    }
    const notices = pageNotices(displayLines.length, displayLines.length < candidates.length);
    return { output: [...notices.lines, ...displayLines, ...notices.footer].join('\n') };
  }
}

registerAgentToolService(IGlobTool, GlobTool, {
  name: 'Glob',
  domain: 'os/backends',
  requiredEnvironmentCapabilities: ['fs', 'process'],
});

function createRgProbe(processService: IHostProcessService, cwd: string): RgProbe {
  return {
    exec: async (args) => {
      const [command, ...rest] = args;
      if (command === undefined) return { exitCode: -1 };
      const proc = await processService.spawn(command, rest, { cwd });
      try {
        proc.stdin.end();
      } catch {}
      proc.stdout.resume();
      proc.stderr.resume();
      const exitCode = await proc.wait();
      try {
        void proc.dispose();
      } catch {}
      return { exitCode };
    },
  };
}

function rootPrefixOf(searchRoot: string): string {
  const normalized = resolve(searchRoot);
  return normalized.endsWith('/') ? normalized : `${normalized}/`;
}

function isPlainRelativeEntry(entry: string): boolean {
  if (!entry.startsWith('./')) return false;
  const segment = entry.slice(2);
  if (segment.length === 0 || segment === '.' || segment === '..') return false;
  return !segment.includes('/') && !segment.includes('\\');
}

function globSearchCwd(searchRoot: string, pathClass: PathClass): string {
  let cwd = searchRoot;
  while (pathClass === 'win32' && cwd.length >= 260) {
    const parent = dirname(cwd);
    if (parent === cwd) break;
    cwd = parent;
  }
  return cwd;
}

function buildRgArgs(
  rgPath: string,
  args: GlobInput,
  singleThreaded = false,
  searchRoot = '.',
  cwd = searchRoot,
): string[] {
  const prefix = relative(cwd, searchRoot).replace(/[\\*?[\]{}!]/g, '\\$&');
  const searchGlob = (pattern: string): string => {
    if (cwd === searchRoot) return pattern;
    const negative = pattern.startsWith('!');
    const body = negative ? pattern.slice(1) : pattern;
    if (body.length === 0) return pattern;
    const anchored = body.startsWith('/') || body.replace(/\/$/, '').includes('/');
    return `${negative ? '!' : ''}${prefix}/${anchored ? body.replace(/^\//, '') : `**/${body}`}`;
  };
  const cmd: string[] = [rgPath];
  if (singleThreaded) cmd.push('-j', '1');
  else cmd.push('-j', String(RG_MAX_THREADS));
  cmd.push('--files', '--hidden', '--sortr=modified');
  if (args.include_ignored !== true) cmd.push('--no-require-git');
  for (const dir of VCS_DIRECTORIES_TO_EXCLUDE) {
    cmd.push('--glob', searchGlob(`!${dir}`));
  }
  cmd.push('--glob', searchGlob(args.pattern));
  for (const glob of SENSITIVE_GLOBS_TO_EXCLUDE) {
    cmd.push('--glob', searchGlob(`!${glob}`));
  }
  if (args.include_ignored) cmd.push('--no-ignore');
  cmd.push(cwd === searchRoot ? '.' : searchRoot);
  return cmd;
}

function formatGlobError(searchRoot: string, stderr: string): string {
  const trimmed = stderr.trim();
  if (/no such file or directory/i.test(trimmed)) {
    return `${searchRoot} does not exist`;
  }
  return trimmed.length > 0 ? `Glob failed: ${trimmed}` : 'Glob failed';
}

function formatGlobWarning(stderr: string): string {
  const trimmed = stderr.trim();
  return trimmed.length > 0
    ? `Glob completed with warnings; some directories could not be read: ${trimmed}`
    : 'Glob completed with warnings; some directories could not be read.';
}

function formatSpawnError(error: unknown, environment: Environment): string {
  return isHostFsNotFound(error)
    ? rgUnavailableMessage(error, environment)
    : error instanceof Error
      ? error.message
      : String(error);
}

export function splitCompletePaths(stdoutText: string, truncatedOutput: boolean): string[] {
  let text = stdoutText;
  if (truncatedOutput && !text.endsWith('\n')) {
    const lastNewline = text.lastIndexOf('\n');
    text = lastNewline >= 0 ? text.slice(0, lastNewline + 1) : '';
  }
  return text.split('\n').filter((p) => p.length > 0);
}

function relativizeIfUnder(candidate: string, base: string, pathClass: PathClass): string {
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
