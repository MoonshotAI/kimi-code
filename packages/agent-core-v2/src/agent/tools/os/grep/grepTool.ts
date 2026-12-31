import { basename, dirname, join, normalize, resolve } from 'pathe';

import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import type { AgentToolContext, AgentToolFields } from '#/agent/toolExecutor/toolExecutor';
import {
  failedToolReturn,
  textToolReturn,
  type AgentToolPrepared,
  type AgentToolResultFields,
} from '#/agent/toolExecutor/toolPrepared';
import { ToolOutputAccumulator } from '#/tool/output-accumulator';
import { ToolAccesses } from '#/tool/toolContract';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IOAuthService } from '#/features/auth/auth';
import type { IHostEnvironment } from '#/os/interface/hostEnvironment';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { isHostFsNotFound } from '#/os/interface/hostFsErrors';
import type { IHostProcessService } from '#/os/interface/hostProcess';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import type { Environment } from '#/environment/environment';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import {
  type PathClass,
  isSensitiveFile,
  isWithinDirectory,
  type WorkspaceConfig,
} from '#/tool/path-access';
import { toInputJsonSchema } from '#/tool/input-schema';
import { deniedSearchResults } from '#/features/permission/agent/permissionRules/deniedPaths';
import { IAgentPermissionRulesService } from '#/features/permission/agent/permissionRules/permissionRules';
import { literalRulePattern, matchesGlobRuleSubject } from '#/tool/rule-match';
import {
  ensureRgPath,
  rgUnavailableMessage,
} from '#/os/backends/node-local/tools/rgLocator';
import {
  DEFAULT_TIMEOUT_MS,
  MAX_OUTPUT_BYTES,
  shouldRetryRipgrepEagain,
  type RunRgResult,
} from '#/os/backends/node-local/tools/runRg';
import {
  anchorPattern,
  createRgProbe,
  deniedPathsNotice,
  runRgWithoutDenied,
  type SearchOutputFilter,
  describeSkippedPaths,
  enterNamedDirectories,
  findIgnoredPaths,
  gitignoreAppliesWithoutRepository,
  ignoredPathsNotice,
  isIgnoredDirectory,
  isPlainFolderName,
  patternBase,
  prepareSearchToolContext,
  relativizeIfUnder,
  rgFileFilterArgs,
  type RgFileFilter,
  rgOperand,
  rgSearchCwd,
  stripDirectoryPrefix,
  withPinnedSearchEnvironment,
} from '../searchShared';
import GREP_DESCRIPTION from './grep.md?raw';
import { type GrepInput, GrepInputSchema, IGrepTool } from './grep';

const RG_MAX_COLUMNS = 500;
const DEFAULT_HEAD_LIMIT = 250;
const MTIME_STAT_CONCURRENCY = 32;

// With --crlf, ripgrep rejects a pattern that names the carriage return itself.
const CARRIAGE_RETURN_RE = /\r|\\r|\\[xu]\{?0*d/i;

const CONTENT_LINE_RE = /^(.*?)([:-])(\d+)\2/;
const BINARY_FILE_RE = /^(.+?):( (?:binary file matches|WARNING: stopped searching binary file after match) \(found .+ byte around offset \d+\))$/;

export interface GrepPrepared extends AgentToolPrepared {
  readonly searchRoot: string;
  readonly expectedGeneration: string | undefined;
  readonly env: IHostEnvironment;
  readonly workspace: WorkspaceConfig;
}

export class GrepTool implements IGrepTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'Grep' as const;
  readonly description = GREP_DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(GrepInputSchema);
  constructor(
    @IAgentEnvironmentService private readonly environment: IAgentEnvironmentService,
    @ISessionWorkspaceContext private readonly workspaceCtx: ISessionWorkspaceContext,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @ISessionSkillCatalog private readonly skillCatalog?: ISessionSkillCatalog,
    @IOAuthService private readonly auth?: IOAuthService,
    @IAgentPermissionRulesService private readonly permissionRules?: IAgentPermissionRulesService,
  ) {}

  async prepare({ args }: ToolPrepareContext<GrepInput>): Promise<ToolPreparation<GrepPrepared>> {
    const { env, workspace, expectedGeneration, root } = await prepareSearchToolContext(
      this.environment,
      this.workspaceCtx,
      this.skillCatalog,
      args.path,
    );
    const searchPath = args.path ?? workspace.workspaceDir;
    return {
      type: 'execute',
      prepared: {
        accesses: ToolAccesses.searchTree(root),
        description: `Searching for '${args.pattern}' in ${searchPath}`,
        display: { kind: 'file_io', operation: 'grep', path: root },
        approvalRule: literalRulePattern(this.name, args.pattern),
        matchesRule: (ruleArgs, decision) => matchesGlobRuleSubject(ruleArgs, args.pattern, decision),
        searchRoot: root,
        expectedGeneration,
        env,
        workspace,
      },
    };
  }

  async execute(
    ctx: ToolExecuteContext<GrepInput, AgentToolContext, AgentToolFields, GrepPrepared>,
  ): Promise<ToolReturn> {
    const { args, prepared, signal } = ctx;
    return withPinnedSearchEnvironment(
      this.environment,
      prepared.expectedGeneration,
      (environment, fs, processService) => this.search(
        ctx,
        environment,
        processService,
        fs,
        prepared.env,
        prepared.workspace,
        args,
        signal,
        prepared.searchRoot,
      ),
    );
  }

  private async search(
    ctx: { set(fields: Partial<AgentToolResultFields>): void },
    environment: Environment,
    processService: IHostProcessService,
    fs: IHostFileSystem,
    env: IHostEnvironment,
    workspace: WorkspaceConfig,
    args: GrepInput,
    signal: AbortSignal,
    searchRoot: string,
  ): Promise<ToolReturn> {
    if (signal.aborted) {
      return failedToolReturn('Aborted before search started');
    }

    const pathClass = env.pathClass;
    const deniedUnder = (root: string) => deniedSearchResults(environment, this.permissionRules?.rules, ['Read'], root, {
      workspaceDir: workspace.workspaceDir, homeDir: env.homeDir, pathClass,
    });
    let rgPath: string;
    try {
      const resolution = await ensureRgPath(createRgProbe(processService, workspace.workspaceDir), {
        signal,
        allowCachedFallback: true,
        environment,
        resolveRegion: () => this.auth?.getRegion(),
      });
      rgPath = resolution.path;
      if (resolution.source !== 'system-path') {
        this.telemetry.track2('grep_tool_rg_fallback', {
          source: resolution.source,
          outcome: 'resolved',
        });
      }
    } catch (error) {
      if (signal.aborted) {
        return failedToolReturn('Grep aborted');
      }
      this.telemetry.track2('grep_tool_rg_fallback', { outcome: 'failed' });
      return failedToolReturn(rgUnavailableMessage(error, environment));
    }

    const targets = await resolveSearchTargets(fs, searchRoot, args.glob, workspace, pathClass);
    if (targets === undefined || targets[0]!.isFile) {
      if ((await deniedUnder(searchRoot))?.(searchRoot) === true) {
        return textToolReturn(`No non-sensitive matches found\n${deniedPathsNotice('Read')}`);
      }
    }
    if (targets === undefined) return failedToolReturn(`${searchRoot} does not exist`);
    const mode = args.output_mode ?? 'files_with_matches';
    const readings: GrepReading[] = [];
    for (const target of targets) {
      const reading = await this.searchTarget(environment, processService, fs, rgPath, workspace, args, mode, target, await deniedUnder(target.directory), pathClass, signal);
      if ('content' in reading) return reading;
      readings.push(reading);
    }
    const { lines: rawLines, ignored, skippedPaths, denied, bufferTruncated, timedOut } = mergeReadings(
      readings,
      mode === 'content' && (args['-C'] ?? Math.max(args['-A'] ?? 0, args['-B'] ?? 0)) > 0,
    );

    const filteredSensitive = new Set<string>();
    const keptLines = filterSensitiveLines(rawLines, mode, filteredSensitive, pathClass);
    let orderedLines: ParsedGrepLine[];
    try {
      orderedLines =
        mode === 'files_with_matches' && !timedOut
          ? await this.sortFilesWithMatchesByMtime(fs, keptLines, signal)
          : sortByPath(keptLines, mode, pathClass);
    } catch (error) {
      if (error instanceof GrepAbortedError) {
        return failedToolReturn('Grep aborted');
      }
      throw error;
    }

    const offset = args.offset ?? 0;
    const headLimit = args.head_limit ?? DEFAULT_HEAD_LIMIT;
    const afterOffset = offset > 0 ? orderedLines.slice(offset) : orderedLines;
    const limitActive = headLimit > 0;
    const limited = limitActive ? afterOffset.slice(0, headLimit) : afterOffset;
    const paginationTruncated = limitActive && afterOffset.length > headLimit;

    const headerLines: string[] = [];
    const messages: string[] = [];
    if (denied) messages.push(deniedPathsNotice('Read'));
    if (filteredSensitive.size > 0) {
      const displayedFilteredPaths = [...filteredSensitive].map((path) =>
        relativizeIfUnder(path, workspace.workspaceDir, pathClass),
      );
      messages.push(
        `Filtered ${String(filteredSensitive.size)} sensitive file(s): ${displayedFilteredPaths.join(', ')}`,
      );
    }
    if (mode === 'count_matches' && orderedLines.length > 0) {
      headerLines.push(formatCountSummary(orderedLines, filteredSensitive.size > 0));
    }
    if (paginationTruncated) {
      const total = afterOffset.length + offset;
      const nextOffset = offset + headLimit;
      const paginationNotice =
        bufferTruncated || timedOut
          ? `Results truncated to ${String(headLimit)} lines (total: ${String(total)} of a partial result set). Use offset=${String(nextOffset)} to see more.`
          : `Results truncated to ${String(headLimit)} lines (total: ${String(total)}). Use offset=${String(nextOffset)} to see more.`;
      if (mode === 'count_matches') {
        headerLines.push(paginationNotice);
      } else {
        messages.push(paginationNotice);
      }
    }
    if (ignored.size > 0) messages.push(ignoredPathsNotice(ignored.size));
    if (skippedPaths !== undefined) {
      messages.push(`Some paths could not be read and were not searched:\n${skippedPaths}`);
    }
    if (bufferTruncated) {
      messages.push(
        `[Output truncated at ${String(MAX_OUTPUT_BYTES)} bytes of rg output — the result set is incomplete. Narrow the pattern, path, or glob filters and re-run to recover complete results.]`,
      );
    }
    if (timedOut) {
      messages.push(
        `Grep timed out after ${String(DEFAULT_TIMEOUT_MS / 1000)}s; partial results returned. Narrow the path, glob, or pattern and retry for complete results.`,
      );
    }

    const contentIncludesLineNumbers = mode === 'content' && args['-n'] !== false;
    const displayedLines = limited.map((line) =>
      formatDisplayLine(
        line,
        mode,
        workspace.workspaceDir,
        pathClass,
        contentIncludesLineNumbers,
      ),
    );
    const contentBody = displayedLines.join('\n');
    const visibleBody =
      orderedLines.length === 0 && filteredSensitive.size > 0
        ? 'No non-sensitive matches found'
        : contentBody;
    const body =
      visibleBody === '' && headerLines.length === 0 && (messages.length === 0 || orderedLines.length === 0)
        ? 'No non-sensitive matches found'
        : visibleBody;
    const combined = [...headerLines, body, ...messages].filter((part) => part !== '').join('\n');

    const builder = new ToolOutputAccumulator();
    builder.write(combined);
    return builder.toToolReturn(ctx);
  }

  private async searchTarget(
    environment: Environment,
    processService: IHostProcessService,
    fs: IHostFileSystem,
    rgPath: string,
    workspace: WorkspaceConfig,
    args: GrepInput,
    mode: GrepMode,
    target: SearchTarget,
    denied: ((path: string) => boolean) | undefined,
    pathClass: PathClass,
    signal: AbortSignal,
  ): Promise<GrepReading | ToolReturn> {
    const outputFilter: SearchOutputFilter | undefined = denied && {
      separator: mode === 'files_with_matches' ? '\0' : '\n',
      isDenied: denied,
      pathsOf: (record) => parseRipgrepOutput(record, mode).flatMap((line) => parsedFilePath(line, mode, pathClass) ?? []),
      isWhole: (record) => record.includes('\0') || parseRipgrepOutput(record, mode).every((line) => line.kind !== 'legacy'),
    };
    const requested: RgFileFilter = {
      searchRoot: target.directory,
      cwd: target.cwd,
      pattern: target.pattern,
      patternFromCwd: target.patternFromCwd,
      includeIgnored: args.include_ignored === true,
      gitignoreWithoutRepository:
        args.include_ignored !== true &&
        (await gitignoreAppliesWithoutRepository(fs, target.directory, workspace, pathClass)),
    };
    const filter: RgFileFilter = {
      ...requested,
      includeIgnored:
        requested.includeIgnored ||
        (!target.isFile && (await isIgnoredDirectory(fs, processService, rgPath, { ...requested, cwd: rgSearchCwd(target.directory, pathClass) }, workspace, pathClass, signal))),
    };

    let runResult: RunRgResult;
    try {
      const firstRun = await runRgWithoutDenied(
        processService,
        buildRgArgs(rgPath, args, filter, target.operand),
        signal,
        target.cwd,
        outputFilter,
      );
      if (firstRun.kind === 'aborted') {
        return failedToolReturn('Grep aborted');
      }
      runResult = firstRun;

      if (shouldRetryRipgrepEagain(runResult)) {
        const retryRun = await runRgWithoutDenied(
          processService,
          buildRgArgs(rgPath, args, filter, target.operand, true),
          signal,
          target.cwd,
          outputFilter,
        );
        if (retryRun.kind === 'aborted') {
          return failedToolReturn('Grep aborted');
        }
        runResult = retryRun;
      }
    } catch (error) {
      return failedToolReturn(formatSpawnError(error, environment));
    }

    const { exitCode, stderrText, bufferTruncated, stderrTruncated, timedOut } = runResult;
    let { stdoutText } = runResult;

    let skippedPaths: string | undefined;
    if (exitCode !== 0 && exitCode !== 1 && !timedOut && !bufferTruncated) {
      skippedPaths = target.isFile ? undefined : describeSkippedPaths(stderrText);
      if (skippedPaths === undefined) {
        return failedToolReturn(formatRipgrepError(exitCode, stderrText, stderrTruncated));
      }
    }

    if (bufferTruncated || timedOut) {
      stdoutText = omitIncompleteTrailingRecord(stdoutText, mode);
    }
    if (timedOut && stdoutText.trim() === '') {
      return failedToolReturn(
        `Grep timed out after ${String(DEFAULT_TIMEOUT_MS / 1000)}s. Try a more specific path or pattern.`,
      );
    }
    if (signal.aborted) {
      return failedToolReturn('Grep aborted');
    }

    const listed = parseRipgrepOutput(stdoutText, mode);
    const ignored = target.isFile
      ? undefined
      : await findIgnoredPaths(
          processService,
          rgPath,
          filter,
          listed.flatMap((line) => (line.kind === 'record' ? [line.filePath] : [])),
          pathClass,
          signal,
        );
    if (signal.aborted) {
      return failedToolReturn('Grep aborted');
    }
    const lines = listed
      .filter((line) => line.kind !== 'record' || ignored?.has(line.filePath) !== true)
      .map((line) => (line.kind === 'record' ? { ...line, filePath: resolve(target.cwd, line.filePath) } : line));
    return {
      lines,
      ignored: new Set([...(ignored ?? [])].map((path) => resolve(target.cwd, path))),
      skippedPaths,
      denied: denied !== undefined,
      bufferTruncated,
      timedOut,
    };
  }

  private async sortFilesWithMatchesByMtime(
    fs: IHostFileSystem,
    lines: readonly ParsedGrepLine[],
    signal: AbortSignal,
  ): Promise<ParsedGrepLine[]> {
    const entries = await mapWithConcurrency(
      lines,
      MTIME_STAT_CONCURRENCY,
      signal,
      async (line) => {
        const path =
          line.kind === 'record' ? line.filePath : line.kind === 'legacy' ? line.text : '';
        let mtime = 0;
        if (path !== '') {
          try {
            const mtimeMs = (await fs.stat(path)).mtimeMs ?? 0;
            mtime = Math.trunc(mtimeMs / 1000);
          } catch {
          }
        }
        return { line, mtime, path };
      },
    );
    entries.sort((a, b) => b.mtime - a.mtime || comparePaths(a.path, b.path));
    return entries.map((entry) => entry.line);
  }
}

interface SearchTarget {
  readonly isFile: boolean;
  readonly directory: string;
  readonly pattern: string | undefined;
  readonly patternFromCwd?: string;
  readonly cwd: string;
  readonly operand: string;
}

// ripgrep matches --glob against paths relative to its working directory, so it has to run in the
// searched directory. A relative operand keeps that true when the directory is reached by a symlink.
async function resolveSearchTargets(
  fs: IHostFileSystem,
  searchRoot: string,
  glob: string | undefined,
  workspace: WorkspaceConfig,
  pathClass: PathClass,
): Promise<readonly SearchTarget[] | undefined> {
  let isFile = false;
  try {
    isFile = (await fs.stat(searchRoot)).isFile;
  } catch (error) {
    if (isHostFsNotFound(error)) return undefined;
  }
  const folder = isFile ? dirname(searchRoot) : searchRoot;
  if (isFile) {
    const anchored = glob === undefined ? undefined : anchorPattern(glob, folder, pathClass);
    const cwd = rgSearchCwd(folder, pathClass);
    const operand = cwd === folder ? `./${basename(searchRoot)}` : searchRoot;
    return [{ isFile, directory: folder, pattern: anchored, cwd, operand }];
  }
  const readings = await resolveFilePattern(fs, folder, glob, workspace, pathClass);
  return readings.map((reading) => ({ ...reading, isFile, operand: rgOperand(reading.directory, reading.cwd, pathClass) }));
}

// Grep shows paths from the workspace, so callers often repeat the search path in `glob`, as in path `src`
// with `src/**/*.ts` or `**/src/**`. Read from the search path alone, that silently matches nothing. A file
// passes when the glob matches it from either folder, even if the other reading also finds files: falling
// back only when nothing matched would hide files behind a partial match. One search covers both readings,
// unless each names a folder of its own: whether ignore rules apply is decided for every named folder.
async function resolveFilePattern(
  fs: IHostFileSystem,
  folder: string,
  glob: string | undefined,
  workspace: WorkspaceConfig,
  pathClass: PathClass,
): Promise<readonly Omit<SearchTarget, 'isFile' | 'operand'>[]> {
  const inCwd = (target: { readonly directory: string; readonly pattern: string | undefined }) => ({
    ...target,
    cwd: rgSearchCwd(target.directory, pathClass),
  });
  const anchored = glob === undefined ? undefined : anchorPattern(glob, folder, pathClass);
  const own = await enterNamedDirectories(fs, folder, anchored);
  if (glob === undefined || !glob.replace(/[\\/]$/, '').match(/[\\/]/)) return [inCwd(own)];

  const base = await patternBase(fs, folder, workspace, pathClass);
  const pathFromBase = stripDirectoryPrefix(normalize(folder), normalize(base), pathClass);
  if (pathFromBase === undefined || pathFromBase === '' || rgSearchCwd(base, pathClass) !== base) return [inCwd(own)];

  const patternFromCwd = anchorPattern(glob, base, pathClass);
  const first = patternFromCwd.replace(/^\//, '').split('/')[0]!;
  if (isPlainFolderName(first) && first !== pathFromBase.split('/')[0]) return [inCwd(own)];

  const directory = join(base, pathFromBase);
  const named = await enterNamedDirectories(fs, base, patternFromCwd);
  const fromBase = isWithinDirectory(named.directory, directory, pathClass)
    ? inCwd(named)
    : isWithinDirectory(directory, named.directory, pathClass)
      ? { directory, pattern: anchored, patternFromCwd, cwd: base }
      : undefined;
  if (fromBase === undefined) return [inCwd(own)];
  return own.directory === folder ? [fromBase] : [fromBase, inCwd(own)];
}

interface GrepReading {
  readonly lines: readonly ParsedGrepLine[];
  readonly ignored: ReadonlySet<string>;
  readonly skippedPaths: string | undefined;
  readonly denied: boolean;
  readonly bufferTruncated: boolean;
  readonly timedOut: boolean;
}

function mergeReadings(readings: readonly GrepReading[], separateFiles: boolean): GrepReading {
  if (readings.length === 1) return readings[0]!;
  const lines: ParsedGrepLine[] = [];
  const found = new Set<string>();
  for (const reading of readings) {
    const added = reading.lines.filter((line) => line.kind !== 'record' || !found.has(line.filePath));
    for (const line of added) if (line.kind === 'record') found.add(line.filePath);
    if (separateFiles && lines.length > 0) lines.push({ kind: 'separator' });
    lines.push(...added);
  }
  const skipped = new Set(readings.flatMap((reading) => reading.skippedPaths?.split('\n') ?? []));
  return {
    lines,
    ignored: new Set(readings.flatMap((reading) => [...reading.ignored]).filter((path) => !found.has(path))),
    skippedPaths: skipped.size > 0 ? [...skipped].join('\n') : undefined,
    denied: readings.some((reading) => reading.denied),
    bufferTruncated: readings.some((reading) => reading.bufferTruncated),
    timedOut: readings.some((reading) => reading.timedOut),
  };
}

function formatSpawnError(error: unknown, environment: Environment): string {
  return isHostFsNotFound(error)
    ? rgUnavailableMessage(error, environment)
    : error instanceof Error
      ? error.message
      : String(error);
}

type GrepMode = 'content' | 'files_with_matches' | 'count_matches';

type ParsedGrepLine =
  | {
      readonly kind: 'record';
      readonly filePath: string;
      readonly payload: string;
    }
  | {
      readonly kind: 'separator';
    }
  | {
      readonly kind: 'legacy';
      readonly text: string;
    };

class GrepAbortedError extends Error {
  constructor() {
    super('Grep aborted');
    this.name = 'GrepAbortedError';
  }
}

async function mapWithConcurrency<T, U>(
  items: readonly T[],
  concurrency: number,
  signal: AbortSignal,
  mapper: (item: T, index: number) => Promise<U>,
): Promise<U[]> {
  if (signal.aborted) throw new GrepAbortedError();
  if (items.length === 0) return [];

  const results: U[] = [];
  results.length = items.length;
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        if (signal.aborted) return;
        const index = nextIndex;
        nextIndex += 1;
        if (index >= items.length) return;
        results[index] = await mapper(items[index] as T, index);
      }
    }),
  );
  if (signal.aborted) throw new GrepAbortedError();
  return results;
}

function buildRgArgs(
  rgPath: string,
  args: GrepInput,
  filter: RgFileFilter,
  operand: string,
  singleThreaded = false,
): string[] {
  const cmd: string[] = [rgPath];
  if (singleThreaded) cmd.push('-j', '1');
  if (!CARRIAGE_RETURN_RE.test(args.pattern)) cmd.push('--crlf');
  const mode = args.output_mode ?? 'files_with_matches';
  if (mode !== 'content') {
    cmd.push('--max-columns', String(RG_MAX_COLUMNS));
  }
  cmd.push('--null');

  if (mode === 'files_with_matches') cmd.push('-l');
  else if (mode === 'count_matches') {
    cmd.push('--count-matches', '--with-filename');
  }

  if (args['-i']) cmd.push('-i');
  if (mode === 'content') {
    cmd.push('--with-filename');
    if (args['-n'] !== false) {
      cmd.push('-n');
    } else {
      cmd.push('--field-context-separator', ':');
    }
    if (args['-C'] !== undefined) {
      cmd.push('-C', String(args['-C']));
    } else {
      if (args['-A'] !== undefined) cmd.push('-A', String(args['-A']));
      if (args['-B'] !== undefined) cmd.push('-B', String(args['-B']));
    }
  }
  if (args.type !== undefined && args.type !== '') cmd.push('--type', args.type);
  if (args.multiline) cmd.push('-U', '--multiline-dotall');
  cmd.push(...rgFileFilterArgs(filter), '--', args.pattern, operand);
  return cmd;
}

function splitRgLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split('\n');
  while (lines.length > 0 && lines.at(-1) === '') {
    lines.pop();
  }
  return lines.map((line) => stripTrailingCarriageReturn(line));
}

function parseRipgrepOutput(text: string, mode: GrepMode): ParsedGrepLine[] {
  if (text === '') return [];
  if (!text.includes('\0')) {
    return splitRgLines(text).map((line) => {
      if (mode !== 'content') return { kind: 'legacy', text: line };
      if (line === '--') return { kind: 'separator' };
      return parseBinaryFileLine(line) ?? { kind: 'legacy', text: line };
    });
  }

  if (mode === 'files_with_matches') {
    return text
      .split('\0')
      .map((filePath) => stripTrailingCarriageReturn(filePath))
      .filter((filePath) => filePath !== '')
      .map((filePath) => ({ kind: 'record', filePath, payload: '' }));
  }

  const records: ParsedGrepLine[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    if (text[cursor] === '\n') {
      cursor += 1;
      continue;
    }
    if (text.startsWith('--\r\n', cursor)) {
      records.push({ kind: 'separator' });
      cursor += 4;
      continue;
    }
    if (text.startsWith('--\n', cursor)) {
      records.push({ kind: 'separator' });
      cursor += 3;
      continue;
    }

    const nulIndex = text.indexOf('\0', cursor);
    const firstLineEnd = text.indexOf('\n', cursor);
    if (firstLineEnd >= 0 && (nulIndex < 0 || firstLineEnd < nulIndex)) {
      const binaryFile = parseBinaryFileLine(text.slice(cursor, firstLineEnd));
      if (binaryFile !== undefined) {
        records.push(binaryFile);
        cursor = firstLineEnd + 1;
        continue;
      }
    }
    if (nulIndex < 0) {
      const tail = stripTrailingCarriageReturn(text.slice(cursor));
      if (tail !== '') records.push({ kind: 'legacy', text: tail });
      break;
    }

    const lineEnd = text.indexOf('\n', nulIndex + 1);
    const payloadEnd = lineEnd >= 0 ? lineEnd : text.length;
    const filePath = text.slice(cursor, nulIndex);
    const payload = stripTrailingCarriageReturn(text.slice(nulIndex + 1, payloadEnd));
    records.push({ kind: 'record', filePath, payload });
    cursor = lineEnd >= 0 ? lineEnd + 1 : text.length;
  }
  return records;
}

// ripgrep reports a match in a binary file as a sentence, without the NUL that ends other paths.
function parseBinaryFileLine(line: string): ParsedGrepLine | undefined {
  const match = BINARY_FILE_RE.exec(stripTrailingCarriageReturn(line));
  if (match?.[1] === undefined || match[2] === undefined) return undefined;
  return { kind: 'record', filePath: match[1], payload: match[2] };
}

function formatDisplayLine(
  line: ParsedGrepLine,
  mode: GrepMode,
  workspaceDir: string,
  pathClass: PathClass,
  contentIncludesLineNumbers: boolean,
): string {
  if (line.kind === 'separator') return '--';
  if (line.kind === 'record') {
    const displayPath = relativizeIfUnder(line.filePath, workspaceDir, pathClass);
    if (mode === 'files_with_matches') return displayPath;
    if (mode === 'count_matches') return `${displayPath}:${line.payload}`;
    const separator = contentIncludesLineNumbers ? contentPayloadPathSeparator(line.payload) : ':';
    return `${displayPath}${separator}${line.payload}`;
  }

  const text = line.text;
  if (mode === 'files_with_matches') {
    return relativizeIfUnder(text, workspaceDir, pathClass);
  }
  if (mode === 'count_matches') {
    const idx = text.lastIndexOf(':');
    if (idx <= 0) return text;
    return relativizeIfUnder(text.slice(0, idx), workspaceDir, pathClass) + text.slice(idx);
  }

  const filePath = extractContentFilePath(text, pathClass);
  if (filePath !== undefined) {
    return relativizeIfUnder(filePath, workspaceDir, pathClass) + text.slice(filePath.length);
  }
  return text;
}

function omitIncompleteTrailingRecord(text: string, mode: GrepMode): string {
  if (!text.includes('\0')) return omitIncompleteTrailingLine(text);
  if (mode === 'files_with_matches') {
    const lastNul = text.lastIndexOf('\0');
    return lastNul >= 0 ? text.slice(0, lastNul + 1) : '';
  }

  let cursor = 0;
  let lastCompleteEnd = 0;
  while (cursor < text.length) {
    if (text[cursor] === '\n') {
      cursor += 1;
      lastCompleteEnd = cursor;
      continue;
    }
    if (text.startsWith('--\r\n', cursor)) {
      cursor += 4;
      lastCompleteEnd = cursor;
      continue;
    }
    if (text.startsWith('--\n', cursor)) {
      cursor += 3;
      lastCompleteEnd = cursor;
      continue;
    }

    const nulIndex = text.indexOf('\0', cursor);
    if (nulIndex < 0) break;
    const lineEnd = text.indexOf('\n', nulIndex + 1);
    if (lineEnd < 0) break;
    cursor = lineEnd + 1;
    lastCompleteEnd = cursor;
  }
  return text.slice(0, lastCompleteEnd);
}

function omitIncompleteTrailingLine(text: string): string {
  const lastNewline = text.lastIndexOf('\n');
  return lastNewline >= 0 ? text.slice(0, lastNewline) : '';
}

function formatRipgrepError(
  exitCode: number,
  stderrText: string,
  stderrTruncated: boolean,
): string {
  const stderr = stderrText.trim();
  if (stderr.length === 0) {
    return `Failed to grep: ripgrep exited with code ${String(exitCode)}`;
  }

  const summary = summarizeRipgrepStderr(stderr);
  const lines = [`Failed to grep: ${summary}`, '', 'ripgrep stderr:', stderr];
  if (stderrTruncated) {
    lines.push(`[stderr truncated at ${String(MAX_OUTPUT_BYTES)} bytes]`);
  }
  return lines.join('\n');
}

function summarizeRipgrepStderr(stderr: string): string {
  const lines = splitRgLines(stderr)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const errorLine = lines.findLast((line) => line.toLowerCase().startsWith('error:'));
  return errorLine ?? lines.at(-1) ?? 'ripgrep error';
}

function filterSensitiveLines(
  lines: readonly ParsedGrepLine[],
  mode: GrepMode,
  filteredPaths: Set<string>,
  pathClass: PathClass,
): ParsedGrepLine[] {
  const kept: ParsedGrepLine[] = [];
  for (const line of lines) {
    if (line.kind === 'separator') {
      kept.push(line);
      continue;
    }
    const filePath = parsedFilePath(line, mode, pathClass);
    if (filePath !== undefined && isSensitiveFile(filePath)) {
      filteredPaths.add(filePath);
      continue;
    }
    kept.push(line);
  }
  return mode === 'content' ? normalizeContextSeparators(kept) : kept;
}

function normalizeContextSeparators(lines: readonly ParsedGrepLine[]): ParsedGrepLine[] {
  const normalized: ParsedGrepLine[] = [];
  for (const line of lines) {
    if (
      line.kind === 'separator' &&
      (normalized.length === 0 || normalized.at(-1)?.kind === 'separator')
    ) {
      continue;
    }
    normalized.push(line);
  }
  while (normalized.length > 0 && normalized.at(-1)?.kind === 'separator') {
    normalized.pop();
  }
  return normalized;
}

let pathCollator: Intl.Collator | undefined;

function comparePaths(a: string, b: string): number {
  pathCollator ??= new Intl.Collator('en', { numeric: true });
  return pathCollator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

// ripgrep searches files in parallel, so their order changes from run to run and
// `offset` would page through a different list each time. Lines of one file stay in order.
function sortByPath(
  lines: readonly ParsedGrepLine[],
  mode: GrepMode,
  pathClass: PathClass,
): ParsedGrepLine[] {
  const files = new Map<string, ParsedGrepLine[]>();
  let current: ParsedGrepLine[] | undefined;
  let separator: ParsedGrepLine | undefined;
  let fileSeparator: ParsedGrepLine | undefined;
  for (const line of lines) {
    if (line.kind === 'separator') {
      separator = line;
      continue;
    }
    const path = parsedFilePath(line, mode, pathClass);
    let file = path === undefined ? current : files.get(path);
    if (file === undefined) {
      file = [];
      files.set(path ?? '', file);
    }
    if (separator !== undefined) {
      if (file === current) file.push(separator);
      else fileSeparator = separator;
      separator = undefined;
    }
    file.push(line);
    current = file;
  }
  const sorted = [...files].toSorted(([a], [b]) => comparePaths(a, b));
  return sorted.flatMap(([, file], index) =>
    index > 0 && fileSeparator !== undefined ? [fileSeparator, ...file] : file,
  );
}

function parsedFilePath(
  line: ParsedGrepLine,
  mode: GrepMode,
  pathClass: PathClass,
): string | undefined {
  if (line.kind === 'record') return normalize(line.filePath);
  if (line.kind === 'separator') return undefined;
  const text = line.text;
  if (mode === 'files_with_matches') return normalize(text);
  if (mode === 'count_matches') {
    const idx = text.lastIndexOf(':');
    return idx > 0 ? normalize(text.slice(0, idx)) : normalize(text);
  }
  return extractContentFilePath(text, pathClass);
}

function extractContentFilePath(line: string, pathClass: PathClass): string | undefined {
  const m = CONTENT_LINE_RE.exec(line);
  if (m?.[1] !== undefined) return normalize(m[1]);

  const separatorIndex = noLineNumberContentSeparatorIndex(line, pathClass);
  return separatorIndex > 0 ? normalize(line.slice(0, separatorIndex)) : undefined;
}

function noLineNumberContentSeparatorIndex(line: string, pathClass: PathClass): number {
  const searchFrom = pathClass === 'win32' && /^[A-Za-z]:/.test(line) ? 2 : 0;
  return line.indexOf(':', searchFrom);
}

function contentPayloadPathSeparator(payload: string): ':' | '-' {
  const m = /^(\d+)([:-])/.exec(payload);
  return m?.[2] === '-' ? '-' : ':';
}

function stripTrailingCarriageReturn(value: string): string {
  return value.endsWith('\r') ? value.slice(0, -1) : value;
}

function formatCountSummary(lines: readonly ParsedGrepLine[], redactedSensitive: boolean): string {
  let totalMatches = 0;
  let totalFiles = 0;
  for (const line of lines) {
    const rawCount =
      line.kind === 'record'
        ? line.payload
        : line.kind === 'legacy'
          ? countPayloadFromLegacyLine(line.text)
          : undefined;
    if (rawCount === undefined) continue;
    const count = Number(rawCount);
    if (!Number.isSafeInteger(count) || count < 0) continue;
    totalMatches += count;
    totalFiles++;
  }

  const occurrenceWord = totalMatches === 1 ? 'occurrence' : 'occurrences';
  const fileWord = totalFiles === 1 ? 'file' : 'files';
  const scope = redactedSensitive ? 'total non-sensitive' : 'total';
  return `Found ${String(totalMatches)} ${scope} ${occurrenceWord} across ${String(totalFiles)} ${fileWord}.`;
}

function countPayloadFromLegacyLine(line: string): string | undefined {
  const idx = line.lastIndexOf(':');
  return idx > 0 ? line.slice(idx + 1) : undefined;
}
