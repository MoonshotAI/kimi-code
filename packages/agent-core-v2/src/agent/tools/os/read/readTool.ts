import * as posixPath from 'node:path/posix';
import * as win32Path from 'node:path/win32';

import type { ContentPart } from '@moonshot-ai/core/llm/message';
import { IHostEnvironment } from '#/os/interface/hostEnvironment';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { isTaskOutputFilePath } from '#/agent/task/persist';
import { type HostFileHead, type HostFileStat, IHostFileSystem } from '#/os/interface/hostFileSystem';
import { isHostFsNotDirectory, isHostFsNotFound } from '#/os/interface/hostFsErrors';
import { acquireOrWhenReady, IAgentEnvironmentService, pinnedGeneration } from '#/agent/environmentBinding/agentEnvironment';
import { ISessionMediaStore } from '#/agent/media/sessionMediaStore';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentPlanService, type PlanFileTarget } from '#/features/plan/plan';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { READ_MEDIA_FILE_TOOL_NAME } from '#/agent/tools/read-media-file/read-media-file';
import { IFlagService } from '#/app/flag/flag';
import { isDaemonFileUrl } from '#/agent/media/mediaRef';
import { attachmentFileSource, environmentFileSource, withAttachmentLocation, type FileReadSource } from '#/agent/tools/fileReadSource';
import { EnvironmentWorkspaceView } from '#/environment/environmentWorkspaceView';
import { unwrapErrorCause } from '#/_base/errors/errors';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { IConfigService } from '#/app/config/config';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { renderToolResultForModel } from '#/agent/contextMemory/toolResultRender';
import { countTokenChars, tokensForCharCounts, type TokenCharCounts } from '#/session/tokenCounting/tokens';
import {
  ToolAccesses,
  type ExecutableToolResult,
  type ToolExecution,
} from '#/tool/toolContract';
import { registerAgentToolService } from '#/agent/toolRegistry/toolContribution';
import {
  resolvePathAccessPath,
  type WorkspaceConfig,
} from '#/tool/path-access';
import { MEDIA_SNIFF_BYTES, detectFileType, sniffImageDimensions, sniffMediaFromMagic } from '#/agent/media/file-type';
import {
  MAX_IMAGE_DECODE_BYTES,
  compressImageForModel,
  formatByteSize,
  isRecodableImage,
  resolveMaxImageEdgePx,
  resolveReadImageByteBudget,
} from '#/agent/media/image-compress';
import { toInputJsonSchema } from '#/tool/input-schema';
import { literalRulePattern, matchesGlobRuleSubject, matchesPathRuleSubject } from '#/tool/rule-match';
import { makeCarriageReturnsVisible, splitLinesKeepingTerminator, type LineEndingStyle } from '#/_base/text/line-endings';
import { detectTextEncoding, type UtfTextEncoding } from '#/_base/text/encoding';
import { renderPrompt } from '#/_base/utils/render-prompt';
import {
  DEFAULT_MAX_CHARS,
  DEFAULT_MAX_CHARS_LIMIT,
  IReadTool,
  MAX_MEDIA_BYTES,
  MAX_MEDIA_MEGABYTES,
  MergedReadInputSchema,
  ReadInputSchema,
  TRANSCODE_MAX_BYTES,
  type ReadInput,
} from './read';
import { IAgentToolResultTruncationService } from '#/agent/toolResultTruncation/toolResultTruncation';
import { READ_SECTION, type ReadConfig } from './configSection';
import { READ_MEDIA_MERGED_FLAG_ID } from './flag';
import mergedReadDescriptionTemplate from './read-merged.md?raw';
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

function rangeTooLarge(page: ReadPage, lineCounts: readonly TokenCharCounts[], tokenLimit: number): ExecutableToolResult {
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

interface ImageDelivery {
  readonly kind: 'untouched' | 'downsampled';
  readonly width: number;
  readonly height: number;
  readonly byteLength: number;
  readonly mimeType: string;
}

function buildMediaNote(input: {
  readonly kind: 'image' | 'video';
  readonly mimeType: string;
  readonly byteSize: number;
  readonly dimensions: { readonly width: number; readonly height: number } | null;
  readonly delivery?: ImageDelivery;
}): string {
  const parts: string[] = [
    `Read ${input.kind} file.`,
    `Mime type: ${input.mimeType}.`,
    `Size: ${String(input.byteSize)} bytes.`,
  ];
  if (input.kind === 'image' && input.dimensions) {
    parts.push(
      `Original dimensions: ${String(input.dimensions.width)}x${String(input.dimensions.height)} pixels.`,
    );
  }
  const delivery = input.delivery;
  if (delivery?.kind === 'downsampled') {
    parts.push(
      `The attached image was downsampled to ${String(delivery.width)}x${String(delivery.height)} pixels ` +
        `(${delivery.mimeType}, ${formatByteSize(delivery.byteLength)}) to fit model limits; ` +
        'fine detail may be lost.',
    );
  }
  if (input.kind === 'image' && input.dimensions) {
    parts.push(
      'If you need to output coordinates, output relative coordinates first ' +
        'and compute absolute coordinates using the original image size.',
    );
  }
  parts.push(
    'If you generate or edit images or videos via commands or scripts, ' +
      'read the result back immediately before continuing.',
  );
  return `<system>${parts.join(' ')}</system>`;
}

function buildImageDeliveryLimitError(input: {
  readonly finalBytes: number;
  readonly readByteBudget: number;
  readonly maxEdge: number;
}): string {
  return (
    `Image is too large to send safely after compression (${String(input.finalBytes)} bytes; ` +
    `limit ${String(input.readByteBudget)} bytes and ${String(input.maxEdge)}px on the longest edge). ` +
    'The original image was not sent to the model. Do not retry the same file unchanged. ' +
    'Use Bash or an available image-processing tool to create a smaller copy within both limits, ' +
    'then call Read on the smaller copy.'
  );
}

function notReadableFileOutput(path: string, mediaMerged: boolean): string {
  const readable = mediaMerged ? 'Only text, image, and video files can be read.' : 'Only text files can be read.';
  return `"${path}" is not readable as UTF-8 text. ${readable}`;
}

function notUtf8DecodableFileOutput(path: string): string {
  return (
    `"${path}" is not valid UTF-8 or UTF-16 text. ` +
    'Only UTF-8 and UTF-16 text files can be read; ' +
    'for other encodings (e.g. GBK), convert the file to UTF-8 first (e.g. with `iconv`).'
  );
}

const READ_PARAMETERS: Record<string, unknown> = toInputJsonSchema(ReadInputSchema);
const MERGED_READ_PARAMETERS: Record<string, unknown> = toInputJsonSchema(MergedReadInputSchema);

export class ReadTool implements IReadTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'Read' as const;
  get description(): string {
    const limits = this.limits();
    return renderPrompt(this.mediaMerged() ? mergedReadDescriptionTemplate : readDescriptionTemplate, {
      DEFAULT_MAX_CHARS: limits.defaultMaxChars,
      MAX_CHARS: limits.maxChars,
      MAX_MEDIA_MEGABYTES,
    });
  }
  get parameters(): Record<string, unknown> {
    return this.mediaMerged() ? MERGED_READ_PARAMETERS : READ_PARAMETERS;
  }
  constructor(
    @IAgentEnvironmentService private readonly environment: IAgentEnvironmentService,
    @ISessionWorkspaceContext private readonly workspaceCtx: ISessionWorkspaceContext,
    @ISessionSkillCatalog private readonly skillCatalog: ISessionSkillCatalog,
    @IAgentToolResultTruncationService private readonly resultTruncation: IAgentToolResultTruncationService,
    @IConfigService private readonly config: IConfigService,
    @IAgentLoopService private readonly profile: IAgentLoopService,
    @IAgentToolPolicyService private readonly toolPolicy: IAgentToolPolicyService,
    @IAgentToolRegistryService private readonly toolRegistry: IAgentToolRegistryService,
    @IFlagService private readonly flags: IFlagService,
    @ISessionMediaStore private readonly attachmentStore?: ISessionMediaStore,
    @IAgentPlanService private readonly planService?: IAgentPlanService,
    @IHostFileSystem private readonly hostFs?: IHostFileSystem,
    @IHostEnvironment private readonly hostEnvironment?: IHostEnvironment,
    @ISessionContext private readonly session?: ISessionContext,
    @IAgentScopeContext private readonly agent?: IAgentScopeContext,
    @ITelemetryService private readonly telemetry?: ITelemetryService,
  ) {}

  private mediaMerged(): boolean {
    return this.flags.enabled(READ_MEDIA_MERGED_FLAG_ID);
  }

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
    if (!args.path && this.mediaMerged()) {
      return { isError: true, output: 'File path cannot be empty.' };
    }
    if (args.column_offset !== undefined && (args.line_offset ?? 1) < 0) {
      return { isError: true, output: 'column_offset is only supported for forward reads. Use a positive line_offset or the forward Next Read arguments.' };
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
            const eventLog = this.resultTruncation.isWireJournalPath(path);
            const result = await this.execution(environmentFileSource(lease.environment.fs!, path), args, eventLog, signal);
            return { ...result, spillExempt: true };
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
      execute: async ({ signal }) => {
        if (planFile && (await this.planService?.resolveFile(path, 'read'))?.path !== path) {
          return { isError: true, output: 'The active plan changed before execution. Retry the tool call.' };
        }
        return { ...await this.execution(environmentFileSource(target.fs, path), args, false, signal), spillExempt: true };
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
      execute: async ({ signal }) => ({
        ...withAttachmentLocation(await this.execution(source, args, false, signal), source),
        spillExempt: true,
      }),
    };
  }

  private async execution(
    source: FileReadSource,
    args: ReadInput,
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

      const mediaMerged = this.mediaMerged();
      const fileType = detectFileType(source.name, header, mediaMerged ? 'media' : 'text');
      if (!mediaMerged && (fileType.kind === 'image' || fileType.kind === 'video')) {
        return this.redirectToReadMediaFile(args.path, fileType.kind);
      }
      const detection = detectTextEncoding(header);
      const isUtf16Text = !detection.seemsBinary && detection.encoding !== 'utf-8';
      if (
        mediaMerged && (fileType.kind === 'image' ||
        (fileType.kind === 'video' && (!isUtf16Text || sniffMediaFromMagic(header) !== null)))
      ) {
        return await this.readMedia(
          source,
          args,
          stat,
          { kind: fileType.kind, mimeType: fileType.mimeType },
          signal,
        );
      }

      let readLines: () => AsyncIterable<string>;
      let detectedEncoding: UtfTextEncoding | undefined;
      let lossyDecoding = false;
      if (isUtf16Text) {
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
          output: notReadableFileOutput(args.path, mediaMerged),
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
      if (lineOffset >= 0) return await this.readForward(readLines(), request);
      const rereadsFile = detectedEncoding === undefined && (args.n_lines ?? Infinity) < -lineOffset;
      const result = await this.readTail(readLines, request);
      if (!result.isError && rereadsFile) {
        const currentStat = await source.stat();
        if (!currentStat.isFile || currentStat.size !== stat.size ||
          currentStat.mtimeMs !== stat.mtimeMs || currentStat.ino !== stat.ino) {
          return { isError: true, output: 'File changed while reading its tail. Retry Read with the updated file.' };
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

  private redirectToReadMediaFile(path: string, kind: 'image' | 'video'): ExecutableToolResult {
    const article = kind === 'image' ? 'an' : 'a';
    const capabilities = this.profile.getModelCapabilities();
    const supported = kind === 'image' ? capabilities.image_in : capabilities.video_in;
    if (!supported) {
      return {
        isError: true,
        output: `"${path}" is ${article} ${kind} file. The current model does not support ${kind} input (missing ${kind}_in capability), so this agent cannot view it. Only text files can be read.`,
      };
    }
    const mediaToolAvailable =
      this.toolRegistry.resolve(READ_MEDIA_FILE_TOOL_NAME) !== undefined &&
      this.toolPolicy.isToolActive(READ_MEDIA_FILE_TOOL_NAME);
    return {
      isError: true,
      output: mediaToolAvailable
        ? `"${path}" is ${article} ${kind} file. Only text files can be read; use ReadMediaFile for image and video files.`
        : `"${path}" is ${article} ${kind} file. Only text files can be read.`,
    };
  }

  private async readMedia(
    source: FileReadSource,
    args: ReadInput,
    stat: HostFileStat,
    fileType: { readonly kind: 'image' | 'video'; readonly mimeType: string },
    signal?: AbortSignal,
  ): Promise<ExecutableToolResult> {
    const kind = fileType.kind;
    const article = kind === 'image' ? 'an' : 'a';
    const capabilities = this.profile.getModelCapabilities();
    const hasImageIn = capabilities.image_in;
    const hasVideoIn = capabilities.video_in;
    const supported = kind === 'image' ? hasImageIn : hasVideoIn;
    if (!supported) {
      const allowed =
        kind === 'video' && hasImageIn
          ? 'text and image files'
          : kind === 'image' && hasVideoIn
            ? 'text and video files'
            : 'text files';
      return {
        isError: true,
        output: `"${args.path}" is ${article} ${kind} file. The current model does not support ${kind} input (missing ${kind}_in capability), so this agent cannot view it. Only ${allowed} can be read.`,
      };
    }
    if (
      args.line_offset !== undefined ||
      args.column_offset !== undefined ||
      args.n_lines !== undefined ||
      args.max_chars !== undefined
    ) {
      return {
        isError: true,
        output: 'line_offset, column_offset, n_lines, and max_chars apply only to text files.',
      };
    }
    if (stat.size === 0) {
      return { isError: true, output: `"${args.path}" is empty.` };
    }
    if (stat.size > MAX_MEDIA_BYTES) {
      return {
        isError: true,
        output:
          `"${args.path}" is ${String(stat.size)} bytes, which exceeds the ` +
          `maximum ${String(MAX_MEDIA_MEGABYTES)}MB for media files.`,
      };
    }

    const readByteBudget = resolveReadImageByteBudget();
    const maxEdge = resolveMaxImageEdgePx();
    if (kind === 'image' && stat.size > MAX_IMAGE_DECODE_BYTES && stat.size > readByteBudget) {
      return {
        isError: true,
        output: buildImageDeliveryLimitError({
          finalBytes: stat.size,
          readByteBudget,
          maxEdge,
        }),
      };
    }

    const data = Buffer.from(await source.readBytes());
    let dimensions = kind === 'image' ? sniffImageDimensions(data) : null;
    let mediaBytes: Uint8Array;
    let mediaMimeType: string;
    let delivery: ImageDelivery | undefined;
    if (kind === 'image') {
      const inlineOnly = !isRecodableImage(data, fileType.mimeType);
      const compressed = await compressImageForModel(data, fileType.mimeType, {
        byteBudget: readByteBudget,
        maxEdge,
        telemetry: this.telemetry,
        telemetrySource: 'read_media',
      });
      if (
        !inlineOnly &&
        (compressed.finalByteLength > readByteBudget ||
          Math.max(compressed.width, compressed.height) > maxEdge)
      ) {
        return {
          isError: true,
          output: buildImageDeliveryLimitError({
            finalBytes: compressed.finalByteLength,
            readByteBudget,
            maxEdge,
          }),
        };
      }
      mediaBytes = compressed.data;
      mediaMimeType = compressed.mimeType;
      delivery = {
        kind: compressed.changed ? 'downsampled' : 'untouched',
        width: compressed.width,
        height: compressed.height,
        byteLength: compressed.finalByteLength,
        mimeType: compressed.mimeType,
      };
      if (compressed.changed) {
        dimensions = { width: compressed.originalWidth, height: compressed.originalHeight };
      }
    } else {
      mediaBytes = data;
      mediaMimeType = fileType.mimeType;
    }

    const safePath = source.name;
    const reference = this.attachmentStore !== undefined
      ? await this.attachmentStore.put({
          bytes: mediaBytes,
          mimeType: mediaMimeType,
          filename: safePath.split(/[\\/]/).at(-1) ?? safePath,
          signal,
        })
      : `data:${mediaMimeType};base64,${Buffer.from(mediaBytes).toString('base64')}`;
    const mediaPart: ContentPart =
      kind === 'image'
        ? { type: 'image_url', imageUrl: { url: reference } }
        : { type: 'video_url', videoUrl: { url: reference } };
    const tag = kind === 'image' ? 'image' : 'video';
    const tagPath = isDaemonFileUrl(args.path) ? args.path : safePath;
    const note = buildMediaNote({
      kind,
      mimeType: fileType.mimeType,
      byteSize: stat.size,
      dimensions,
      delivery,
    });
    const output: ContentPart[] = [
      { type: 'text', text: `<${tag} path="${tagPath}">` },
      mediaPart,
      { type: 'text', text: `</${tag}>` },
    ];
    signal?.throwIfAborted();
    return { output, note, isError: false };
  }

  private async readForward(
    lines: AsyncIterable<string>,
    request: ReadRequest,
  ): Promise<ExecutableToolResult> {
    const { args, maxChars } = request;
    const lineOffset = args.line_offset ?? 1;
    const columnOffset = args.column_offset ?? 0;
    const requestedLines = args.n_lines ?? Infinity;
    const selectedEntries: ReadLineEntry[] = [];
    const flags: LineEndingFlags = { hasCrLf: false, hasLf: false, hasLoneCr: false };
    let currentLineNo = 0;
    let collectionClosed = false;
    let minimumChars = 0;

    for await (const rawLine of lines) {
      if (containsNulByte(rawLine)) {
        return { isError: true, output: notReadableFileOutput(args.path, this.mediaMerged()) };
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

  private finishPage(page: ReadPage): ExecutableToolResult {
    const { args, maxChars, tokenLimit, maxCharsLimit, eventLog, detectedEncoding, lossyDecoding } = page.request;
    let first = 0;
    let end = page.renderedLines.length;
    let contentChars = page.renderedLines.reduce((sum, line) => sum + line.length + 1, -1);
    const lineCounts = page.renderedLines.map(countTokenChars);
    let contentAscii = lineCounts.reduce((sum, counts) => sum + counts.ascii, 0);
    let contentNonAscii = lineCounts.reduce((sum, counts) => sum + counts.nonAscii, 0);
    const firstColumn = page.fromTail ? 0 : args.column_offset ?? 0;
    const firstPrefix = `${String(page.startLine)}\t`;
    const firstText = page.renderedLines[0]?.slice(firstPrefix.length) ?? '';
    let fragmentEnd: number | undefined;

    while (true) {
      const count = end - first;
      const startLine = page.startLine + first;
      const endLine = page.startLine + end - 1;
      const lineIncomplete = fragmentEnd !== undefined;
      const complete = page.rangeStart > page.rangeEnd ||
        (count > 0 && startLine === page.rangeStart && endLine === page.rangeEnd && !lineIncomplete);
      const summary = [
        count > 0
          ? `${String(count)} ${count === 1 ? 'line' : 'lines'} read from file starting from line ${String(startLine)}.`
          : 'No lines read from file.',
        `Total lines in file: ${String(page.totalLines)}.`,
        complete ? 'Requested range complete.' : 'Character limit reached.',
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
      const noteCounts = note === undefined ? undefined : countTokenChars(note);
      const overTokens = count === 0 ? 0 : tokensForCharCounts({
        ascii: contentAscii + count - 1 + (noteCounts === undefined ? 0 : 1 + noteCounts.ascii),
        nonAscii: contentNonAscii + (noteCounts?.nonAscii ?? 0),
      }) - tokenLimit;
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
        ({ ascii: contentAscii, nonAscii: contentNonAscii } = countTokenChars(firstPrefix + firstText.slice(0, fragmentEnd)));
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
        return { isError: true, output: `max_chars=${String(maxChars)} is too small for the Read status. Increase max_chars.` };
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
        return { isError: true, output: notReadableFileOutput(args.path, this.mediaMerged()) };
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
          return { isError: true, output: notReadableFileOutput(args.path, this.mediaMerged()) };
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

registerAgentToolService(IReadTool, ReadTool, {
  name: 'Read',
  domain: 'os/backends',
});
