import type { ContentPart } from '@moonshot-ai/core/llm/message';
import type { ITelemetryService } from '#/app/telemetry/telemetry';
import type { IImageLimitsService } from '#/agent/media/imageLimits';
import type { ISessionMediaStore } from '#/agent/media/sessionMediaStore';
import {
  buildDaemonFileUrl,
  isDaemonFileUrl,
  parseDaemonFileUrl,
  type MediaDeliveryBudget,
} from '#/agent/media/mediaRef';
import { attachmentFileSource, environmentFileSource, withAttachmentLocation, type FileReadSource } from '#/agent/tools/fileReadSource';

import { EnvironmentWorkspaceView } from '#/environment/environmentWorkspaceView';
import { acquireOrWhenReady, pinnedGeneration, withPinnedGenerationFs, type IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import {
  ToolAccesses,
  type AgentTool,
  type ExecutableToolResult,
  type ToolExecution,
} from '#/tool/toolContract';
import { resolvePathAccessPath, type WorkspaceConfig } from '#/tool/path-access';
import {
  MEDIA_SNIFF_BYTES,
  detectFileType,
  sniffImageDimensions,
} from '#/agent/media/file-type';
import {
  IMAGE_BYTE_BUDGET,
  MAX_IMAGE_DECODE_BYTES,
  cropImageForModel,
  formatByteSize,
  isRecodableImage,
  verifyImageDecodable,
  type ImageCropRegion,
} from '#/agent/media/image-compress';
import { toInputJsonSchema } from '#/tool/input-schema';
import { literalRulePattern, matchesGlobRuleSubject, matchesPathRuleSubject } from '#/tool/rule-match';
import { renderPrompt } from '#/_base/utils/render-prompt';
import {
  MAX_MEDIA_BYTES,
  MAX_MEDIA_MEGABYTES,
  READ_MEDIA_FILE_TOOL_NAME,
  ReadMediaFileInputSchema,
  type ReadMediaFileInput,
} from './read-media-file';
import readMediaDescriptionHead from './read-media.md?raw';

function buildDescription(): string {
  return [
    renderPrompt(readMediaDescriptionHead, { MAX_MEDIA_MEGABYTES }),
    '- This tool supports image and video files.',
  ].join('\n');
}

interface ImageDelivery {
  readonly kind: 'crop' | 'full';
  readonly width: number;
  readonly height: number;
  readonly region?: ImageCropRegion;
  readonly resized?: boolean;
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
  if (delivery?.kind === 'crop' && delivery.region) {
    const { x, y, width, height } = delivery.region;
    parts.push(
      `Showing region (x=${String(x)}, y=${String(y)}, width=${String(width)}, height=${String(height)}) ` +
        `of the original image${
          delivery.resized === true
            ? `, downsampled to ${String(delivery.width)}x${String(delivery.height)} pixels`
            : ' at native resolution'
        }.`,
      'To output coordinates in original-image pixels, locate them within this crop and add ' +
        `the region offset (x=${String(x)}, y=${String(y)}).`,
    );
  } else if (delivery?.kind === 'full') {
    parts.push('Shown at native resolution; no downscaling applied.');
  }
  if (input.kind === 'image' && input.dimensions && delivery?.kind !== 'crop') {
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
  readonly byteLimit: number;
  readonly maxEdge: number;
}): string {
  return (
    `Image is too large to send safely after compression (${String(input.finalBytes)} bytes; ` +
    `limit ${String(input.byteLimit)} bytes and ${String(input.maxEdge)}px on the longest edge). ` +
    'The original image was not sent to the model. Do not retry the same file unchanged. ' +
    'Use Bash or an available image-processing tool to create a smaller copy within both limits, ' +
    'then read the smaller copy.'
  );
}

function buildImageDecodeLimitError(finalBytes: number): string {
  return (
    `Image is too large to process safely for region or full_resolution (${String(finalBytes)} bytes; ` +
    `safe decode limit ${String(MAX_IMAGE_DECODE_BYTES)} bytes). ` +
    'The original image was not sent to the model. Do not retry the same file unchanged. ' +
    'Use Bash or an available image-processing tool to create a smaller copy or crop the needed ' +
    'region into a separate image, then read the resulting file.'
  );
}

function buildFullResolutionLimitError(
  path: string,
  finalBytes: number,
  inlineByteBudget: number,
): string {
  return (
    `"${path}" is ${String(finalBytes)} bytes (${formatByteSize(finalBytes)}), ` +
    `over the ${String(inlineByteBudget)}-byte (${formatByteSize(inlineByteBudget)}) ` +
    'per-image limit, so full_resolution cannot be honored. ' +
    'Use region to view a crop at full fidelity instead.'
  );
}

export class ReadMediaFileTool implements AgentTool<ReadMediaFileInput> {
  declare readonly _serviceBrand: undefined;
  readonly name = READ_MEDIA_FILE_TOOL_NAME;
  readonly description: string;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(ReadMediaFileInputSchema);
  private readonly telemetry: ITelemetryService | undefined;
  constructor(
    private readonly environment: IAgentEnvironmentService,
    private readonly workspace: WorkspaceConfig,
    private readonly attachmentStore: ISessionMediaStore,
    private readonly imageLimits: IImageLimitsService,
    telemetry?: ITelemetryService,
  ) {
    this.description = buildDescription();
    this.telemetry = telemetry;
  }

  async resolveExecution(args: ReadMediaFileInput): Promise<ToolExecution> {
    if (!args.path) {
      return { isError: true, output: 'File path cannot be empty.' };
    }
    if (isDaemonFileUrl(args.path)) {
      return this.attachmentExecution(args);
    }
    const resolutionLease = await acquireOrWhenReady(this.environment, ['fs']);
    try {
      const inspected = resolutionLease.environment;
      const expectedGeneration = pinnedGeneration(inspected);
      const view = new EnvironmentWorkspaceView(inspected, {
        workDir: this.workspace.workspaceDir,
        additionalDirs: this.workspace.additionalDirs,
      });
      const env = view.host;
      const workspace = { workspaceDir: view.workDir, additionalDirs: view.additionalDirs };
      const path = resolvePathAccessPath(args.path, {
        env,
        shellPathBridge: view.shellPathBridge,
        workspace,
        operation: 'read',
      });
      return {
        accesses: ToolAccesses.readFile(path),
        description: `Reading media: ${args.path}`,
        display: { kind: 'file_io', operation: 'read', path },
        approvalRule: literalRulePattern(this.name, path),
        matchesRule: (ruleArgs) =>
          matchesPathRuleSubject(ruleArgs, path, {
            cwd: this.workspace.workspaceDir,
            pathClass: env.pathClass,
            homeDir: env.homeDir,
          }),
        execute: ({ signal }) =>
          withPinnedGenerationFs(this.environment, expectedGeneration, (fs) =>
            readMediaFileContent(args, environmentFileSource(fs, path), this.attachmentStore, {
              imageLimits: this.imageLimits,
              telemetry: this.telemetry,
              signal,
            }),
          ),
      };
    } finally {
      resolutionLease.dispose();
    }
  }

  private async attachmentExecution(args: ReadMediaFileInput): Promise<ToolExecution> {
    const source = await attachmentFileSource(args.path, this.attachmentStore);
    return {
      accesses: ToolAccesses.readFile(source.localPath ?? args.path),
      description: `Reading media: ${args.path}`,
      display: { kind: 'file_io', operation: 'read', path: source.localPath ?? args.path },
      approvalRule: literalRulePattern(this.name, args.path),
      matchesRule: (ruleArgs) => matchesGlobRuleSubject(ruleArgs, args.path),
      execute: async ({ signal }) => withAttachmentLocation(
        await readMediaFileContent(args, source, this.attachmentStore, {
          imageLimits: this.imageLimits,
          telemetry: this.telemetry,
          signal,
        }), source,
      ),
    };
  }
}

export interface ReadMediaFileContentOptions {
  readonly imageLimits: IImageLimitsService;
  readonly telemetry?: ITelemetryService;
  readonly signal?: AbortSignal;
}

export async function readMediaFileContent(
  args: ReadMediaFileInput,
  source: FileReadSource,
  attachmentStore: ISessionMediaStore,
  options: ReadMediaFileContentOptions,
): Promise<ExecutableToolResult> {
  if (!args.path) {
    return { isError: true, output: 'File path cannot be empty.' };
  }
  const { imageLimits, telemetry, signal } = options;

  try {
    signal?.throwIfAborted();
    const safePath = source.name;
    const header = await source.readBytes(MEDIA_SNIFF_BYTES);
    const fileType = detectFileType(safePath, header, 'media');

    if (fileType.kind === 'text') {
      return {
        isError: true,
        output: `"${args.path}" is a text file. Use Read to read text files.`,
      };
    }
    if (fileType.kind === 'unknown') {
      return {
        isError: true,
        output:
          `"${args.path}" is not a supported image or video file. ` +
          'Use Read for text files, or Bash or an MCP tool for other binary formats.',
      };
    }

    const stat = await source.stat();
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

    if (fileType.kind === 'video' && (args.region !== undefined || args.full_resolution === true)) {
      return {
        isError: true,
        output: 'region and full_resolution apply only to image files.',
      };
    }

    if (
      fileType.kind === 'image' &&
      stat.size > MAX_IMAGE_DECODE_BYTES &&
      (args.region !== undefined || args.full_resolution === true)
    ) {
      return {
        isError: true,
        output: buildImageDecodeLimitError(stat.size),
      };
    }

    const imageDeliveryLimits = {
      byteLimit: Math.max(IMAGE_BYTE_BUDGET, imageLimits.readByteBudget()),
      maxEdge: imageLimits.maxEdgePx(),
    };
    if (
      fileType.kind === 'image' &&
      args.region === undefined &&
      args.full_resolution === true &&
      stat.size > imageDeliveryLimits.byteLimit
    ) {
      return {
        isError: true,
        output: buildFullResolutionLimitError(args.path, stat.size, imageDeliveryLimits.byteLimit),
      };
    }
    if (
      fileType.kind === 'image' &&
      args.region === undefined &&
      args.full_resolution !== true &&
      stat.size > MAX_IMAGE_DECODE_BYTES &&
      stat.size > imageDeliveryLimits.byteLimit
    ) {
      return {
        isError: true,
        output: buildImageDeliveryLimitError({
          finalBytes: stat.size,
          ...imageDeliveryLimits,
        }),
      };
    }

    const data = Buffer.from(await source.readBytes());
    let dimensions = fileType.kind === 'image' ? sniffImageDimensions(data) : null;
    let mediaBytes: Uint8Array = data;
    let mediaMimeType: string = fileType.mimeType;
    let delivery: ImageDelivery | undefined;
    let deliveryBudget: MediaDeliveryBudget | undefined;
    if (fileType.kind === 'image') {
      if (args.region !== undefined) {
        const outcome = await cropImageForModel(data, fileType.mimeType, args.region, {
          maxEdge: imageDeliveryLimits.maxEdge,
          byteBudget: imageDeliveryLimits.byteLimit,
          skipResize: args.full_resolution === true,
          signal,
          telemetry,
          telemetrySource: 'read_media',
        });
        if (!outcome.ok) {
          return { isError: true, output: `Cannot read region from "${args.path}": ${outcome.error}` };
        }
        mediaBytes = outcome.data;
        mediaMimeType = outcome.mimeType;
        delivery = {
          kind: 'crop',
          width: outcome.width,
          height: outcome.height,
          region: outcome.region,
          resized: outcome.resized,
        };
        dimensions = { width: outcome.originalWidth, height: outcome.originalHeight };
        deliveryBudget = 'original';
      } else if (args.full_resolution === true) {
        if (data.length > imageDeliveryLimits.byteLimit) {
          return {
            isError: true,
            output: buildFullResolutionLimitError(args.path, data.length, imageDeliveryLimits.byteLimit),
          };
        }
        delivery = {
          kind: 'full',
          width: dimensions?.width ?? 0,
          height: dimensions?.height ?? 0,
        };
        deliveryBudget = 'original';
      } else {
        const { byteLimit, maxEdge } = imageDeliveryLimits;
        const longestEdge = dimensions === null ? 0 : Math.max(dimensions.width, dimensions.height);
        const requiresCompression = data.length > byteLimit || longestEdge > maxEdge;
        if (requiresCompression && isRecodableImage(data, fileType.mimeType)) {
          const decoded = await verifyImageDecodable(data, fileType.mimeType, signal);
          if (decoded === null) {
            return {
              isError: true,
              output: buildImageDeliveryLimitError({
                finalBytes: data.length,
                byteLimit,
                maxEdge,
              }),
            };
          }
          dimensions = decoded;
        }
      }
    }

    const storedUrl = await attachmentStore.put({
      bytes: mediaBytes,
      mimeType: mediaMimeType,
      filename: safePath.split(/[\\/]/).at(-1) ?? safePath,
      signal,
    });
    const storedFileId = parseDaemonFileUrl(storedUrl)?.fileId;
    const reference =
      deliveryBudget !== undefined && storedFileId !== undefined
        ? buildDaemonFileUrl(storedFileId, { budget: deliveryBudget })
        : storedUrl;
    const mediaPart: ContentPart =
      fileType.kind === 'image'
        ? { type: 'image_url', imageUrl: { url: reference } }
        : { type: 'video_url', videoUrl: { url: reference } };
    const tag = fileType.kind === 'image' ? 'image' : 'video';
    const tagPath = isDaemonFileUrl(args.path) ? args.path : safePath;
    const openText = `<${tag} path="${tagPath}">`;
    const closeText = `</${tag}>`;

    const note = buildMediaNote({
      kind: fileType.kind,
      mimeType: fileType.mimeType,
      byteSize: stat.size,
      dimensions,
      delivery,
    });

    const output: ContentPart[] = [
      { type: 'text', text: openText },
      mediaPart,
      { type: 'text', text: closeText },
    ];

    signal?.throwIfAborted();
    return { output, note, isError: false };
  } catch (error) {
    if (signal?.aborted) throw error;
    return {
      isError: true,
      output: `Failed to read ${args.path}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
