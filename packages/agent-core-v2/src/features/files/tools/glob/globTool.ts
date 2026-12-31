import { resolve } from 'pathe';

import { ensureRgPath, rgUnavailableMessage } from '#/os/backends/node-local/tools/rgLocator';
import type { Environment } from '#/environment/environment';
import {
  DEFAULT_TIMEOUT_MS,
  MAX_OUTPUT_BYTES,
  shouldRetryRipgrepEagain,
} from '#/os/backends/node-local/tools/runRg';
import type { IHostEnvironment } from '#/os/interface/hostEnvironment';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { isHostFsNotFound } from '#/os/interface/hostFsErrors';
import type { IHostProcessService } from '#/os/interface/hostProcess';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IOAuthService } from '#/features/auth/auth';
import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import type { AgentToolContext, AgentToolFields } from '#/agent/toolExecutor/toolExecutor';
import {
  failedToolReturn,
  textToolReturn,
  type AgentToolPrepared,
} from '#/agent/toolExecutor/toolPrepared';
import {
  DEFAULT_TOOL_RESULT_MAX_RETAINED_CHARS,
  ToolAccesses,
} from '#/tool/toolContract';
import type { AgentToolResultData } from '#/agent/toolExecutor/toolResult';
import {
  isWithinDirectory,
  isSensitiveFile,
  type PathClass,
  type WorkspaceConfig,
} from '#/tool/path-access';
import { toInputJsonSchema } from '#/tool/input-schema';
import { deniedSearchResults } from '#/features/permission/agent/permissionRules/deniedPaths';
import { IAgentPermissionRulesService } from '#/features/permission/agent/permissionRules/permissionRules';
import { literalRulePattern, matchesGlobRuleSubject } from '#/tool/rule-match';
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
  prepareSearchToolContext,
  relativizeIfUnder,
  rgFileFilterArgs,
  type RgFileFilter,
  rgOperand,
  rgSearchCwd,
  withPinnedSearchEnvironment,
} from '../searchShared';
import globDescription from './glob.md?raw';
import {
  type GlobInput,
  GlobInputSchema,
  IGlobTool,
  DEFAULT_HEAD_LIMIT,
  WINDOWS_PATH_HINT,
} from './glob';

export interface GlobPrepared extends AgentToolPrepared {
  readonly searchRoots: readonly string[];
  readonly expectedGeneration: string | undefined;
  readonly env: IHostEnvironment;
  readonly workspace: WorkspaceConfig;
}

export class GlobTool implements IGlobTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'Glob' as const;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(GlobInputSchema);
  constructor(
    @IAgentEnvironmentService private readonly environment: IAgentEnvironmentService,
    @ISessionWorkspaceContext private readonly workspaceCtx: ISessionWorkspaceContext,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @ISessionSkillCatalog private readonly skillCatalog?: ISessionSkillCatalog,
    @IOAuthService private readonly auth?: IOAuthService,
    @IAgentPermissionRulesService private readonly permissionRules?: IAgentPermissionRulesService,
  ) {}

  get descriptionVariables() {
    return { WINDOWS_PATH_HINT: this.environment.inspect().host?.pathClass === 'win32' ? WINDOWS_PATH_HINT : '' };
  }

  get description(): string {
    return globDescription + this.descriptionVariables.WINDOWS_PATH_HINT;
  }

  async prepare({ args }: ToolPrepareContext<GlobInput>): Promise<ToolPreparation<GlobPrepared>> {
    const { env, workspace, expectedGeneration, root } = await prepareSearchToolContext(
      this.environment,
      this.workspaceCtx,
      this.skillCatalog,
      args.path,
    );
    const searchRoots = [root];
    const rootRelativePattern = anchorPattern(args.pattern, root, env.pathClass).replace(/^\//, '');
    const detailParts: string[] = [`pattern: ${args.pattern}`];
    if (args.path !== undefined) {
      detailParts.push(`path: ${args.path}`);
    }
    if (args.include_ignored === true) {
      detailParts.push('include_ignored: true');
    }

    return {
      type: 'execute',
      prepared: {
        accesses: ToolAccesses.searchTree(root),
        description: `Searching ${args.pattern}`,
        display: {
          kind: 'file_io',
          operation: 'glob',
          path: root,
          detail: detailParts.join(', '),
        },
        approvalRule: literalRulePattern(this.name, args.pattern),
        matchesRule: (ruleArgs, decision) => matchesGlobRuleSubject(ruleArgs, [args.pattern, rootRelativePattern], decision),
        searchRoots,
        expectedGeneration,
        env,
        workspace,
      },
    };
  }

  async execute(
    ctx: ToolExecuteContext<GlobInput, AgentToolContext, AgentToolFields, GlobPrepared>,
  ): Promise<ToolReturn> {
    const { args, prepared, signal } = ctx;
    const result = await withPinnedSearchEnvironment(
      this.environment,
      prepared.expectedGeneration,
      (environment, fs, processService) => this.search(
        environment,
        fs,
        processService,
        prepared.env,
        prepared.workspace,
        args,
        signal,
        prepared.searchRoots,
      ),
    );
    if ('content' in result) return result;
    const output = typeof result.output === 'string' ? result.output : '';
    return result.isError === true ? failedToolReturn(output) : textToolReturn(output);
  }

  private async search(
    environment: Environment,
    fs: IHostFileSystem,
    processService: IHostProcessService,
    env: IHostEnvironment,
    workspace: WorkspaceConfig,
    args: GlobInput,
    signal: AbortSignal,
    searchRoots: readonly string[],
  ): Promise<AgentToolResultData> {
    const searchRoot = searchRoots[0] ?? workspace.workspaceDir;
    const deniedUnder = (root: string) => deniedSearchResults(environment, this.permissionRules?.rules, ['Read', 'Glob'], root, {
      workspaceDir: workspace.workspaceDir, homeDir: env.homeDir, pathClass: env.pathClass,
    });
    const rootDenied = (await deniedUnder(searchRoot))?.(searchRoot) === true;
    const nothingAllowed = { output: `${deniedPathsNotice('Read or Glob')}\nNo matches found` };

    try {
      const st = await fs.stat(searchRoot);
      if (!st.isDirectory) {
        if (rootDenied) return nothingAllowed;
        return { isError: true, output: `${searchRoot} is not a directory` };
      }
    } catch (error) {
      if (rootDenied) return nothingAllowed;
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
      const resolution = await ensureRgPath(createRgProbe(processService, rgSearchCwd(workspace.workspaceDir, env.pathClass)), {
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

    const named = await enterNamedDirectories(fs, searchRoot, anchorPattern(args.pattern, searchRoot, env.pathClass));
    const searchCwd = rgSearchCwd(named.directory, env.pathClass);
    const denied = await deniedUnder(named.directory);
    const outputFilter: SearchOutputFilter | undefined = denied && {
      separator: '\0',
      isDenied: denied,
      pathsOf: (record) => [record.replace(/\0$/, '')],
    };
    const requested: RgFileFilter = {
      searchRoot: named.directory,
      cwd: searchCwd,
      pattern: named.pattern,
      includeIgnored: args.include_ignored === true,
      gitignoreWithoutRepository:
        args.include_ignored !== true &&
        (await gitignoreAppliesWithoutRepository(fs, named.directory, workspace, env.pathClass)),
    };
    const filter: RgFileFilter = {
      ...requested,
      includeIgnored:
        requested.includeIgnored ||
        (await isIgnoredDirectory(fs, processService, rgPath, requested, workspace, env.pathClass, signal)),
    };
    const listFiles = async (singleThreaded: boolean) => {
      const rgArgs = buildRgArgs(rgPath, filter, singleThreaded, outputFilter !== undefined, env.pathClass);
      const listing = await runRgWithoutDenied(processService, rgArgs, signal, searchCwd, outputFilter);
      return listing.kind === 'aborted' ? listing : { ...listing, stdoutText: listing.stdoutText.replaceAll('\0', '\n') };
    };
    let run;
    try {
      run = await listFiles(false);
    } catch (error) {
      return { isError: true, output: formatSpawnError(error, environment) };
    }
    if (run.kind === 'aborted') {
      return { isError: true, output: 'Glob aborted' };
    }

    if (shouldRetryRipgrepEagain(run)) {
      try {
        run = await listFiles(true);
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
      const skipped = describeSkippedPaths(stderrText);
      if (rawPathsBeforeError.length === 0 && skipped === undefined) {
        return { isError: true, output: formatGlobError(searchRoot, stderrText) };
      }
      traversalWarning = formatGlobWarning(skipped ?? stderrText);
    }
    if (signal.aborted) {
      return { isError: true, output: 'Glob aborted' };
    }

    const listed = splitCompletePaths(stdoutText, bufferTruncated || timedOut);
    const ignored = await findIgnoredPaths(processService, rgPath, filter, listed, env.pathClass, signal);
    if (signal.aborted) {
      return { isError: true, output: 'Glob aborted' };
    }
    const rawPaths = listed.filter((p) => ignored?.has(p) !== true).map((p) => resolve(named.directory, p));

    const kept: string[] = [];
    let filteredSensitive = 0;
    for (const p of rawPaths) {
      if (isSensitiveFile(p)) {
        filteredSensitive++;
      } else {
        kept.push(p);
      }
    }

    const offset = args.offset ?? 0;
    const headLimit = args.head_limit ?? DEFAULT_HEAD_LIMIT;
    const limited = headLimit === 0 ? kept.slice(offset) : kept.slice(offset, offset + headLimit);
    const partial = bufferTruncated || timedOut || traversalWarning !== undefined;

    const pathClass = env.pathClass;
    const shouldRelativize = isWithinDirectory(searchRoot, workspace.workspaceDir, pathClass);
    const candidates = limited.map((p) =>
      shouldRelativize ? relativizeIfUnder(p, searchRoot, pathClass) : p,
    );

    const warnings: string[] = [];
    if (denied !== undefined) warnings.push(deniedPathsNotice('Read or Glob'));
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
      if (characterLimited) lines.push('Character limit reached; only complete paths are returned.');
      if (truncated) {
        lines.push(
          `Continue with the same search arguments and offset=${String(offset + count)}.`,
        );
        if (!characterLimited) lines.push('To remove the match-count limit, omit offset and use head_limit=0.');
      }
      if (ignored !== undefined && ignored.size > 0) footer.push(ignoredPathsNotice(ignored.size));
      if (filteredSensitive > 0 && (kept.length > 0 || partial)) {
        footer.push(`Filtered ${String(filteredSensitive)} sensitive file(s).`);
      }
      if (!truncated && !partial && offset === 0 && headLimit > 0 && count === headLimit) {
        footer.push(`Found ${String(count)} matches`);
      }
      return { lines, footer };
    };
    const noticeChars = Math.max(...[false, true].map((characterLimited) => {
      const { lines, footer } = pageNotices(candidates.length, characterLimited);
      return [...lines, ...footer].join('\n').length + 2;
    }));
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
        output: 'Glob cannot fit a complete path and its diagnostics within the output limit. Narrow the search path or pattern.',
      };
    }
    const notices = pageNotices(displayLines.length, displayLines.length < candidates.length);
    return { output: [...notices.lines, ...displayLines, ...notices.footer].join('\n') };
  }
}


function buildRgArgs(rgPath: string, filter: RgFileFilter, singleThreaded: boolean, nullSeparated: boolean, pathClass: PathClass): string[] {
  const cmd: string[] = [rgPath];
  if (nullSeparated) cmd.push('--null');
  if (singleThreaded) cmd.push('-j', '1');
  cmd.push('--files', '--sortr=modified', ...rgFileFilterArgs(filter));
  cmd.push(rgOperand(filter.searchRoot, filter.cwd, pathClass));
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
