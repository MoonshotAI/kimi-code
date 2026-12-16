import type { ContentPart } from '@moonshot-ai/core/llm/message';
import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import type { ITelemetryService } from '#/app/telemetry/telemetry';
import type { ISessionMediaStore } from '#/agent/media/sessionMediaStore';
import type { AgentToolContext, AgentToolFields, NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import {
  failedToolReturn,
  syntheticToolFailure,
  type AgentToolPrepared,
  type AgentToolResultFields,
} from '#/agent/toolExecutor/toolPrepared';
import {
  buildDaemonFileUrl,
  isDaemonFileUrl,
  parseDaemonFileUrl,
  type MediaDeliveryBudget,
} from '#/agent/media/mediaRef';
import { attachmentFileSource, environmentFileSource, withAttachmentLocation, type FileReadSource } from '#/agent/tools/fileReadSource';

import { EnvironmentWorkspaceView } from '#/environment/environmentWorkspaceView';
import { acquireOrWhenReady, pinnedGeneration, withPinnedGenerationFs, type IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { ToolAccesses } from '#/tool/toolContract';
import { resolvePathAccessPath, type WorkspaceConfig } from '#/tool/path-access';
import {
  MEDIA_SNIFF_BYTES,
  detectFileType,
  sniffImageDimensions,
} from '#/agent/media/file-type';
import {
  MAX_IMAGE_DECODE_BYTES,
  cropImageForModel,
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
  readonly region?: ImageCropRegion;
  readonly nativeResolution?: boolean;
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
    if (delivery.nativeResolution === true) {
      parts.push(
        `Showing region (x=${String(x)}, y=${String(y)}, width=${String(width)}, height=${String(height)}) ` +
          'of the original image at native resolution.',
        'To output coordinates in original-image pixels, locate them within this crop and add ' +
          `the region offset (x=${String(x)}, y=${String(y)}).`,
      );
    } else {
      parts.push(
        `Showing region (x=${String(x)}, y=${String(y)}, width=${String(width)}, height=${String(height)}) ` +
          'of the original image.',
        'To output coordinates in original-image pixels, output relative coordinates within this crop first, ' +
          `scale by the region size (${String(width)}x${String(height)}), and add ` +
          `the region offset (x=${String(x)}, y=${String(y)}).`,
      );
    }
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

function buildImageDecodeLimitError(finalBytes: number): string {
  return (
    `Image is too large to process safely for region or full_resolution (${String(finalBytes)} bytes; ` +
    `safe decode limit ${String(MAX_IMAGE_DECODE_BYTES)} bytes). ` +
    'The original image was not sent to the model. Do not retry the same file unchanged. ' +
    'Use Bash or an available image-processing tool to create a smaller copy or crop the needed ' +
    'region into a separate image, then read the resulting file.'
  );
}

export type ReadMediaFilePrepared = AgentToolPrepared & (
  | { readonly mediaKind: 'attachment'; readonly source: FileReadSource }
  | { readonly mediaKind: 'file'; readonly path: string; readonly expectedGeneration: string | undefined }
);

export class ReadMediaFileTool implements NativeAgentTool<ReadMediaFileInput, ReadMediaFilePrepared> {
  declare readonly _serviceBrand: undefined;
  readonly name = READ_MEDIA_FILE_TOOL_NAME;
  readonly description: string;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(ReadMediaFileInputSchema);
  private readonly telemetry: ITelemetryService | undefined;
  constructor(
    private readonly environment: IAgentEnvironmentService,
    private readonly workspace: WorkspaceConfig,
    private readonly attachmentStore: ISessionMediaStore,
    telemetry?: ITelemetryService,
  ) {
    this.description = buildDescription();
    this.telemetry = telemetry;
  }

  async prepare({ args }: ToolPrepareContext<ReadMediaFileInput>): Promise<ToolPreparation<ReadMediaFilePrepared>> {
    if (!args.path) {
      return syntheticToolFailure('File path cannot be empty.', {
        approvalRule: this.name,
        mediaKind: 'file',
        path: '',
        expectedGeneration: undefined,
      });
    }
    if (isDaemonFileUrl(args.path)) {
      const source = await attachmentFileSource(args.path, this.attachmentStore);
      return {
        type: 'execute',
        prepared: {
          accesses: ToolAccesses.readFile(source.localPath ?? args.path),
          description: `Reading media: ${args.path}`,
          display: { kind: 'file_io', operation: 'read', path: source.localPath ?? args.path },
          approvalRule: literalRulePattern(this.name, args.path),
          matchesRule: (ruleArgs) => matchesGlobRuleSubject(ruleArgs, args.path),
          mediaKind: 'attachment',
          source,
        },
      };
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
        type: 'execute',
        prepared: {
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
          mediaKind: 'file',
          path,
          expectedGeneration,
        },
      };
    } finally {
      resolutionLease.dispose();
    }
  }

  async execute(
    ctx: ToolExecuteContext<ReadMediaFileInput, AgentToolContext, AgentToolFields, ReadMediaFilePrepared>,
  ): Promise<ToolReturn> {
    const { args, prepared, signal } = ctx;
    if (prepared.mediaKind === 'attachment') {
      const result = await readMediaFileContent(ctx, args, prepared.source, this.attachmentStore, {
        telemetry: this.telemetry,
        signal,
      });
      return withAttachmentLocation(result, prepared.source);
    }
    const result = await withPinnedGenerationFs(this.environment, prepared.expectedGeneration, (fs) =>
      readMediaFileContent(ctx, args, environmentFileSource(fs, prepared.path), this.attachmentStore, {
        telemetry: this.telemetry,
        signal,
      }),
    );
    return 'isError' in result ? failedToolReturn(result.output) : result;
  }
}

export interface ReadMediaFileContentOptions {
  readonly telemetry?: ITelemetryService;
  readonly signal?: AbortSignal;
}

export async function readMediaFileContent(
  ctx: { set(fields: Partial<AgentToolResultFields>): void },
  args: ReadMediaFileInput,
  source: FileReadSource,
  attachmentStore: ISessionMediaStore,
  options: ReadMediaFileContentOptions,
): Promise<ToolReturn> {
  if (!args.path) {
    return failedToolReturn('File path cannot be empty.');
  }
  const { telemetry, signal } = options;

  try {
    signal?.throwIfAborted();
    const safePath = source.name;
    const header = await source.readBytes(MEDIA_SNIFF_BYTES);
    const fileType = detectFileType(safePath, header, 'media');

    if (fileType.kind === 'text') {
      return failedToolReturn(`"${args.path}" is a text file. Use Read to read text files.`);
    }
    if (fileType.kind === 'unknown') {
      return failedToolReturn(
        `"${args.path}" is not a supported image or video file. ` +
          'Use Read for text files, or Bash or an MCP tool for other binary formats.',
      );
    }

    const stat = await source.stat();
    if (stat.size === 0) {
      return failedToolReturn(`"${args.path}" is empty.`);
    }
    if (stat.size > MAX_MEDIA_BYTES) {
      return failedToolReturn(
        `"${args.path}" is ${String(stat.size)} bytes, which exceeds the ` +
          `maximum ${String(MAX_MEDIA_MEGABYTES)}MB for media files.`,
      );
    }

    if (fileType.kind === 'video' && (args.region !== undefined || args.full_resolution === true)) {
      return failedToolReturn('region and full_resolution apply only to image files.');
    }

    if (
      fileType.kind === 'image' &&
      stat.size > MAX_IMAGE_DECODE_BYTES &&
      (args.region !== undefined || args.full_resolution === true)
    ) {
      return failedToolReturn(buildImageDecodeLimitError(stat.size));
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
          signal,
          telemetry,
          telemetrySource: 'read_media',
        });
        if (!outcome.ok) {
          return failedToolReturn(`Cannot read region from "${args.path}": ${outcome.error}`);
        }
        mediaBytes = outcome.data;
        mediaMimeType = outcome.mimeType;
        const nativeResolution = args.full_resolution === true;
        delivery = {
          kind: 'crop',
          region: outcome.region,
          nativeResolution,
        };
        dimensions = { width: outcome.originalWidth, height: outcome.originalHeight };
        if (nativeResolution) deliveryBudget = 'original';
      } else if (args.full_resolution === true) {
        delivery = { kind: 'full' };
        deliveryBudget = 'original';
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
    ctx.set({ note, isError: false });
    return { content: output };
  } catch (error) {
    if (signal?.aborted) throw error;
    return failedToolReturn(
      `Failed to read ${args.path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
