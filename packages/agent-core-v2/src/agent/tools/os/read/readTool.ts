import * as posixPath from 'node:path/posix';
import * as win32Path from 'node:path/win32';

import { IHostEnvironment } from '#/os/interface/hostEnvironment';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { isTaskOutputFilePath } from '#/features/task/agent/persist';
import { type HostFileHead, IHostFileSystem } from '#/os/interface/hostFileSystem';
import { isHostFsNotDirectory, isHostFsNotFound } from '#/os/interface/hostFsErrors';
import { acquireOrWhenReady, IAgentEnvironmentService, pinnedGeneration, withPinnedGenerationFs } from '#/agent/environmentBinding/agentEnvironment';
import { ISessionMediaStore } from '#/features/media/sessionMediaStore';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentPlanService, type PlanFileTarget } from '#/features/plan/plan';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { isDaemonFileUrl } from '#/features/media/mediaRef';
import { attachmentFileSource, environmentFileSource, withAttachmentLocation, type FileReadSource } from '#/agent/tools/fileReadSource';
import { toolWorkspaceView } from '#/agent/tools/toolWorkspace';
import { EnvironmentWorkspaceView } from '#/environment/environmentWorkspaceView';
import { unwrapErrorCause } from '#/_base/errors/errors';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { IConfigService } from '#/app/config/config';
import { renderToolResultForModel } from '#/agent/contextMemory/toolResultRender';
import {
  addCharCounts,
  countTokenChars,
  EMPTY_CHAR_WEIGHTS,
  tokensForCharCounts,
  type CharWeights,
} from '@moonshot-ai/core/llm/context-usage';
import { textToolContent } from '@moonshot-ai/core/tool/tool-executor';
import { unboundedResult, type ToolResultLimiter } from '@moonshot-ai/core/tool/result-limit';
import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import type { AgentToolContext, AgentToolFields } from '#/agent/toolExecutor/toolExecutor';
import {
  failedToolReturn,
  syntheticToolFailure,
  type AgentToolPrepared,
  type AgentToolResultFields,
} from '#/agent/toolExecutor/toolPrepared';
import { ToolAccesses } from '#/tool/toolContract';
import type { AgentToolResultData } from '#/agent/toolExecutor/toolResult';
import {
  type WorkspaceConfig,
} from '#/tool/path-access';
import { MEDIA_SNIFF_BYTES, detectFileType } from '#/features/media/file-type';
import { toInputJsonSchema } from '#/tool/input-schema';
import { literalRulePattern, matchesGlobRuleSubject, matchesPathRuleSubject } from '#/tool/rule-match';
import { resolveRuledPath } from '#/agent/tools/ruledPath';
import { IAgentPermissionRulesService } from '#/agent/permissionRules/permissionRules';
import { makeCarriageReturnsVisible, splitLinesKeepingTerminator, type LineEndingStyle } from '#/_base/text/line-endings';
import { detectTextEncoding, type UtfTextEncoding } from '#/_base/text/encoding';
import { renderPrompt } from '#/_base/utils/render-prompt';
import {
  DEFAULT_MAX_CHARS,
  DEFAULT_N_LINES,
  IReadTool,
  READ_TOOL_NAME,
  ReadInputSchema,
  TRANSCODE_MAX_BYTES,
  type ReadInput,
} from './read';
import { resolveReadLimits } from './configSection';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { isWireJournalPath } from '#/wire/record';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { MAX_MEDIA_MEGABYTES, READ_MEDIA_FILE_TOOL_NAME } from '#/features/media/tools/read-media-file/read-media-file';
import { readMediaFileContent } from '#/features/media/tools/read-media-file/readMediaFileTool';
import { IAgentReadMediaModeService } from '#/features/media/readMediaMode';
import { MERGED_READ_PARAMETERS } from './mergedDefinition';
import readMergedDescriptionTemplate from './read-merged.md?raw';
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
  readonly mediaMerged: boolean;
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

function stripTrailingLf(line: string): string {
  return line.endsWith('\n') ? line.slice(0, -1) : line;
}

function splitsSurrogatePair(text: string, offset: number): boolean {
  const previous = text.charCodeAt(offset - 1);
  const next = text.charCodeAt(offset);
  return previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
}

function cutForTokens(text: string, end: number, overflow: number): number {
  let index = end;
  let removed = 0;
  while (index > 0 && removed < overflow) {
    const code = text.codePointAt(index - 1)!;
    index -= code >= 0xdc00 && code <= 0xdfff && index > 1 ? 2 : 1;
    removed += code <= 127 ? 0.25 : 1;
  }
  return index;
}

const RANGE_STATUS_TOKENS = 256;
const NEWLINE_CHAR_WEIGHTS: CharWeights = { ...EMPTY_CHAR_WEIGHTS, asciiWord: 1 };
const PAGE_TOKEN_WEIGHTS: CharWeights = { asciiWord: 0.25, asciiPunct: 0.25, cjkIdeo: 1, fullPunct: 1, other: 1 };

function subtractCharCounts(a: CharWeights, b: CharWeights): CharWeights {
  return {
    asciiWord: a.asciiWord - b.asciiWord,
    asciiPunct: a.asciiPunct - b.asciiPunct,
    cjkIdeo: a.cjkIdeo - b.cjkIdeo,
    fullPunct: a.fullPunct - b.fullPunct,
    other: a.other - b.other,
  };
}

function approximateTokenCount(counts: CharWeights): number {
  return (
    counts.asciiWord * PAGE_TOKEN_WEIGHTS.asciiWord +
    counts.asciiPunct * PAGE_TOKEN_WEIGHTS.asciiPunct +
    counts.cjkIdeo * PAGE_TOKEN_WEIGHTS.cjkIdeo +
    counts.fullPunct * PAGE_TOKEN_WEIGHTS.fullPunct +
    counts.other * PAGE_TOKEN_WEIGHTS.other
  );
}

function rangeTooLarge(page: ReadPage, lineCounts: readonly CharWeights[], tokenLimit: number): AgentToolResultData {
  const indexes = page.renderedLines.map((_, index) => index);
  if (page.fromTail) indexes.reverse();
  let total: CharWeights = EMPTY_CHAR_WEIGHTS;
  let fit = 0;
  for (const index of indexes) {
    const counts = lineCounts[index]!;
    total = addCharCounts(total, counts);
    if (fit > 0) total = addCharCounts(total, NEWLINE_CHAR_WEIGHTS);
    if (tokensForCharCounts(total, PAGE_TOKEN_WEIGHTS) > tokenLimit - RANGE_STATUS_TOKENS) break;
    fit += 1;
  }
  const lines = Math.max(1, fit);
  const suggestion = {
    path: page.request.args.path,
    line_offset: page.fromTail ? page.rangeEnd - lines + 1 : page.rangeStart,
    n_lines: lines,
    ...(page.request.args.max_chars === undefined ? {} : { max_chars: page.request.maxChars }),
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

const READ_PARAMETERS: Record<string, unknown> = toInputJsonSchema(ReadInputSchema);

function notReadableFileOutput(path: string, mediaMerged: boolean): string {
  return mediaMerged
    ? `"${path}" is not a supported text, image, or video file.`
    : `"${path}" is not readable as UTF-8 text. Only text files can be read.`;
}

function notUtf8DecodableFileOutput(path: string): string {
  return (
    `"${path}" is not valid UTF-8 or UTF-16 text. ` +
    'Only UTF-8 and UTF-16 text files can be read; ' +
    'for other encodings (e.g. GBK), convert the file to UTF-8 first (e.g. with `iconv`).'
  );
}

export type ReadPrepared = AgentToolPrepared & (
  | { readonly readKind: 'attachment'; readonly source: FileReadSource }
  | { readonly readKind: 'plan'; readonly target: PlanFileTarget }
  | { readonly readKind: 'artifact'; readonly target: PlanFileTarget }
  | { readonly readKind: 'file'; readonly path: string; readonly expectedGeneration: string | undefined }
);

function readToolReturn(
  ctx: { set(fields: Partial<AgentToolResultFields>): void },
  result: AgentToolResultData,
): ToolReturn {
  ctx.set({
    ...(result.note === undefined ? {} : { note: result.note }),
    ...(result.truncated === undefined ? {} : { truncated: result.truncated }),
  });
  if (result.isError === true) {
    return failedToolReturn(typeof result.output === 'string' ? result.output : '');
  }
  return { content: typeof result.output === 'string' ? textToolContent(result.output) : result.output };
}

function readDisplay(displayPath: string, path: string): Pick<AgentToolPrepared, 'accesses' | 'description' | 'display'> {
  return {
    accesses: ToolAccesses.readFile(path),
    description: `Reading ${displayPath}`,
    display: { kind: 'file_io', operation: 'read', path },
  };
}

export class ReadTool implements IReadTool {
  declare readonly _serviceBrand: undefined;
  readonly name = READ_TOOL_NAME;
  readonly resultLimiter: ToolResultLimiter = unboundedResult;
  get descriptionVariables() {
    const limits = resolveReadLimits(this.config);
    return {
      DEFAULT_N_LINES,
      DEFAULT_MAX_CHARS: limits.defaultMaxChars,
      MAX_CHARS: limits.maxChars,
      MAX_MEDIA_MEGABYTES,
    };
  }
  get description(): string {
    const template = this.mediaMerged() ? readMergedDescriptionTemplate : readDescriptionTemplate;
    return renderPrompt(template, this.descriptionVariables);
  }
  get parameters(): Record<string, unknown> {
    return this.mediaMerged() ? MERGED_READ_PARAMETERS : READ_PARAMETERS;
  }
  constructor(
    @IAgentEnvironmentService private readonly environment: IAgentEnvironmentService,
    @ISessionWorkspaceContext private readonly workspaceCtx: ISessionWorkspaceContext,
    @ISessionSkillCatalog private readonly skillCatalog: ISessionSkillCatalog,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IConfigService private readonly config: IConfigService,
    @IAgentLoopService private readonly profile: IAgentLoopService,
    @IAgentToolPolicyService private readonly toolPolicy: IAgentToolPolicyService,
    @IAgentToolRegistryService private readonly toolRegistry: IAgentToolRegistryService,
    @ISessionMediaStore private readonly attachmentStore?: ISessionMediaStore,
    @IAgentPlanService private readonly planService?: IAgentPlanService,
    @IHostFileSystem private readonly hostFs?: IHostFileSystem,
    @IHostEnvironment private readonly hostEnvironment?: IHostEnvironment,
    @ISessionContext private readonly session?: ISessionContext,
    @IAgentScopeContext private readonly agent?: IAgentScopeContext,
    @ITelemetryService private readonly telemetry?: ITelemetryService,
    @IAgentReadMediaModeService private readonly readMediaMode?: IAgentReadMediaModeService,
    @IAgentPermissionRulesService private readonly permissionRules?: IAgentPermissionRulesService,
  ) {}

  private mediaMerged(): boolean {
    return this.readMediaMode?.merged() === true;
  }

  private workspaceConfig(view: EnvironmentWorkspaceView): WorkspaceConfig {
    return { workspaceDir: view.workDir, additionalDirs: view.additionalDirs };
  }

  async prepare({ args }: ToolPrepareContext<ReadInput>): Promise<ToolPreparation<ReadPrepared>> {
    if (args.column_offset !== undefined && (args.line_offset ?? 1) < 0) {
      return syntheticToolFailure(
        'column_offset is only supported for forward reads. Use a positive line_offset or the forward Next Read arguments.',
        {
          approvalRule: this.name,
          readKind: 'file',
          path: args.path,
          expectedGeneration: undefined,
        },
      );
    }
    if (isDaemonFileUrl(args.path)) {
      const source = await attachmentFileSource(args.path, this.attachmentStore);
      return {
        type: 'execute',
        prepared: {
          accesses: ToolAccesses.readFile(source.localPath ?? args.path),
          description: `Reading ${args.path}`,
          display: { kind: 'file_io', operation: 'read', path: source.localPath ?? args.path },
          approvalRule: literalRulePattern(this.name, args.path),
          matchesRule: (ruleArgs, decision) => matchesGlobRuleSubject(ruleArgs, args.path, decision),
          readKind: 'attachment',
          source,
        },
      };
    }
    const planTarget = await this.planService?.resolveFile(args.path, 'read');
    if (planTarget !== undefined) return this.localArtifactPreparation(args, planTarget, true);
    const artifactTarget = this.localOutputTarget(args.path);
    if (artifactTarget !== undefined) return this.localArtifactPreparation(args, artifactTarget, false);
    const resolutionLease = await acquireOrWhenReady(this.environment, ['fs']);
    try {
      const inspected = resolutionLease.environment;
      const expectedGeneration = pinnedGeneration(inspected);
      const view = toolWorkspaceView(inspected, this.workspaceCtx, this.skillCatalog);
      const { path, permission } = await resolveRuledPath(this.name, args.path, 'read', inspected, view, this.permissionRules);
      return {
        type: 'execute',
        prepared: {
          ...readDisplay(args.path, path),
          ...permission,
          readKind: 'file',
          path,
          expectedGeneration,
        },
      };
    } finally {
      resolutionLease.dispose();
    }
  }

  async execute(
    ctx: ToolExecuteContext<ReadInput, AgentToolContext, AgentToolFields, ReadPrepared>,
  ): Promise<ToolReturn> {
    const { args, prepared, signal } = ctx;
    if (prepared.readKind === 'attachment') {
      const result = await this.readSource(ctx, prepared.source, args, false, signal);
      return withAttachmentLocation(result, prepared.source);
    }
    if (prepared.readKind === 'plan') {
      const { target } = prepared;
      if ((await this.planService?.resolveFile(target.path, 'read'))?.path !== target.path) {
        return failedToolReturn('The active plan changed before execution. Retry the tool call.');
      }
      return this.readSource(ctx, environmentFileSource(target.fs, target.path), args, false);
    }
    if (prepared.readKind === 'artifact') {
      const { target } = prepared;
      return this.readSource(ctx, environmentFileSource(target.fs, target.path), args, false);
    }
    const { path, expectedGeneration } = prepared;
    const result = await withPinnedGenerationFs(this.environment, expectedGeneration, (fs) => {
      const eventLog = isWireJournalPath(path, this.bootstrap.sessionsDir);
      return this.readSource(ctx, environmentFileSource(fs, path), args, eventLog, signal);
    });
    return 'isError' in result ? failedToolReturn(result.output) : result;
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
    if (!taskOutput) return undefined;
    return { fs: this.hostFs, path: normalized, environmentPath: { ...environmentPath, separator: environmentPath.sep, delimiter: environmentPath.delimiter }, pathClass: this.hostEnvironment.pathClass };
  }

  private localArtifactPreparation(
    args: ReadInput,
    target: PlanFileTarget,
    planFile: boolean,
  ): ToolPreparation<ReadPrepared> {
    const { path } = target;
    return {
      type: 'execute',
      prepared: {
        ...readDisplay(args.path, path),
        approvalRule: literalRulePattern(this.name, path),
        matchesRule: (ruleArgs, decision) => matchesPathRuleSubject(ruleArgs, path, {
          cwd: target.environmentPath.dirname(path),
          pathClass: target.pathClass,
        }, decision),
        readKind: planFile ? 'plan' : 'artifact',
        target,
      },
    };
  }

  private async readSource(
    ctx: { set(fields: Partial<AgentToolResultFields>): void },
    source: FileReadSource,
    args: ReadInput,
    eventLog: boolean,
    signal?: AbortSignal,
  ): Promise<ToolReturn> {
    try {
      let head: HostFileHead;
      try {
        head = await source.readHead(MEDIA_SNIFF_BYTES);
      } catch (error) {
        if (isHostFsNotFound(error) || isHostFsNotDirectory(error)) {
          return failedToolReturn(`"${args.path}" does not exist.`);
        }
        throw error;
      }
      const { stat, bytes: header } = head;
      if (!stat.isFile) {
        return failedToolReturn(`"${args.path}" is not a file.`);
      }

      const merged = this.mediaMerged();
      const fileType = detectFileType(source.name, header, merged ? 'media' : 'text');
      if (fileType.kind === 'image' || fileType.kind === 'video') {
        const kind = fileType.kind;
        const article = kind === 'image' ? 'an' : 'a';
        const capabilities = this.profile.getModelCapabilities();
        const supported = kind === 'image' ? capabilities?.image_in === true : capabilities?.video_in === true;
        if (!supported) {
          return failedToolReturn(
            `"${args.path}" is ${article} ${kind} file. The current model does not support ${kind} input (missing ${kind}_in capability), so this agent cannot view it. Only text files can be read.`,
          );
        }
        if (merged && this.attachmentStore !== undefined) {
          return await readMediaFileContent(ctx, args, source, this.attachmentStore, {
            telemetry: this.telemetry,
            signal,
          });
        }
        const mediaToolAvailable =
          this.toolRegistry.resolve(READ_MEDIA_FILE_TOOL_NAME) !== undefined &&
          this.toolPolicy.isToolActive(READ_MEDIA_FILE_TOOL_NAME);
        return failedToolReturn(
          mediaToolAvailable
            ? `"${args.path}" is ${article} ${kind} file. Only text files can be read; use ReadMediaFile for image and video files.`
            : `"${args.path}" is ${article} ${kind} file. Only text files can be read.`,
        );
      }

      const detection = detectTextEncoding(header);
      let readLines: () => AsyncIterable<string>;
      let detectedEncoding: UtfTextEncoding | undefined;
      let lossyDecoding = false;
      if (!detection.seemsBinary && detection.encoding !== 'utf-8') {
        if (stat.size > TRANSCODE_MAX_BYTES) {
          return failedToolReturn(
            `"${args.path}" is ${encodingDisplayName(detection.encoding)} text but too large to transcode ` +
              `(${String(stat.size)} bytes > ${String(TRANSCODE_MAX_BYTES)}). ` +
              'Convert it to UTF-8 first (e.g. with `iconv`).',
          );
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
        return failedToolReturn(notReadableFileOutput(args.path, merged));
      } else {
        readLines = () => source.readLines();
      }

      const limits = resolveReadLimits(this.config);
      const request: ReadRequest = {
        args,
        maxChars: Math.min(args.max_chars ?? limits.defaultMaxChars, limits.maxChars),
        tokenLimit: Math.ceil(limits.maxChars / 4),
        maxCharsLimit: limits.maxChars,
        detectedEncoding,
        lossyDecoding,
        eventLog,
        mediaMerged: merged,
      };
      const lineOffset = args.line_offset ?? 1;
      if (lineOffset >= 0) return readToolReturn(ctx, await this.readForward(readLines(), request));
      const rereadsFile = detectedEncoding === undefined && (args.n_lines ?? Infinity) < -lineOffset;
      const result = await this.readTail(readLines, request);
      if (!result.isError && rereadsFile) {
        const currentStat = await source.stat();
        if (!currentStat.isFile || currentStat.size !== stat.size ||
          currentStat.mtimeMs !== stat.mtimeMs || currentStat.ino !== stat.ino) {
          return failedToolReturn('File changed while reading its tail. Retry Read with the updated file.');
        }
      }
      return readToolReturn(ctx, result);
    } catch (error) {
      if (signal?.aborted) throw error;
      if (isTextDecodeError(error)) {
        return failedToolReturn(notUtf8DecodableFileOutput(args.path));
      }
      return failedToolReturn(error instanceof Error ? error.message : String(error));
    }
  }

  private async readForward(
    lines: AsyncIterable<string>,
    request: ReadRequest,
  ): Promise<AgentToolResultData> {
    const { args, maxChars } = request;
    const lineOffset = args.line_offset ?? 1;
    const columnOffset = args.column_offset ?? 0;
    const requestedLines =
      args.n_lines ?? (maxChars > DEFAULT_MAX_CHARS ? Infinity : DEFAULT_N_LINES);
    const selectedEntries: ReadLineEntry[] = [];
    const flags: LineEndingFlags = { hasCrLf: false, hasLf: false, hasLoneCr: false };
    let currentLineNo = 0;
    let collectionClosed = false;
    let minimumChars = 0;

    for await (const rawLine of lines) {
      if (containsNulByte(rawLine)) {
        return { isError: true, output: notReadableFileOutput(args.path, request.mediaMerged) };
      }
      currentLineNo += 1;
      updateLineEndingFlags(flags, rawLine);
      if (collectionClosed) continue;
      if (currentLineNo < lineOffset) continue;
      if (selectedEntries.length >= requestedLines) {
        collectionClosed = true;
        continue;
      }
      const rawContent = stripTrailingLf(rawLine);
      const lineChars = String(currentLineNo).length + 1 + Math.max(
        0,
        rawContent.length - (rawContent.endsWith('\r') ? 1 : 0) -
          (currentLineNo === lineOffset ? columnOffset : 0),
      ) + (selectedEntries.length === 0 ? 0 : 1);
      if (minimumChars + lineChars > maxChars && selectedEntries.length > 0) {
        collectionClosed = true;
        continue;
      }
      selectedEntries.push({
        lineNo: currentLineNo,
        rawContent,
      });
      minimumChars += lineChars;
      if (selectedEntries.length >= requestedLines || minimumChars >= maxChars) {
        collectionClosed = true;
      }
    }

    const lineEndingStyle = lineEndingStyleFromFlags(flags);
    const renderedLines = selectedEntries.map((entry) => renderLine(entry, lineEndingStyle));
    const firstLine = renderedLines[0];
    if (columnOffset > 0) {
      const prefix = `${String(lineOffset)}\t`;
      const text = firstLine?.slice(prefix.length);
      if (text === undefined || columnOffset > text.length) {
        return { isError: true, output: `column_offset=${String(columnOffset)} is past the end of the starting line ${String(lineOffset)}. Read the line from column 0 to inspect its current contents.` };
      }
      if (splitsSurrogatePair(text, columnOffset)) {
        return { isError: true, output: `column_offset=${String(columnOffset)} splits a Unicode character in line ${String(lineOffset)}. Use a character boundary or the Next Read arguments.` };
      }
      renderedLines[0] = prefix + text.slice(columnOffset);
    }
    return this.finishPage({
      request,
      renderedLines,
      startLine: lineOffset,
      rangeStart: lineOffset,
      rangeEnd: Math.min(currentLineNo, lineOffset + requestedLines - 1),
      totalLines: currentLineNo,
      fromTail: false,
      lineEndingStyle,
    });
  }

  private finishPage(page: ReadPage): AgentToolResultData {
    const { args, maxChars, tokenLimit, maxCharsLimit, eventLog, detectedEncoding, lossyDecoding } = page.request;
    let first = 0;
    let end = page.renderedLines.length;
    let contentChars = page.renderedLines.reduce((sum, line) => sum + line.length + 1, -1);
    const lineCounts = page.renderedLines.map(countTokenChars);
    let contentCounts = lineCounts.reduce<CharWeights>(addCharCounts, EMPTY_CHAR_WEIGHTS);
    const firstColumn = page.fromTail ? 0 : args.column_offset ?? 0;
    const firstPrefix = `${String(page.startLine)}\t`;
    const firstText = page.renderedLines[0]?.slice(firstPrefix.length) ?? '';
    let fragmentEnd: number | undefined;

    while (true) {
      const count = end - first;
      const startLine = page.startLine + first;
      const endLine = page.startLine + end - 1;
      const lineIncomplete = fragmentEnd !== undefined;
      const rangeComplete = page.rangeStart > page.rangeEnd ||
        (count > 0 && startLine === page.rangeStart && endLine === page.rangeEnd && !lineIncomplete);
      const defaultLineLimitReached =
        args.n_lines === undefined &&
        maxChars <= DEFAULT_MAX_CHARS &&
        !page.fromTail &&
        rangeComplete &&
        count > 0 &&
        endLine < page.totalLines;
      const complete = rangeComplete && !defaultLineLimitReached;
      const summary = [
        count > 0
          ? `${String(count)} ${count === 1 ? 'line' : 'lines'} read from file starting from line ${String(startLine)}.`
          : 'No lines read from file.',
        `Total lines in file: ${String(page.totalLines)}.`,
        complete
          ? 'Requested range complete.'
          : defaultLineLimitReached
            ? 'Default line limit reached.'
            : 'Character limit reached.',
        `Effective max_chars: ${String(maxChars)}.`,
      ];
      if (!lineIncomplete && ((count > 0 && endLine === page.totalLines) || page.rangeStart > page.totalLines)) {
        summary.push('End of file reached.');
      }
      const notices: string[] = [];
      if (count > 0 && !page.fromTail && (firstColumn > 0 || fragmentEnd !== undefined)) {
        notices.push(`Line ${String(startLine)} fragment: columns [${String(firstColumn)}, ${String(firstColumn + (fragmentEnd ?? firstText.length))}) of ${String(firstColumn + firstText.length)}. ${lineIncomplete ? 'Line continues.' : 'Line complete.'}`);
      }
      if (args.max_chars !== undefined && args.max_chars > maxCharsLimit) {
        notices.push(`Requested max_chars=${String(args.max_chars)} was capped at the configured maximum ${String(maxCharsLimit)}.`);
      }
      if (!complete && (count > 0 || page.fromTail)) {
        const nextStart = page.fromTail ? page.rangeStart : lineIncomplete ? startLine : endLine + 1;
        const nextEnd = page.fromTail && count > 0 ? startLine - 1 : page.rangeEnd;
        const next = {
          path: args.path,
          line_offset: nextStart,
          column_offset: fragmentEnd !== undefined ? firstColumn + fragmentEnd : undefined,
          n_lines: page.fromTail || args.n_lines !== undefined ? nextEnd - nextStart + 1 : undefined,
          max_chars: maxChars,
        };
        notices.push(`Next Read: ${JSON.stringify(next)}`);
        if (count > 0) {
          notices.push('If the answer may be further on, continue with Next Read or find the section with Grep instead of answering from this page alone.');
        }
      }
      if (eventLog) {
        notices.push('Kimi Code agent event log: read one record at a time (n_lines=1); follow Next Read for the rest of a longer record or extract fields with Bash.');
      }
      if (page.lineEndingStyle === 'mixed') {
        notices.push('Mixed or lone carriage-return line endings are shown as \\r. Use exact \\r\\n or \\r escapes in Edit.old_string for those lines.');
      }
      if (detectedEncoding !== undefined) {
        notices.push(`Detected file encoding: ${encodingDisplayName(detectedEncoding)}; content transcoded to UTF-8 for display. Edit and Write expect UTF-8 — convert the file's encoding first (e.g. \`iconv\` via Bash).`);
      }
      if (lossyDecoding) {
        notices.push('Lossy UTF-16 decoding: malformed sequences were replaced with U+FFFD. The decoded text may differ from the original file.');
      }
      const wholeFile = complete && count > 0 && firstColumn === 0 && startLine === 1 && endLine === page.totalLines;
      const note = wholeFile && notices.length === 0
        ? undefined
        : `<system>${[...summary, ...notices].join(' ')}</system>`;
      const renderedChars = count === 0
        ? renderToolResultForModel({ output: '', note }).reduce(
          (sum, part) => sum + (part.type === 'text' ? part.text.length : 0),
          0,
        )
        : contentChars + (note === undefined ? 0 : 1 + note.length);
      const noteCounts = note === undefined ? undefined : countTokenChars(`\n${note}`);
      const newlineCounts: CharWeights = { ...EMPTY_CHAR_WEIGHTS, asciiWord: Math.max(0, count - 1) };
      const overTokens = count === 0 ? 0 : tokensForCharCounts(
        addCharCounts(addCharCounts(contentCounts, newlineCounts), noteCounts ?? EMPTY_CHAR_WEIGHTS),
        PAGE_TOKEN_WEIGHTS,
      ) - tokenLimit;
      if (
        renderedChars <= maxChars && overTokens > 0 && count > 1 &&
        firstColumn === 0 && (args.n_lines !== undefined || page.fromTail)
      ) {
        return rangeTooLarge(page, lineCounts, tokenLimit);
      }
      if (renderedChars <= maxChars && overTokens <= 0 && (complete || count > 0)) {
        return {
          output: fragmentEnd !== undefined
            ? firstPrefix + firstText.slice(0, fragmentEnd)
            : page.renderedLines.slice(first, end).join('\n'),
          note,
          truncated: complete ? undefined : true,
        };
      }
      if (count === 1 && !page.fromTail) {
        const previousEnd = fragmentEnd ?? firstText.length;
        fragmentEnd = Math.min(previousEnd - 1, previousEnd - (renderedChars - maxChars));
        if (overTokens > 0) fragmentEnd = Math.min(fragmentEnd, cutForTokens(firstText, previousEnd, overTokens));
        if (splitsSurrogatePair(firstText, fragmentEnd)) fragmentEnd -= 1;
        if (fragmentEnd <= 0) {
          return { isError: true, output: `max_chars=${String(maxChars)} is too small for file text and the Read status. Increase max_chars.` };
        }
        contentChars = firstPrefix.length + fragmentEnd;
        contentCounts = countTokenChars(firstPrefix + firstText.slice(0, fragmentEnd));
        continue;
      }
      if (count === 0) {
        if (!complete) {
          const recovery: AgentToolResultData = {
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
        return { isError: true, output: `max_chars=${String(maxChars)} is too small for the Read status. Increase max_chars.` };
      }
      let remainingTokens = renderedChars <= maxChars && overTokens > 0 ? overTokens : 0;
      do {
        const dropped = page.fromTail ? first++ : --end;
        const counts = lineCounts[dropped]!;
        contentChars -= page.renderedLines[dropped]!.length + 1;
        contentCounts = subtractCharCounts(contentCounts, counts);
        remainingTokens -= approximateTokenCount(addCharCounts(counts, NEWLINE_CHAR_WEIGHTS));
      } while (remainingTokens > 0 && end - first > (page.fromTail ? 0 : 1));
    }
  }

  private async readTail(
    readLines: () => AsyncIterable<string>,
    request: ReadRequest,
  ): Promise<AgentToolResultData> {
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
      const minChars = String(lineNo).length + 2 + rawContent.length - (rawContent.endsWith('\r') ? 1 : 0);
      entries.push({ lineNo, rawContent, minChars });
      chars += minChars;
      while (first < entries.length && (chars - 1 > maxChars || entries.length - first > tailCount)) {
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
        return { isError: true, output: notReadableFileOutput(args.path, request.mediaMerged) };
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
          return { isError: true, output: notReadableFileOutput(args.path, request.mediaMerged) };
        }
        retainLine(rawLine, currentLine);
      }
      if (currentLine < rangeEnd || currentLine > totalLines) {
        return { isError: true, output: 'File changed while reading its tail. Retry Read with the updated file.' };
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
