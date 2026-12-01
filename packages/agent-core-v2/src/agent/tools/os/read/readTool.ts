import * as posixPath from 'node:path/posix';
import * as win32Path from 'node:path/win32';

import { unwrapErrorCause } from '#/_base/errors/errors';
import { detectTextEncoding, type UtfTextEncoding } from '#/_base/text/encoding';
import {
  makeCarriageReturnsVisible,
  splitLinesKeepingTerminator,
  type LineEndingStyle,
} from '#/_base/text/line-endings';
import { renderPrompt } from '#/_base/utils/render-prompt';
import { renderToolResultForModel } from '#/agent/contextMemory/toolResultRender';
import {
  acquireOrWhenReady,
  IAgentEnvironmentService,
  pinnedGeneration,
} from '#/agent/environmentBinding/agentEnvironment';
import { MEDIA_SNIFF_BYTES, detectFileType } from '#/agent/media/file-type';
import { IMediaReadContext } from '#/agent/media/mediaReadContext';
import { isDaemonFileUrl } from '#/agent/media/mediaRef';
import { ISessionMediaStore } from '#/agent/media/sessionMediaStore';
import { IAgentProfileService } from '#/agent/profile/profile';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { isTaskOutputFilePath } from '#/agent/task/persist';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { registerAgentToolService } from '#/agent/toolRegistry/toolContribution';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IAgentToolResultTruncationService } from '#/agent/toolResultTruncation/toolResultTruncation';
import { withFileMemory } from '#/agent/tools/fileMemory';
import {
  attachmentFileSource,
  environmentFileSource,
  withAttachmentLocation,
  type FileReadSource,
} from '#/agent/tools/fileReadSource';
import { executeMediaRead } from '#/agent/tools/read-media-file/execute-media-read';
import { MAX_MEDIA_MEGABYTES } from '#/agent/tools/read-media-file/read-media-file';
import { IConfigService } from '#/app/config/config';
import { EnvironmentWorkspaceView } from '#/environment/environmentWorkspaceView';
import { IGitMemoryService } from '#/features/gitMemory/gitMemoryService';
import { IAgentPlanService, type PlanFileTarget } from '#/features/plan/plan';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import {
  countTokenChars,
  tokensForCharCounts,
  type TokenCharCounts,
} from '#/llm-adapter/contract/tokens';
import type { HostEnvironmentInfo } from '#/os/interface/hostEnvironment';
import { IHostEnvironment } from '#/os/interface/hostEnvironment';
import { isHostFsNotDirectory, isHostFsNotFound } from '#/os/interface/hostFsErrors';
import { type HostFileHead, type HostFileStat, IHostFileSystem } from '#/os/interface/hostFileSystem';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { toInputJsonSchema } from '#/tool/input-schema';
import { PathSecurityError, resolvePathAccessPath, type WorkspaceConfig } from '#/tool/path-access';
import { assertRealPathWithinWorkspace } from '#/tool/realpath-access';
import {
  literalRulePattern,
  matchesGlobRuleSubject,
  matchesPathRuleSubject,
} from '#/tool/rule-match';
import {
  RepoMutations,
  ToolAccesses,
  ToolSideEffects,
  type ExecutableToolResult,
  type ToolExecution,
} from '#/tool/toolContract';

import { READ_SECTION, type ReadConfig } from './configSection';
import {
  DEFAULT_MAX_CHARS,
  DEFAULT_MAX_CHARS_LIMIT,
  IReadTool,
  ReadInputSchema,
  TRANSCODE_MAX_BYTES,
  type ReadInput,
} from './read';
import readDescriptionTemplate from './read.md?raw';

interface LineEndingFlags {
  hasCrLf: boolean;
  hasLf: boolean;
  hasLoneCr: boolean;
}

interface ReadLineEntry {
  readonly lineNo: number;
  readonly rawContent: string;
}

interface ReadTailEntry extends ReadLineEntry {
  readonly minChars: number;
}

interface ReadRequest {
  readonly args: ReadInput;
  readonly maxChars: number;
  readonly tokenLimit: number;
  readonly maxCharsLimit: number;
  readonly detectedEncoding?: UtfTextEncoding;
  readonly lossyDecoding: boolean;
  readonly eventLog: boolean;
}

interface ReadPage {
  readonly request: ReadRequest;
  readonly renderedLines: readonly string[];
  readonly startLine: number;
  readonly rangeStart: number;
  readonly rangeEnd: number;
  readonly totalLines: number;
  readonly fromTail: boolean;
  readonly lineEndingStyle: LineEndingStyle;
}

interface ForwardScan {
  readonly key: string;
  readonly lines: readonly string[];
  readonly flags: LineEndingFlags;
}

const FORWARD_SCAN_CACHE_MAX_BYTES = 32 * 1024 * 1024;

function forwardScanKey(name: string, stat: HostFileStat): string | undefined {
  if (stat.size > FORWARD_SCAN_CACHE_MAX_BYTES) return undefined;
  return `${name}\u0000${String(stat.size)}\u0000${String(stat.mtimeMs)}\u0000${String(stat.ino)}`;
}

function stripTrailingLf(line: string): string {
  return line.endsWith('\n') ? line.slice(0, -1) : line;
}

function splitsSurrogatePair(text: string, offset: number): boolean {
  // oxlint-disable-next-line unicorn/prefer-code-point -- raw UTF-16 halves are the point here
  const previous = text.charCodeAt(offset - 1);
  // oxlint-disable-next-line unicorn/prefer-code-point -- raw UTF-16 halves are the point here
  const next = text.charCodeAt(offset);
  return previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
}

function cutForTokens(text: string, end: number, overflow: number): number {
  let index = end;
  let removed = 0;
  while (index > 0 && removed < overflow) {
    const code = text.codePointAt(index - 1) ?? 0;
    index -= code >= 0xdc00 && code <= 0xdfff && index > 1 ? 2 : 1;
    removed += code <= 127 ? 0.25 : 1;
  }
  return index;
}

const RANGE_STATUS_TOKENS = 256;

function rangeTooLarge(
  page: ReadPage,
  lineCounts: readonly TokenCharCounts[],
  tokenLimit: number,
): ExecutableToolResult {
  const indexes = page.renderedLines.map((_, index) => index);
  if (page.fromTail) indexes.reverse();
  let ascii = 0;
  let nonAscii = 0;
  let fit = 0;
  for (const index of indexes) {
    const counts = lineCounts[index]!;
    ascii += counts.ascii + (fit > 0 ? 1 : 0);
    nonAscii += counts.nonAscii;
    if (tokensForCharCounts({ ascii, nonAscii }) > tokenLimit - RANGE_STATUS_TOKENS) break;
    fit += 1;
  }
  const lines = Math.max(1, fit);
  const suggestion = {
    path: page.request.args.path,
    line_offset: page.fromTail ? page.rangeEnd - lines + 1 : page.rangeStart,
    n_lines: lines,
  };
  return {
    isError: true,
    output: `Lines ${String(page.rangeStart)}-${String(page.rangeEnd)} are more than one Read can return (about ${String(tokenLimit)} estimated tokens). Read at most ${String(lines)} lines at a time, for example ${JSON.stringify(suggestion)}, or find the section with Grep.`,
  };
}

function updateLineEndingFlags(flags: LineEndingFlags, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.codePointAt(i);
    if (code === 13) {
      if (text.codePointAt(i + 1) === 10) {
        flags.hasCrLf = true;
        i += 1;
      } else {
        flags.hasLoneCr = true;
      }
    } else if (code === 10) {
      flags.hasLf = true;
    }
  }
}

function lineEndingStyleFromFlags(flags: LineEndingFlags): LineEndingStyle {
  if (flags.hasLoneCr || (flags.hasCrLf && flags.hasLf)) return 'mixed';
  if (flags.hasCrLf) return 'crlf';
  return 'lf';
}

function renderLine(entry: ReadLineEntry, lineEndingStyle: LineEndingStyle): string {
  const modelContent =
    lineEndingStyle === 'crlf' && entry.rawContent.endsWith('\r')
      ? entry.rawContent.slice(0, -1)
      : entry.rawContent;
  const renderedContent =
    lineEndingStyle === 'mixed' ? makeCarriageReturnsVisible(modelContent) : modelContent;
  return `${String(entry.lineNo)}\t${renderedContent}`;
}

function isTextDecodeError(error: unknown): boolean {
  const unwrapped = unwrapErrorCause(error);
  if (typeof unwrapped !== 'object' || unwrapped === null) return false;
  const code = (unwrapped as { code?: unknown })['code'];
  if (code === 'ERR_ENCODING_INVALID_ENCODED_DATA') return true;
  if (!(unwrapped instanceof Error)) return false;
  return /encoded data was not valid|invalid.*encoding|invalid.*utf-?8/i.test(unwrapped.message);
}

function containsNulByte(text: string): boolean {
  return text.includes('\u0000');
}

function encodingDisplayName(encoding: UtfTextEncoding): string {
  switch (encoding) {
    case 'utf-16le':
      return 'UTF-16 LE';
    case 'utf-16be':
      return 'UTF-16 BE';
    default:
      return 'UTF-8';
  }
}

async function* decodedLines(lines: readonly string[]): AsyncGenerator<string> {
  yield* lines;
}

function notReadableFileOutput(path: string): string {
  return `"${path}" is not readable as UTF-8 text. Only text files can be read.`;
}

function notUtf8DecodableFileOutput(path: string): string {
  return (
    `"${path}" is not valid UTF-8 or UTF-16 text. ` +
    'Only UTF-8 and UTF-16 text files can be read; ' +
    'for other encodings (e.g. GBK), convert the file to UTF-8 first (e.g. with `iconv`).'
  );
}

export class ReadTool implements IReadTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'Read' as const;
  readonly sideEffect = ToolSideEffects.read;
  readonly repoMutation = RepoMutations.none;
  private forwardScan: ForwardScan | undefined;
  get description(): string {
    const limits = this.limits();
    return renderPrompt(readDescriptionTemplate, {
      DEFAULT_MAX_CHARS: limits.defaultMaxChars,
      MAX_CHARS: limits.maxChars,
      MAX_MEDIA_MEGABYTES,
    });
  }
  readonly parameters: Record<string, unknown> = toInputJsonSchema(ReadInputSchema);
  constructor(
    @IAgentEnvironmentService private readonly environment: IAgentEnvironmentService,
    @ISessionWorkspaceContext private readonly workspaceCtx: ISessionWorkspaceContext,
    @ISessionSkillCatalog private readonly skillCatalog: ISessionSkillCatalog,
    @IMediaReadContext private readonly mediaRead: IMediaReadContext,
    @IAgentToolResultTruncationService
    private readonly resultTruncation: IAgentToolResultTruncationService,
    @IConfigService private readonly config: IConfigService,
    @IAgentProfileService private readonly profile: IAgentProfileService,
    @IAgentToolPolicyService private readonly toolPolicy: IAgentToolPolicyService,
    @IAgentToolRegistryService private readonly toolRegistry: IAgentToolRegistryService,
    @ISessionMediaStore private readonly attachmentStore?: ISessionMediaStore,
    @IGitMemoryService private readonly gitMemory?: IGitMemoryService,
    @IAgentPlanService private readonly planService?: IAgentPlanService,
    @IHostFileSystem private readonly hostFs?: IHostFileSystem,
    @IHostEnvironment private readonly hostEnvironment?: IHostEnvironment,
    @ISessionContext private readonly session?: ISessionContext,
    @IAgentScopeContext private readonly agent?: IAgentScopeContext,
  ) {}

  private limits(): { defaultMaxChars: number; maxChars: number } {
    const section = this.config.get<ReadConfig | undefined>(READ_SECTION);
    const maxChars = section?.maxChars ?? DEFAULT_MAX_CHARS_LIMIT;
    return {
      defaultMaxChars: Math.min(section?.defaultMaxChars ?? DEFAULT_MAX_CHARS, maxChars),
      maxChars,
    };
  }

  private workspaceConfig(view: EnvironmentWorkspaceView): WorkspaceConfig {
    return { workspaceDir: view.workDir, additionalDirs: view.additionalDirs };
  }

  async resolveExecution(args: ReadInput): Promise<ToolExecution> {
    if (!args.path) {
      return { isError: true, output: 'File path cannot be empty.' };
    }
    if (args.column_offset !== undefined && (args.line_offset ?? 1) < 0) {
      return {
        isError: true,
        output:
          'column_offset is only supported for forward reads. Use a positive line_offset or the forward Next Read arguments.',
      };
    }
    if (isDaemonFileUrl(args.path)) return this.attachmentExecution(args);
    const planTarget = await this.planService?.resolveFile(args.path, 'read');
    if (planTarget !== undefined) return this.localArtifactExecution(args, planTarget, true);
    const artifactTarget = this.localOutputTarget(args.path);
    if (artifactTarget !== undefined) return this.localArtifactExecution(args, artifactTarget, false);
    const resolutionLease = await acquireOrWhenReady(this.environment, ['fs']);
    try {
      const inspected = resolutionLease.environment;
      const expectedGeneration = pinnedGeneration(inspected);
      const view = new EnvironmentWorkspaceView(inspected, {
        workDir: this.workspaceCtx.workDir,
        additionalDirs: [...this.workspaceCtx.additionalDirs, ...this.skillCatalog.catalog.getSkillRoots()],
      });
      const env = { _serviceBrand: undefined, ...view.host, ready: Promise.resolve() };
      const workspace = this.workspaceConfig(view);
      const path = resolvePathAccessPath(args.path, {
        env,
        shellPathBridge: view.shellPathBridge,
        workspace,
        operation: 'read',
      });
      return {
        accesses: ToolAccesses.readFile(path),
        description: `Reading ${args.path}`,
        display: { kind: 'file_io', operation: 'read', path },
        approvalRule: literalRulePattern(this.name, path),
        matchesRule: (ruleArgs) =>
          matchesPathRuleSubject(ruleArgs, path, {
            cwd: workspace.workspaceDir,
            pathClass: env.pathClass,
            homeDir: env.homeDir,
          }),
        execute: async ({ signal }) => {
          const lease = await acquireOrWhenReady(this.environment, ['fs']);
          try {
            if (expectedGeneration !== undefined && lease.environment.identity.generation !== expectedGeneration) {
              return { isError: true, output: 'Environment changed before execution. Retry the tool call.' };
            }
            try {
              await assertRealPathWithinWorkspace(lease.environment.fs!, path, workspace, env.pathClass);
            } catch (error) {
              if (error instanceof PathSecurityError) return { isError: true, output: error.message };
              throw error;
            }
            const eventLog = this.resultTruncation.isWireJournalPath(path);
            const result = await this.execution(
              environmentFileSource(lease.environment.fs!, path),
              args,
              lease.environment.host,
              eventLog,
              signal,
            );
            return await withFileMemory(
              { ...result, spillExempt: true as const },
              args.path,
              this.gitMemory,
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

  private localOutputTarget(path: string): PlanFileTarget | undefined {
    if (this.hostFs === undefined || this.hostEnvironment === undefined || path.includes('\0')) return undefined;
    const environmentPath = this.hostEnvironment.pathClass === 'win32' ? win32Path : posixPath;
    if (!environmentPath.isAbsolute(path)) return undefined;
    const normalized = environmentPath.normalize(path);
    const taskOutput = this.session !== undefined && this.agent !== undefined && (
      isTaskOutputFilePath(normalized, environmentPath.join(this.session.sessionDir, 'agents', this.agent.agentId), environmentPath) ||
      (this.agent.agentId === 'main' && isTaskOutputFilePath(normalized, this.session.sessionDir, environmentPath))
    );
    if (!taskOutput && !this.resultTruncation.isSpillFilePath(normalized)) return undefined;
    return { fs: this.hostFs, path: normalized, environmentPath: { ...environmentPath, separator: environmentPath.sep, delimiter: environmentPath.delimiter }, pathClass: this.hostEnvironment.pathClass };
  }

  private localArtifactExecution(args: ReadInput, target: PlanFileTarget, planFile: boolean): ToolExecution {
    const { path } = target;
    return {
      accesses: ToolAccesses.readFile(path),
      description: `Reading ${args.path}`,
      display: { kind: 'file_io', operation: 'read', path },
      approvalRule: literalRulePattern(this.name, path),
      matchesRule: (ruleArgs) => matchesPathRuleSubject(ruleArgs, path, {
        cwd: target.environmentPath.dirname(path), pathClass: target.pathClass,
      }),
      execute: async () => {
        if (planFile && (await this.planService?.resolveFile(path, 'read'))?.path !== path) {
          return { isError: true, output: 'The active plan changed before execution. Retry the tool call.' };
        }
        return withFileMemory(
          { ...await this.execution(environmentFileSource(target.fs, path), args, undefined, false), spillExempt: true as const },
          args.path,
          this.gitMemory,
        );
      },
    };
  }

  private async attachmentExecution(args: ReadInput): Promise<ToolExecution> {
    const source = await attachmentFileSource(args.path, this.attachmentStore);
    return {
      accesses: ToolAccesses.readFile(source.localPath ?? args.path),
      description: `Reading ${args.path}`,
      display: { kind: 'file_io', operation: 'read', path: source.localPath ?? args.path },
      approvalRule: literalRulePattern(this.name, args.path),
      matchesRule: (ruleArgs) => matchesGlobRuleSubject(ruleArgs, args.path),
      execute: async ({ signal }) =>
        withFileMemory(
          {
            ...withAttachmentLocation(
              await this.execution(source, args, undefined, false, signal),
              source,
            ),
            spillExempt: true as const,
          },
          args.path,
          this.gitMemory,
        ),
    };
  }

  private async execution(
    source: FileReadSource,
    args: ReadInput,
    env: HostEnvironmentInfo | undefined,
    eventLog: boolean,
    signal?: AbortSignal,
  ): Promise<ExecutableToolResult> {
    try {
      signal?.throwIfAborted();
      let head: HostFileHead;
      try {
        head = await source.readHead(MEDIA_SNIFF_BYTES);
      } catch (error) {
        if (isHostFsNotFound(error) || isHostFsNotDirectory(error)) {
          return { isError: true, output: `"${args.path}" does not exist.` };
        }
        throw error;
      }
      const { stat, bytes: header } = head;
      if (!stat.isFile) {
        return { isError: true, output: `"${args.path}" is not a file.` };
      }

      const fileType = detectFileType(source.name, header);
      if (fileType.kind === 'image' || fileType.kind === 'video' || fileType.kind === 'document') {
        if (args.line_offset !== undefined || args.n_lines !== undefined) {
          return {
            isError: true,
            output: 'line_offset and n_lines apply only to text files.',
          };
        }
        const mediaCtx = this.mediaRead.getMediaReadContext();
        if (mediaCtx === undefined) {
          return {
            isError: true,
            output: 'Media reading is unavailable in the current runtime.',
          };
        }
        return await executeMediaRead(mediaCtx, args, source, env, header, signal);
      }
      if (args.region !== undefined || args.full_resolution === true) {
        return {
          isError: true,
          output: 'region and full_resolution apply only to image files.',
        };
      }

      const detection = detectTextEncoding(header);
      let readLines: () => AsyncIterable<string>;
      let detectedEncoding: UtfTextEncoding | undefined;
      let lossyDecoding = false;
      if (!detection.seemsBinary && detection.encoding !== 'utf-8') {
        if (stat.size > TRANSCODE_MAX_BYTES) {
          return {
            isError: true,
            output:
              `"${args.path}" is ${encodingDisplayName(detection.encoding)} text but too large to transcode ` +
              `(${String(stat.size)} bytes > ${String(TRANSCODE_MAX_BYTES)}). ` +
              'Convert it to UTF-8 first (e.g. with `iconv`).',
          };
        }
        const bytes = await source.readBytes();
        let decoded: string;
        try {
          decoded = new TextDecoder(detection.encoding, { fatal: true }).decode(bytes);
        } catch (error) {
          if (!isTextDecodeError(error)) throw error;
          decoded = new TextDecoder(detection.encoding, { fatal: false }).decode(bytes);
          lossyDecoding = true;
        }
        detectedEncoding = detection.encoding;
        const decodedContent = splitLinesKeepingTerminator(decoded);
        readLines = () => decodedLines(decodedContent);
      } else if (fileType.kind === 'unknown') {
        return {
          isError: true,
          output: notReadableFileOutput(args.path),
        };
      } else {
        readLines = () => source.readLines();
      }

      const limits = this.limits();
      const request: ReadRequest = {
        args,
        maxChars: Math.min(args.max_chars ?? limits.defaultMaxChars, limits.maxChars),
        tokenLimit: Math.ceil(limits.maxChars / 4),
        maxCharsLimit: limits.maxChars,
        detectedEncoding,
        lossyDecoding,
        eventLog,
      };
      const lineOffset = args.line_offset ?? 1;
      if (lineOffset >= 0) {
        return await this.readForward(readLines, request, forwardScanKey(source.name, stat));
      }
      const rereadsFile =
        detectedEncoding === undefined && (args.n_lines ?? Infinity) < -lineOffset;
      const result = await this.readTail(readLines, request);
      if (!result.isError && rereadsFile) {
        const currentStat = await source.stat();
        if (
          !currentStat.isFile ||
          currentStat.size !== stat.size ||
          currentStat.mtimeMs !== stat.mtimeMs ||
          currentStat.ino !== stat.ino
        ) {
          return {
            isError: true,
            output: 'File changed while reading its tail. Retry Read with the updated file.',
          };
        }
      }
      return result;
    } catch (error) {
      if (signal?.aborted) throw error;
      if (isTextDecodeError(error)) {
        return { isError: true, output: notUtf8DecodableFileOutput(args.path) };
      }
      return {
        isError: true,
        output: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async readForward(
    readLines: () => AsyncIterable<string>,
    request: ReadRequest,
    scanKey: string | undefined,
  ): Promise<ExecutableToolResult> {
    const { args, maxChars } = request;
    const lineOffset = args.line_offset ?? 1;
    const columnOffset = args.column_offset ?? 0;
    const requestedLines = args.n_lines ?? Infinity;
    const cached =
      scanKey !== undefined && this.forwardScan?.key === scanKey ? this.forwardScan : undefined;
    const flags: LineEndingFlags = cached?.flags ?? {
      hasCrLf: false,
      hasLf: false,
      hasLoneCr: false,
    };
    const selectedEntries: ReadLineEntry[] = [];
    let collectionClosed = false;
    let minimumChars = 0;
    const consider = (rawLine: string, currentLineNo: number): void => {
      if (collectionClosed || currentLineNo < lineOffset) return;
      if (selectedEntries.length >= requestedLines) {
        collectionClosed = true;
        return;
      }
      const rawContent = stripTrailingLf(rawLine);
      const lineChars =
        String(currentLineNo).length +
        1 +
        Math.max(
          0,
          rawContent.length -
            (rawContent.endsWith('\r') ? 1 : 0) -
            (currentLineNo === lineOffset ? columnOffset : 0),
        ) +
        (selectedEntries.length === 0 ? 0 : 1);
      if (minimumChars + lineChars > maxChars && selectedEntries.length > 0) {
        collectionClosed = true;
        return;
      }
      selectedEntries.push({
        lineNo: currentLineNo,
        rawContent,
      });
      minimumChars += lineChars;
      if (selectedEntries.length >= requestedLines || minimumChars >= maxChars) {
        collectionClosed = true;
      }
    };

    let totalLines: number;
    if (cached !== undefined) {
      const lines = cached.lines;
      totalLines = lines.length;
      for (let index = Math.max(1, lineOffset) - 1; index < totalLines; index += 1) {
        consider(lines[index]!, index + 1);
        if (collectionClosed) break;
      }
    } else {
      const collected: string[] | undefined = scanKey !== undefined ? [] : undefined;
      let currentLineNo = 0;
      for await (const rawLine of readLines()) {
        if (containsNulByte(rawLine)) {
          return { isError: true, output: notReadableFileOutput(args.path) };
        }
        currentLineNo += 1;
        updateLineEndingFlags(flags, rawLine);
        collected?.push(rawLine);
        consider(rawLine, currentLineNo);
      }
      totalLines = currentLineNo;
      if (collected !== undefined && scanKey !== undefined) {
        this.forwardScan = { key: scanKey, lines: collected, flags };
      }
    }
    const lineEndingStyle = lineEndingStyleFromFlags(flags);
    const renderedLines = selectedEntries.map((entry) => renderLine(entry, lineEndingStyle));
    const firstLine = renderedLines[0];
    if (columnOffset > 0) {
      const prefix = `${String(lineOffset)}\t`;
      const text = firstLine?.slice(prefix.length);
      if (text === undefined || columnOffset > text.length) {
        return {
          isError: true,
          output: `column_offset=${String(columnOffset)} is past the end of the starting line ${String(lineOffset)}. Read the line from column 0 to inspect its current contents.`,
        };
      }
      if (splitsSurrogatePair(text, columnOffset)) {
        return {
          isError: true,
          output: `column_offset=${String(columnOffset)} splits a Unicode character in line ${String(lineOffset)}. Use a character boundary or the Next Read arguments.`,
        };
      }
      renderedLines[0] = prefix + text.slice(columnOffset);
    }
    return this.finishPage({
      request,
      renderedLines,
      startLine: lineOffset,
      rangeStart: lineOffset,
      rangeEnd: Math.min(totalLines, lineOffset + requestedLines - 1),
      totalLines,
      fromTail: false,
      lineEndingStyle,
    });
  }

  private finishPage(page: ReadPage): ExecutableToolResult {
    const { args, maxChars, tokenLimit, maxCharsLimit, eventLog, detectedEncoding, lossyDecoding } =
      page.request;
    let first = 0;
    let end = page.renderedLines.length;
    let contentChars = page.renderedLines.reduce((sum, line) => sum + line.length + 1, -1);
    const lineCounts = page.renderedLines.map(countTokenChars);
    let contentAscii = lineCounts.reduce((sum, counts) => sum + counts.ascii, 0);
    let contentNonAscii = lineCounts.reduce((sum, counts) => sum + counts.nonAscii, 0);
    const firstColumn = page.fromTail ? 0 : (args.column_offset ?? 0);
    const firstPrefix = `${String(page.startLine)}\t`;
    const firstText = page.renderedLines[0]?.slice(firstPrefix.length) ?? '';
    let fragmentEnd: number | undefined;

    while (true) {
      const count = end - first;
      const startLine = page.startLine + first;
      const endLine = page.startLine + end - 1;
      const lineIncomplete = fragmentEnd !== undefined;
      const complete =
        page.rangeStart > page.rangeEnd ||
        (count > 0 &&
          startLine === page.rangeStart &&
          endLine === page.rangeEnd &&
          !lineIncomplete);
      const summary = [
        count > 0
          ? `${String(count)} ${count === 1 ? 'line' : 'lines'} read from file starting from line ${String(startLine)}.`
          : 'No lines read from file.',
        `Total lines in file: ${String(page.totalLines)}.`,
        complete ? 'Requested range complete.' : 'Character limit reached.',
        `Effective max_chars: ${String(maxChars)}.`,
      ];
      if (
        !lineIncomplete &&
        ((count > 0 && endLine === page.totalLines) || page.rangeStart > page.totalLines)
      ) {
        summary.push('End of file reached.');
      }
      const notices: string[] = [];
      if (count > 0 && !page.fromTail && (firstColumn > 0 || fragmentEnd !== undefined)) {
        notices.push(
          `Line ${String(startLine)} fragment: columns [${String(firstColumn)}, ${String(firstColumn + (fragmentEnd ?? firstText.length))}) of ${String(firstColumn + firstText.length)}. ${lineIncomplete ? 'Line continues.' : 'Line complete.'}`,
        );
      }
      if (args.max_chars !== undefined && args.max_chars > maxCharsLimit) {
        notices.push(
          `Requested max_chars=${String(args.max_chars)} was capped at the configured maximum ${String(maxCharsLimit)}.`,
        );
      }
      if (!complete && (count > 0 || page.fromTail)) {
        const nextStart = page.fromTail
          ? page.rangeStart
          : lineIncomplete
            ? startLine
            : endLine + 1;
        const nextEnd = page.fromTail && count > 0 ? startLine - 1 : page.rangeEnd;
        const next = {
          path: args.path,
          line_offset: nextStart,
          column_offset: fragmentEnd !== undefined ? firstColumn + fragmentEnd : undefined,
          n_lines:
            page.fromTail || args.n_lines !== undefined ? nextEnd - nextStart + 1 : undefined,
          max_chars: maxChars,
        };
        notices.push(`Next Read: ${JSON.stringify(next)}`);
        if (count > 0) {
          notices.push(
            'If the answer may be further on, continue with Next Read or find the section with Grep instead of answering from this page alone.',
          );
        }
      }
      if (eventLog) {
        notices.push(
          'Kimi Code agent event log: read one record at a time (n_lines=1); follow Next Read for the rest of a longer record or extract fields with Bash.',
        );
      }
      if (page.lineEndingStyle === 'mixed') {
        notices.push(
          'Mixed or lone carriage-return line endings are shown as \\r. Use exact \\r\\n or \\r escapes in Edit.old_string for those lines.',
        );
      }
      if (detectedEncoding !== undefined) {
        notices.push(
          `Detected file encoding: ${encodingDisplayName(detectedEncoding)}; content transcoded to UTF-8 for display. Edit and Write expect UTF-8 — convert the file's encoding first (e.g. \`iconv\` via Bash).`,
        );
      }
      if (lossyDecoding) {
        notices.push(
          'Lossy UTF-16 decoding: malformed sequences were replaced with U+FFFD. The decoded text may differ from the original file.',
        );
      }
      const wholeFile =
        complete &&
        count > 0 &&
        firstColumn === 0 &&
        startLine === 1 &&
        endLine === page.totalLines;
      const note = `<system>${[...summary, ...notices].join(' ')}</system>`;
      void wholeFile;
      const renderedChars =
        count === 0
          ? renderToolResultForModel({ output: '', note }).reduce(
              (sum, part) => sum + (part.type === 'text' ? part.text.length : 0),
              0,
            )
          : contentChars + (note === undefined ? 0 : 1 + note.length);
      const noteCounts = note === undefined ? undefined : countTokenChars(note);
      const overTokens =
        count === 0
          ? 0
          : tokensForCharCounts({
              ascii:
                contentAscii + count - 1 + (noteCounts === undefined ? 0 : 1 + noteCounts.ascii),
              nonAscii: contentNonAscii + (noteCounts?.nonAscii ?? 0),
            }) - tokenLimit;
      if (
        renderedChars <= maxChars &&
        overTokens > 0 &&
        count > 1 &&
        firstColumn === 0 &&
        (args.n_lines !== undefined || page.fromTail)
      ) {
        return rangeTooLarge(page, lineCounts, tokenLimit);
      }
      if (renderedChars <= maxChars && overTokens <= 0 && (complete || count > 0)) {
        return {
          output:
            fragmentEnd !== undefined
              ? firstPrefix + firstText.slice(0, fragmentEnd)
              : page.renderedLines.slice(first, end).join('\n'),
          note,
          truncated: complete ? undefined : true,
        };
      }
      if (count === 1 && !page.fromTail) {
        const previousEnd = fragmentEnd ?? firstText.length;
        fragmentEnd = Math.min(previousEnd - 1, previousEnd - (renderedChars - maxChars));
        if (overTokens > 0)
          fragmentEnd = Math.min(fragmentEnd, cutForTokens(firstText, previousEnd, overTokens));
        if (splitsSurrogatePair(firstText, fragmentEnd)) fragmentEnd -= 1;
        if (fragmentEnd <= 0) {
          return {
            isError: true,
            output: `max_chars=${String(maxChars)} is too small for file text and the Read status. Increase max_chars.`,
          };
        }
        contentChars = firstPrefix.length + fragmentEnd;
        ({ ascii: contentAscii, nonAscii: contentNonAscii } = countTokenChars(
          firstPrefix + firstText.slice(0, fragmentEnd),
        ));
        continue;
      }
      if (count === 0) {
        if (!complete) {
          const recovery: ExecutableToolResult = {
            isError: true,
            output: 'No complete line fits. Continue with the forward Next Read.',
            note,
            truncated: true,
          };
          const recoveryChars = renderToolResultForModel(recovery).reduce(
            (sum, part) => sum + (part.type === 'text' ? part.text.length : 0),
            0,
          );
          if (recoveryChars <= maxChars) return recovery;
        }
        return {
          isError: true,
          output: `max_chars=${String(maxChars)} is too small for the Read status. Increase max_chars.`,
        };
      }
      let remainingTokens = renderedChars <= maxChars && overTokens > 0 ? overTokens : 0;
      do {
        const dropped = page.fromTail ? first++ : --end;
        const counts = lineCounts[dropped]!;
        contentChars -= page.renderedLines[dropped]!.length + 1;
        contentAscii -= counts.ascii;
        contentNonAscii -= counts.nonAscii;
        remainingTokens -= counts.nonAscii + (counts.ascii + 1) / 4;
      } while (remainingTokens > 0 && end - first > (page.fromTail ? 0 : 1));
    }
  }

  private async readTail(
    readLines: () => AsyncIterable<string>,
    request: ReadRequest,
  ): Promise<ExecutableToolResult> {
    const { args, maxChars } = request;
    const lineOffset = args.line_offset ?? 1;
    const requestedLines = args.n_lines ?? Infinity;
    const tailCount = -lineOffset;
    const singlePass = requestedLines >= tailCount;
    let entries: (ReadTailEntry | undefined)[] = [];
    let first = 0;
    let chars = 0;
    const retainLine = (rawLine: string, lineNo: number): void => {
      const rawContent = stripTrailingLf(rawLine);
      const minChars =
        String(lineNo).length + 2 + rawContent.length - (rawContent.endsWith('\r') ? 1 : 0);
      entries.push({ lineNo, rawContent, minChars });
      chars += minChars;
      while (
        first < entries.length &&
        (chars - 1 > maxChars || entries.length - first > tailCount)
      ) {
        chars -= entries[first]!.minChars;
        entries[first++] = undefined;
      }
      if (first > 1024 && first >= entries.length / 2) {
        entries = entries.slice(first);
        first = 0;
      }
    };
    const flags: LineEndingFlags = { hasCrLf: false, hasLf: false, hasLoneCr: false };
    let totalLines = 0;
    for await (const rawLine of readLines()) {
      if (containsNulByte(rawLine)) {
        return { isError: true, output: notReadableFileOutput(args.path) };
      }
      totalLines += 1;
      updateLineEndingFlags(flags, rawLine);
      if (singlePass) retainLine(rawLine, totalLines);
    }

    const rangeStart = Math.max(1, totalLines + lineOffset + 1);
    const rangeEnd = Math.min(totalLines, rangeStart + requestedLines - 1);
    const lineEndingStyle = lineEndingStyleFromFlags(flags);
    if (!singlePass) {
      let currentLine = 0;
      for await (const rawLine of readLines()) {
        currentLine += 1;
        if (currentLine > rangeEnd) break;
        if (currentLine < rangeStart) continue;
        if (containsNulByte(rawLine)) {
          return { isError: true, output: notReadableFileOutput(args.path) };
        }
        retainLine(rawLine, currentLine);
      }
      if (currentLine < rangeEnd || currentLine > totalLines) {
        return {
          isError: true,
          output: 'File changed while reading its tail. Retry Read with the updated file.',
        };
      }
    }
    const selected = entries.slice(first).map((entry) => renderLine(entry!, lineEndingStyle));
    return this.finishPage({
      request,
      renderedLines: selected,
      startLine: rangeEnd - selected.length + 1,
      rangeStart,
      rangeEnd,
      totalLines,
      fromTail: true,
      lineEndingStyle,
    });
  }
}

registerAgentToolService(IReadTool, ReadTool, {
  name: 'Read',
  domain: 'os/backends',
});
