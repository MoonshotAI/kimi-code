import { toInputJsonSchema } from '#/tool/input-schema';
import {
  RepoMutations,
  ToolAccesses,
  ToolSideEffects,
  type ToolExecution,
} from '#/tool/toolContract';

import { describeSuperAgentError, ISuperAgentService } from '../../execution/superAgentService';
import {
  SUPERAGENT_SPACE_TOOL_NAME,
  SuperAgentSpaceInputSchema,
  type ISuperAgentSpaceTool,
  type SuperAgentSpaceInput,
} from './space';
import DESCRIPTION from './space.md?raw';

export class SuperAgentSpaceTool implements ISuperAgentSpaceTool {
  declare readonly _serviceBrand: undefined;
  readonly name = SUPERAGENT_SPACE_TOOL_NAME;
  readonly sideEffect = ToolSideEffects.read;
  readonly repoMutation = RepoMutations.none;
  readonly description: string = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(SuperAgentSpaceInputSchema);

  constructor(@ISuperAgentService private readonly service: ISuperAgentService) {}

  resolveExecution(args: SuperAgentSpaceInput): ToolExecution {
    return {
      description: `Superagent space ${args.action}`,
      accesses: ToolAccesses.none(),
      approvalRule: this.name,
      execute: async () => {
        try {
          if (args.action === 'list') return { output: this.list() };
          if (args.action === 'get') {
            const view = this.resolve(args.space);
            if (view === undefined) {
              return { isError: true, output: `Unknown superagent space ${args.space ?? ''}.` };
            }
            return { output: this.get(view) };
          }
          if (args.action === 'context') {
            const view = this.resolve(args.space);
            if (view === undefined) {
              return { isError: true, output: `Unknown superagent space ${args.space ?? ''}.` };
            }
            const result = this.service.spaceContext(view.space.id);
            if (result.status !== 'read') {
              return { isError: true, output: `Space ${view.space.id} context is unavailable.` };
            }
            return {
              output: [
                `space ${view.space.id} context (revision ${result.revision}):`,
                result.context ?? '(empty)',
              ].join('\n'),
            };
          }
          if (args.action === 'create') {
            if (args.name === undefined) {
              return { isError: true, output: 'Creating a space needs a name.' };
            }
            const result = await this.service.createSpace({
              name: args.name,
              ...(args.goal === undefined ? {} : { goal: args.goal }),
              ...(args.projects === undefined ? {} : { projects: args.projects }),
              ...(args.context === undefined ? {} : { context: args.context }),
            });
            if (result.status === 'refused') {
              return { isError: true, output: `The space was not created: ${result.reason}.` };
            }
            return { output: `Space ${result.space.id} (${result.space.name}) created.` };
          }
          const view = this.resolve(args.space);
          if (view === undefined) {
            return { isError: true, output: `Unknown superagent space ${args.space ?? ''}.` };
          }
          if (args.action === 'context-write') {
            if (args.context === undefined || args.revision === undefined) {
              return {
                isError: true,
                output: 'Writing space context needs context and the revision from a context read.',
              };
            }
            const result = await this.service.writeSpaceContext(
              view.space.id,
              args.context,
              args.revision,
            );
            if (result.status === 'refused') {
              const reason =
                result.reason === 'revision'
                  ? 'the revision changed; read the context again'
                  : result.reason;
              return { isError: true, output: `The context was not written: ${reason}.` };
            }
            return {
              output: `Space ${view.space.id} context written (revision ${result.revision}).`,
            };
          }
          if (
            args.name === undefined &&
            args.goal === undefined &&
            args.projects === undefined &&
            args.context === undefined
          ) {
            return {
              isError: true,
              output: 'Updating a space needs at least one of name, goal, projects or context.',
            };
          }
          const result = await this.service.updateSpace(view.space.id, {
            ...(args.name === undefined ? {} : { name: args.name }),
            ...(args.goal === undefined ? {} : { goal: args.goal }),
            ...(args.projects === undefined ? {} : { projects: args.projects }),
            ...(args.context === undefined ? {} : { context: args.context }),
          });
          if (result.status === 'refused') {
            return { isError: true, output: `The space was not updated: ${result.reason}.` };
          }
          return { output: `Space ${result.space.id} (${result.space.name}) updated.` };
        } catch (error) {
          return { isError: true, output: describeSuperAgentError(error) };
        }
      },
    };
  }

  private resolve(ref: string | undefined) {
    const key = ref?.trim().toLowerCase();
    if (key === undefined || key.length === 0) return;
    return this.service
      .spaces()
      .find(
        (view) =>
          view.space.id.toLowerCase() === key || view.space.name.trim().toLowerCase() === key,
      );
  }

  private list(): string {
    const spaces = this.service.spaces();
    if (spaces.length === 0) return 'No superagent spaces exist yet.';
    const lines = ['superagent spaces:'];
    for (const view of spaces) {
      const goal = view.space.goal === undefined ? '' : ` — ${view.space.goal}`;
      lines.push(
        `- ${view.space.id} (${view.space.name}): ${String(view.counts.open)} open, ${String(view.counts.ended)} ended${goal}`,
      );
    }
    return lines.join('\n');
  }

  private get(view: NonNullable<ReturnType<SuperAgentSpaceTool['resolve']>>): string {
    const space = view.space;
    const lines = [
      `space ${space.id}: ${space.name}`,
      `tickets: ${String(view.counts.open)} open, ${String(view.counts.ended)} ended`,
    ];
    if (space.goal !== undefined) lines.push(`goal: ${space.goal}`);
    if (space.projects !== undefined && space.projects.length > 0) {
      lines.push(`projects: ${space.projects.join(', ')}`);
    }
    if (space.context !== undefined) lines.push(`context: ${space.context}`);
    const open = this.service
      .tickets({ limit: 200 })
      .filter((ticket) => ticket.ticket.spaceId === space.id && ticket.ticket.ended === undefined)
      .slice(0, 20);
    for (const ticket of open) {
      lines.push(`- ${ticket.ticket.id}: ${ticket.ticket.title}`);
    }
    return lines.join('\n');
  }
}
