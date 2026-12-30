import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import type { AgentToolContext, AgentToolFields, NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, textToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { toInputJsonSchema } from '#/tool/input-schema';

import { PROJECT_COLORS } from '../projectRoles';
import { MAX_ROLE_MODELS, PROJECT_TOOL_GROUPS, ROLE_TOOLS } from '../roleFields';
import { ISessionProjectService } from '../projectSession';
import { IProjectStoreService } from '../projectStore';
import type { ProjectColor, RoleFieldChange } from '../projectTypes';

const toolNameSchema = z
  .string()
  .min(1)
  .describe(
    `A group: ${PROJECT_TOOL_GROUPS.join(', ')}; or one tool: ${ROLE_TOOLS.map(({ name }) => name).join(', ')}.`,
  );

export const RoleWriteInputSchema = z.object({
  role: z.string().min(1).optional().describe('Id or name of the role to change. Omit it to create a new role.'),
  name: z.string().min(1).max(60).optional().describe('Name shown to the user, e.g. "Code reviewer". Required for a new role.'),
  when_to_use: z.string().max(500).optional().describe('One sentence that says for which work to choose this role.'),
  models: z
    .array(
      z.object({
        model: z.string().min(1).describe('Model id from ListModels.'),
        from: z.string().min(1).optional().describe('Lowest thinking effort a thread may use with this model; "off" is below all others where the model can do without thinking.'),
        to: z.string().min(1).optional().describe('Highest one. The same as `from` fixes it; leave both out for the default of the model.'),
      }),
    )
    .max(MAX_ROLE_MODELS)
    .optional()
    .describe('Models of the role: threads use the first entry and its thinking range and never switch models automatically. Extra entries only keep thinking ranges for those models. Replaces the whole list. Call ListModels first. An empty list returns to the project default.'),
  model: z.string().optional().describe('Short for `models` with one entry. An empty string returns to the project default.'),
  thinking: z.string().optional().describe('The one thinking effort for `model`. An empty string returns to the default.'),
  tools: z
    .object({
      off: z
        .array(toolNameSchema)
        .optional()
        .describe('Groups or single tools that threads with this role may not use any more, in addition to the present limits. With both "edit" and "commands" off they can change nothing in the workspace, by no tool; notes in the memory folder and results in Outcome stay allowed.'),
      allow: z
        .array(toolNameSchema)
        .optional()
        .describe('Groups or single tools to allow again, only when the user asks for it. Allowing one tool of a group that is off leaves the other tools of the group off.'),
      servers: z
        .record(z.string(), z.union([z.enum(['all', 'none']), z.array(z.string())]))
        .optional()
        .describe('By MCP server name: "all", "none" or the names of the allowed tools. Servers you do not name keep their choice.'),
      new_servers: z.boolean().optional().describe('Whether MCP servers that no choice was made for may be used.'),
    })
    .nullable()
    .optional()
    .describe('What threads with this role may use, only when the user wants to limit it. Only what you name changes; <project_roles> shows the present limits. null takes back every limit.'),
  instructions: z
    .string()
    .optional()
    .describe('The complete instructions for threads with this role. They replace the present ones, so include everything that should stay.'),
  icon: z
    .string()
    .optional()
    .describe(
      'Icon id, optional; leave it out unless the user asks for an icon. Any id from the app\'s icon list works, for example x-code, terminal, bug, x-pull, x-eye, todo, rocket, search, microscope, pencil, file-text, palette, x-database, server, cloud, chat, briefcase or leaf.',
    ),
  color: z
    .enum(PROJECT_COLORS as [ProjectColor, ...ProjectColor[]])
    .optional()
    .describe(`Color of the icon: ${PROJECT_COLORS.join(', ')}. Leave it out unless the user asks for a color.`),
});

export type RoleWriteInput = z.infer<typeof RoleWriteInputSchema>;

export interface IRoleWriteTool extends NativeAgentTool<RoleWriteInput> {
  readonly _serviceBrand: undefined;
}

export const IRoleWriteTool = createDecorator<IRoleWriteTool>('projectRoleWriteTool');

const DESCRIPTION =
  'Create a project role, or change one. Only the fields you pass change. The user sees each change with its text before and after. Threads created later with this role get the new text; existing threads keep theirs. A change of `tools` also applies to existing threads, from their next turn.';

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
        models: args.models,
        model: args.model,
        thinking: args.thinking,
        ...(args.tools === null ? { access: null } : {}),
        accessChange: args.tools
          ? { off: args.tools.off, allow: args.tools.allow, servers: args.tools.servers, newServers: args.tools.new_servers }
          : undefined,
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
