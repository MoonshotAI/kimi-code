import { IAgentSpecRunService } from '#/features/spec/run/specRun';
import { toInputJsonSchema } from '#/tool/input-schema';
import { ToolSideEffects, type ToolExecution } from '#/tool/toolContract';

import {
  SpecRequestInstallInputSchema,
  type ISpecRequestInstallTool,
  type SpecRequestInstallInput,
} from './spec-request-install';

export class SpecRequestInstallTool implements ISpecRequestInstallTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'SpecRequestInstall' as const;
  readonly sideEffect = ToolSideEffects.read;
  readonly description = 'Block the spec run until the built TUI and desktop installer are installed.';
  readonly parameters: Record<string, unknown> = toInputJsonSchema(
    SpecRequestInstallInputSchema,
  );

  constructor(@IAgentSpecRunService private readonly run: IAgentSpecRunService) {}

  resolveExecution(args: SpecRequestInstallInput): ToolExecution {
    return {
      description: 'Requesting the local install step',
      approvalRule: this.name,
      execute: async () => {
        const reason =
          args.reason?.trim() === undefined || args.reason.trim() === ''
            ? 'Install the built TUI and desktop app, then resume the spec run.'
            : args.reason.trim();
        await this.run.block('install_pending', reason);
        return {
          output: [
            'The spec run is blocked with install_pending.',
            'Stop this session, run `bun scripts/install-local.mjs --install` in a new shell, then restart and run `/spec resume`.',
          ].join('\n'),
        };
      },
    };
  }
}
