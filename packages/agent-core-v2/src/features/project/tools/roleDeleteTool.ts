import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import type { AgentToolContext, AgentToolFields, NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, textToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { toInputJsonSchema } from '#/tool/input-schema';

import { ISessionProjectService } from '../projectSession';
import { IProjectStoreService } from '../projectStore';

export const RoleDeleteInputSchema = z.object({
  role: z.string().min(1).describe('Id or name of the role to delete.'),
});

export type RoleDeleteInput = z.infer<typeof RoleDeleteInputSchema>;

export interface IRoleDeleteTool extends NativeAgentTool<RoleDeleteInput> {
  readonly _serviceBrand: undefined;
}

export const IRoleDeleteTool = createDecorator<IRoleDeleteTool>('projectRoleDeleteTool');

const DESCRIPTION =
  'Delete a project role. Use it only when the user asks for it. Threads that were created with the role keep working.';

export class RoleDeleteTool implements IRoleDeleteTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'RoleDelete' as const;
  readonly description = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(RoleDeleteInputSchema);

  constructor(
    @ISessionProjectService private readonly sessionProject: ISessionProjectService,
    @IProjectStoreService private readonly store: IProjectStoreService,
  ) {}

  prepare({ args }: ToolPrepareContext<RoleDeleteInput>): ToolPreparation<AgentToolPrepared> {
    return {
      type: 'execute',
      prepared: {
        description: `Deleting role ${args.role}`,
        concurrencySafe: false,
        approvalRule: this.name,
      },
    };
  }

  async execute({
    args,
  }: ToolExecuteContext<RoleDeleteInput, AgentToolContext, AgentToolFields, AgentToolPrepared>): Promise<ToolReturn> {
    const projectId = this.sessionProject.projectId;
    if (projectId === undefined) return failedToolReturn('This session does not belong to a project.');
    try {
      const role = await this.store.readRole(projectId, args.role);
      if (role === undefined) return failedToolReturn(`There is no role "${args.role}".`);
      await this.store.deleteRole(projectId, role.id);
      return textToolReturn(JSON.stringify({ role_id: role.id, name: role.name }));
    } catch (error) {
      return failedToolReturn(error instanceof Error ? error.message : String(error));
    }
  }
}
