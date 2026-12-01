import { toInputJsonSchema } from '#/tool/input-schema';
import {
  RepoMutations,
  ToolAccesses,
  ToolSideEffects,
  type ToolExecution,
} from '#/tool/toolContract';

import { IAgentSuperAgentModeService } from '../../mode/superAgentMode';
import {
  SUPERAGENT_MODE_EXIT_TOOL_NAME,
  SuperAgentModeExitInputSchema,
  type ISuperAgentModeExitTool,
  type SuperAgentModeExitInput,
} from './modeExit';
import DESCRIPTION from './modeExit.md?raw';

export class SuperAgentModeExitTool implements ISuperAgentModeExitTool {
  declare readonly _serviceBrand: undefined;
  readonly name = SUPERAGENT_MODE_EXIT_TOOL_NAME;
  readonly sideEffect = ToolSideEffects.read;
  readonly repoMutation = RepoMutations.none;
  readonly description: string = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(SuperAgentModeExitInputSchema);

  constructor(
    @IAgentSuperAgentModeService private readonly mode: IAgentSuperAgentModeService,
  ) {}

  resolveExecution(_args: SuperAgentModeExitInput): ToolExecution {
    return {
      description: 'Leaving SuperAgent mode',
      accesses: ToolAccesses.none(),
      approvalRule: this.name,
      execute: async () => {
        await this.mode.exit();
        return {
          output:
            'SuperAgent mode is off. Normal tools are restored; tickets and workers keep running.',
        };
      },
    };
  }
}
