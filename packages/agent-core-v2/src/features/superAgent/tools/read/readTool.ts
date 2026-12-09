import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { toInputJsonSchema } from '#/tool/input-schema';
import {
  RepoMutations,
  ToolAccesses,
  ToolSideEffects,
  type ToolExecution,
} from '#/tool/toolContract';

import { ISuperAgentService } from '../../execution/superAgentService';
import { boundTicketId, renderTicket, stageText } from '../shared';
import {
  SUPERAGENT_READ_TOOL_NAME,
  SuperAgentReadInputSchema,
  type ISuperAgentReadTool,
  type SuperAgentReadInput,
} from './read';
import DESCRIPTION from './read.md?raw';

export const SUPERAGENT_NO_TICKETS = 'No superagent tickets are open.';

export class SuperAgentReadTool implements ISuperAgentReadTool {
  declare readonly _serviceBrand: undefined;
  readonly name = SUPERAGENT_READ_TOOL_NAME;
  readonly sideEffect = ToolSideEffects.read;
  readonly repoMutation = RepoMutations.none;
  readonly description: string = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(SuperAgentReadInputSchema);

  constructor(
    @ISuperAgentService private readonly service: ISuperAgentService,
    @ISessionMetadata private readonly metadata: ISessionMetadata,
  ) {}

  resolveExecution(args: SuperAgentReadInput): ToolExecution {
    return {
      description: 'Reading the superagent ticket and policy state',
      accesses: ToolAccesses.none(),
      approvalRule: this.name,
      execute: async () => {
        const ticketId = args.ticketId ?? (await boundTicketId(this.metadata));
        if (ticketId !== undefined) {
          const view = this.service.ticket(ticketId);
          if (view === undefined) {
            return { isError: true, output: `Unknown superagent ticket ${ticketId}.` };
          }
          const lines = [renderTicket(ticketId, view)];
          const diff = await this.service.worktreeDiff(ticketId).catch(() => undefined);
          if (diff !== undefined) {
            lines.push(
              `worktree diff: ${String(diff.files)} file(s), +${String(diff.insertions)} -${String(diff.deletions)}, ${String(diff.untracked)} untracked`,
            );
            if (diff.summary.length > 0) lines.push(diff.summary);
          }
          return { output: lines.join('\n') };
        }
        return { output: this.overview() };
      },
    };
  }

  private overview(): string {
    const policy = this.service.policy();
    const counts = this.service.status().tickets;
    const open = this.service
      .tickets({ limit: 200 })
      .filter((view) => view.ticket.ended === undefined)
      .slice(0, 20);
    const lines = [
      `policy ${policy.version} (mode ${policy.acceptMode}, rules ${String(policy.rules.length)})`,
      `tickets: ${String(counts.open)} open, ${String(counts.attention)} waiting for a person, ${String(counts.working)} working, ${String(counts.idle)} idle, ${String(counts.ended)} ended`,
    ];
    const spaces = this.service.spaces();
    const spaceNames = new Map(spaces.map((view) => [view.space.id, view.space.name]));
    if (spaces.length > 0) {
      lines.push('spaces:');
      for (const view of spaces.slice(0, 10)) {
        lines.push(
          `- ${view.space.id} (${view.space.name}): ${String(view.counts.open)} open`,
        );
      }
    }
    const working = this.service.workingState().slice(0, 10);
    if (working.length > 0) {
      lines.push('working state:');
      for (const entry of working) {
        lines.push(`- ${entry.id} [${entry.kind}] ${entry.text}`);
      }
    }
    if (open.length === 0) {
      lines.push(SUPERAGENT_NO_TICKETS);
      return lines.join('\n');
    }
    for (const view of open) {
      const attention = view.ticket.attention?.status === 'pending' ? ', needs a person' : '';
      const space =
        view.ticket.spaceId === undefined
          ? ''
          : ` [space ${spaceNames.get(view.ticket.spaceId) ?? view.ticket.spaceId}]`;
      lines.push(
        `- ${view.ticket.id}${space} [${stageText(view.stage)}${attention}]: ${view.ticket.title}`,
      );
    }
    return lines.join('\n');
  }
}
