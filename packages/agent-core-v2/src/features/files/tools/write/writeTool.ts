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
} from '#/features/files/tools/fileMutation';
import { type HostFileStat, type IHostFileSystem } from '#/os/interface/hostFileSystem';
import { isHostFsNotDirectory, isHostFsNotFound } from '#/os/interface/hostFsErrors';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { IAgentPlanService } from '#/features/plan/plan';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { IAgentPermissionRulesService } from '#/features/permission/agent/permissionRules/permissionRules';
import { ToolAccesses } from '#/tool/toolContract';
import { toInputJsonSchema } from '#/tool/input-schema';
import { IWriteTool, WriteInputSchema, type WriteInput } from './write';
import WRITE_DESCRIPTION from './write.md?raw';

export type WritePrepared = FileMutationPrepared;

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
    @IAgentPermissionRulesService private readonly permissionRules?: IAgentPermissionRulesService,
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
      this.permissionRules,
    );
  }

  async execute(
    ctx: ToolExecuteContext<WriteInput, AgentToolContext, AgentToolFields, WritePrepared>,
  ): Promise<ToolReturn> {
    const { args, prepared } = ctx;
    return runFileMutation(
      prepared,
      ctx.signal,
      this.environment,
      this.planService,
      (fs, parent) => this.writeFile(ctx, fs, args, prepared.path, parent),
      (fs) => this.writeFile(ctx, fs, args, prepared.path),
    );
  }

  private async writeFile(
    ctx: { set(fields: Partial<AgentToolResultFields>): void },
    fs: IHostFileSystem,
    args: WriteInput,
    safePath: string,
    parent = dirname(safePath),
  ): Promise<ToolReturn> {
    const mode = args.mode ?? 'overwrite';
    const write = () => mode === 'append' ? fs.appendText(safePath, args.content) : fs.writeText(safePath, args.content);
    try {
      try {
        await write();
      } catch (error) {
        if (!isHostFsNotFound(error) && !isHostFsNotDirectory(error)) throw error;
        const parentError = await this.ensureParentDirectory(fs, parent);
        if (parentError !== undefined) {
          return failedToolReturn(parentError);
        }
        await write();
      }
      const bytesWritten = Buffer.byteLength(args.content, 'utf8');
      ctx.set({ note: FILE_MUTATION_NOTE });
      return textToolReturn(`${mode === 'append' ? 'Appended' : 'Wrote'} ${String(bytesWritten)} bytes to ${args.path}`);
    } catch (error) {
      if (isHostFsNotFound(error)) {
        return failedToolReturn(`Failed to write ${args.path}: parent directory does not exist.`);
      }
      return failedToolReturn(error instanceof Error ? error.message : String(error));
    }
  }

  private async ensureParentDirectory(fs: IHostFileSystem, parent: string): Promise<string | undefined> {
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
