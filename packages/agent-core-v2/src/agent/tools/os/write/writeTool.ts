import { dirname } from 'pathe';

import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import type { AgentToolContext, AgentToolFields } from '#/agent/toolExecutor/toolExecutor';
import {
  failedToolReturn,
  textToolReturn,
  type AgentToolResultFields,
} from '#/agent/toolExecutor/toolPrepared';
import {
  FILE_MUTATION_NOTE,
  prepareFileMutation,
  runFileMutation,
  type FileMutationPrepared,
} from '#/agent/tools/fileMutation';
import { type HostFileStat, type IHostFileSystem } from '#/os/interface/hostFileSystem';
import { isHostFsNotDirectory, isHostFsNotFound } from '#/os/interface/hostFsErrors';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { IAgentPlanService } from '#/features/plan/plan';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { ToolAccesses } from '#/tool/toolContract';
import { toInputJsonSchema } from '#/tool/input-schema';
import {
  byteOrderMarkBytes,
  decodeUtfText,
  encodeUtfText,
  isStrictlyValidUtf16,
  isStrictlyValidUtf8,
  SAMPLE_LOOKAHEAD_BYTES,
  splitByteOrderMark,
  type ByteOrderMark,
} from '#/_base/text/encoding';
import { dominantLineEnding, normalizeLineEndings } from '#/_base/text/line-endings';
import { resolveSiblingStyle, type NewFileLineBreak } from './siblingStyle';
import { IWriteTool, WriteInputSchema, type WriteInput } from './write';
import WRITE_DESCRIPTION from './write.md?raw';

export type WritePrepared = FileMutationPrepared;

const STYLE_SAMPLE_BYTES = 8 * 1024;
const BOM_RESERVE_BYTES = 3;
const STYLE_SAMPLE_LIMIT = STYLE_SAMPLE_BYTES + SAMPLE_LOOKAHEAD_BYTES;

interface ExistingFileStyle {
  readonly bom: ByteOrderMark | 'none' | undefined;
  readonly eol: NewFileLineBreak | undefined;
}

const NO_STYLE: ExistingFileStyle = { bom: undefined, eol: undefined };

function styleContent(
  content: string,
  style: ExistingFileStyle,
): { text: string; payload: Uint8Array } {
  const text = style.eol === undefined ? content : normalizeLineEndings(content, style.eol);
  if (style.bom === undefined) {
    return { text, payload: Buffer.from(text, 'utf8') };
  }
  if (style.bom === 'none') {
    const stripped = text.startsWith('\uFEFF') ? text.slice(1) : text;
    return { text: stripped, payload: Buffer.from(stripped, 'utf8') };
  }
  const body = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const payload = Buffer.concat([
    Buffer.from(byteOrderMarkBytes(style.bom)),
    Buffer.from(encodeUtfText(body, style.bom)),
  ]);
  return { text, payload };
}

export class WriteTool implements IWriteTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'Write' as const;
  readonly description = WRITE_DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(WriteInputSchema);

  constructor(
    @IAgentEnvironmentService private readonly environment: IAgentEnvironmentService,
    @ISessionWorkspaceContext private readonly workspaceCtx: ISessionWorkspaceContext,
    @ISessionSkillCatalog private readonly skillCatalog?: ISessionSkillCatalog,
    @IAgentPlanService private readonly planService?: IAgentPlanService,
  ) {}

  async prepare({ args }: ToolPrepareContext<WriteInput>): Promise<ToolPreparation<WritePrepared>> {
    return prepareFileMutation(
      this.name,
      args.path,
      {
        accesses: (path) => ToolAccesses.writeFile(path),
        description: `Writing ${args.path}`,
        display: (path) => ({ kind: 'file_io', operation: 'write', path, content: args.content }),
      },
      this.environment,
      this.workspaceCtx,
      this.skillCatalog,
      this.planService,
    );
  }

  async execute(
    ctx: ToolExecuteContext<WriteInput, AgentToolContext, AgentToolFields, WritePrepared>,
  ): Promise<ToolReturn> {
    const { args, prepared } = ctx;
    return runFileMutation(
      prepared,
      this.environment,
      this.planService,
      (fs, parent) => this.writeFile(ctx, fs, args, prepared.path, parent),
      (fs) => this.writeFile(ctx, fs, args, prepared.path, undefined),
    );
  }

  private async writeFile(
    ctx: { set(fields: Partial<AgentToolResultFields>): void },
    fs: IHostFileSystem,
    args: WriteInput,
    safePath: string,
    parent: string | undefined,
  ): Promise<ToolReturn> {
    const mode = args.mode ?? 'overwrite';
    const write = async (): Promise<number> => {
      if (mode === 'append') {
        if (await this.targetExists(fs, safePath)) {
          await fs.appendText(safePath, args.content);
          return Buffer.byteLength(args.content, 'utf8');
        }
        const style = await resolveSiblingStyle(fs, safePath);
        const { payload } = styleContent(args.content, style);
        if (await fs.createExclusive(safePath, payload)) {
          return payload.length;
        }
        await fs.appendText(safePath, args.content);
        return Buffer.byteLength(args.content, 'utf8');
      }
      return this.overwrite(fs, safePath, args.content);
    };
    try {
      let bytesWritten: number;
      try {
        bytesWritten = await write();
      } catch (error) {
        if (!isHostFsNotFound(error) && !isHostFsNotDirectory(error)) throw error;
        const parentError = await this.ensureParentDirectory(fs, parent ?? dirname(safePath));
        if (parentError !== undefined) {
          return failedToolReturn(parentError);
        }
        bytesWritten = await write();
      }
      ctx.set({ note: FILE_MUTATION_NOTE });
      return textToolReturn(
        `${mode === 'append' ? 'Appended' : 'Wrote'} ${String(bytesWritten)} bytes to ${args.path}`,
      );
    } catch (error) {
      if (isHostFsNotFound(error)) {
        return failedToolReturn(`Failed to write ${args.path}: parent directory does not exist.`);
      }
      return failedToolReturn(error instanceof Error ? error.message : String(error));
    }
  }

  private async overwrite(
    fs: IHostFileSystem,
    safePath: string,
    content: string,
  ): Promise<number> {
    const style =
      (await this.sampleExistingStyle(fs, safePath)) ??
      (await resolveSiblingStyle(fs, safePath));
    return this.writeStyled(fs, safePath, content, style);
  }

  private async targetExists(fs: IHostFileSystem, safePath: string): Promise<boolean> {
    try {
      await fs.stat(safePath);
      return true;
    } catch (error) {
      return !isHostFsNotFound(error);
    }
  }

  private async writeStyled(
    fs: IHostFileSystem,
    safePath: string,
    content: string,
    style: ExistingFileStyle,
  ): Promise<number> {
    const { text, payload } = styleContent(content, style);
    if (style.bom === undefined || style.bom === 'none') {
      await fs.writeText(safePath, text);
      return payload.length;
    }
    await fs.writeBytes(safePath, payload);
    return payload.length;
  }

  private async sampleExistingStyle(
    fs: IHostFileSystem,
    safePath: string,
  ): Promise<ExistingFileStyle | undefined> {
    const readLimit = STYLE_SAMPLE_LIMIT + BOM_RESERVE_BYTES + 1;
    let head: Uint8Array;
    try {
      const stat = await fs.stat(safePath);
      if (!stat.isFile) {
        return NO_STYLE;
      }
      head = await fs.readBytes(safePath, readLimit);
    } catch (error) {
      return isHostFsNotFound(error) ? undefined : NO_STYLE;
    }
    const eof = head.length < readLimit;
    const { bom, body } = splitByteOrderMark(head);
    if (bom === undefined || bom === 'utf-8') {
      if (!isStrictlyValidUtf8(body, eof)) {
        return NO_STYLE;
      }
    } else if (!isStrictlyValidUtf16(body, bom, eof)) {
      return NO_STYLE;
    }
    const text = decodeUtfText(body, bom ?? 'utf-8');
    return { bom: bom ?? 'none', eol: dominantLineEnding(text, eof) };
  }

  private async ensureParentDirectory(
    fs: IHostFileSystem,
    parent: string,
  ): Promise<string | undefined> {
    let stat: HostFileStat;
    try {
      stat = await fs.stat(parent);
    } catch (error) {
      if (isHostFsNotFound(error)) {
        try {
          await fs.mkdir(parent, { recursive: true });
          return undefined;
        } catch (mkdirError) {
          return mkdirError instanceof Error ? mkdirError.message : String(mkdirError);
        }
      }
      return undefined;
    }
    if (!stat.isDirectory) {
      return `Parent path is not a directory: ${parent}.`;
    }
    return undefined;
  }
}
