import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import type { AgentToolContext, AgentToolFields, NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, textToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { toInputJsonSchema } from '#/tool/input-schema';

import { PROJECT_COLORS } from '../projectRoles';
import { ISessionProjectService } from '../projectSession';
import { IProjectStoreService } from '../projectStore';
import type { ProjectColor, RoleFieldChange } from '../projectTypes';

export const RoleWriteInputSchema = z.object({
  role: z.string().min(1).optional().describe('Id or name of the role to change. Omit it to create a new role.'),
  name: z.string().min(1).max(60).optional().describe('Name shown to the user, e.g. "Code reviewer". Required for a new role.'),
  when_to_use: z.string().max(500).optional().describe('One sentence that says for which work to choose this role.'),
  model: z.string().optional().describe('Preferred model id. Call ListModels first. An empty string returns to the project default.'),
  thinking: z.string().optional().describe('Preferred thinking effort. An empty string returns to the project default.'),
  instructions: z
    .string()
    .optional()
    .describe('The complete instructions for threads with this role. They replace the present ones, so include everything that should stay.'),
  icon: z.string().optional().describe('Icon id. Leave it out unless the user asks for an icon.'),
  color: z.enum(PROJECT_COLORS as [ProjectColor, ...ProjectColor[]]).optional().describe('Color of the icon. Leave it out unless the user asks for a color.'),
});

export type RoleWriteInput = z.infer<typeof RoleWriteInputSchema>;

export interface IRoleWriteTool extends NativeAgentTool<RoleWriteInput> {
  readonly _serviceBrand: undefined;
}

export const IRoleWriteTool = createDecorator<IRoleWriteTool>('projectRoleWriteTool');

const DESCRIPTION =
  'Create a project role, or change one. Only the fields you pass change. The user sees each change with its text before and after. Threads created later with this role get the new text; existing threads keep theirs.';

export class RoleWriteTool implements IRoleWriteTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'RoleWrite' as const;
  readonly description = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(RoleWriteInputSchema);

  constructor(
    @ISessionProjectService private readonly sessionProject: ISessionProjectService,
    @IProjectStoreService private readonly store: IProjectStoreService,
  ) {}

  prepare({ args }: ToolPrepareContext<RoleWriteInput>): ToolPreparation<AgentToolPrepared> {
    return {
      type: 'execute',
      prepared: {
        description:
          args.role === undefined ? `Adding role ${args.name ?? ''}`.trim() : `Changing role ${args.role}`,
        concurrencySafe: false,
        approvalRule: this.name,
      },
    };
  }

  async execute({
    args,
  }: ToolExecuteContext<RoleWriteInput, AgentToolContext, AgentToolFields, AgentToolPrepared>): Promise<ToolReturn> {
    const projectId = this.sessionProject.projectId;
    if (projectId === undefined) return failedToolReturn('This session does not belong to a project.');
    if (args.role === undefined && args.name === undefined) {
      return failedToolReturn('A new role needs a name. To change a role, pass its id or name as `role`.');
    }
    try {
      const { role, created, changes } = await this.store.writeRole(projectId, args.role, {
        name: args.name,
        whenToUse: args.when_to_use,
        model: args.model,
        thinking: args.thinking,
        prompt: args.instructions,
        icon: args.icon,
        color: args.color,
      });
      return textToolReturn(
        JSON.stringify({
          role_id: role.id,
          name: role.name,
          created,
          changes: changes.map((change) => ({ ...change, field: wireField(change.field) })),
        }),
      );
    } catch (error) {
      return failedToolReturn(error instanceof Error ? error.message : String(error));
    }
  }
}

function wireField(field: RoleFieldChange['field']): string {
  return field === 'whenToUse' ? 'when_to_use' : field;
}
