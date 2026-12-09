import { toInputJsonSchema } from '#/tool/input-schema';
import {
  RepoMutations,
  ToolAccesses,
  ToolSideEffects,
  type ToolExecution,
} from '#/tool/toolContract';

import type { WorkingStateScope } from '../../core/model';
import { describeSuperAgentError, ISuperAgentService } from '../../execution/superAgentService';
import {
  SUPERAGENT_REMEMBER_TOOL_NAME,
  SuperAgentRememberInputSchema,
  type ISuperAgentRememberTool,
  type SuperAgentRememberInput,
} from './remember';
import DESCRIPTION from './remember.md?raw';

export class SuperAgentRememberTool implements ISuperAgentRememberTool {
  declare readonly _serviceBrand: undefined;
  readonly name = SUPERAGENT_REMEMBER_TOOL_NAME;
  readonly sideEffect = ToolSideEffects.read;
  readonly repoMutation = RepoMutations.none;
  readonly description: string = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(SuperAgentRememberInputSchema);

  constructor(@ISuperAgentService private readonly service: ISuperAgentService) {}

  resolveExecution(args: SuperAgentRememberInput): ToolExecution {
    return {
      description: `Recording a ${args.kind} for superagent workers`,
      accesses: ToolAccesses.none(),
      approvalRule: this.name,
      execute: async () => {
        const scope = scopeOf(args);
        if (scope === undefined) {
          return {
            isError: true,
            output:
              'Scope ticket needs ticketId, scope thread needs threadKey, and scope space needs spaceId.',
          };
        }
        try {
          const entry = await this.service.rememberWorkingState({
            kind: args.kind,
            scope,
            text: args.text,
            ...(args.replaces === undefined ? {} : { replaces: args.replaces }),
            ...(args.expiresAt === undefined ? {} : { expiresAt: args.expiresAt }),
          });
          if (entry === undefined) {
            return {
              isError: true,
              output:
                'The entry was not recorded: the ledger is full, the text is invalid, or the expiry is in the past.',
            };
          }
          return { output: `Recorded ${entry.kind} ${entry.id}.` };
        } catch (error) {
          return { isError: true, output: describeSuperAgentError(error) };
        }
      },
    };
  }
}

function scopeOf(args: SuperAgentRememberInput): WorkingStateScope | undefined {
  if (args.scope === 'global') return { kind: 'global' };
  if (args.scope === 'ticket') {
    return args.ticketId === undefined ? undefined : { kind: 'ticket', ticketId: args.ticketId };
  }
  if (args.scope === 'space') {
    return args.spaceId === undefined ? undefined : { kind: 'space', spaceId: args.spaceId };
  }
  return args.threadKey === undefined
    ? undefined
    : { kind: 'thread', threadKey: args.threadKey };
}
