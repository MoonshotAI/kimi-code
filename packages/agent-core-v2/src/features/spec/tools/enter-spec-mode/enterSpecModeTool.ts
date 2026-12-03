import { IAgentModeMutexService } from '#/agent/modeMutex/modeMutex';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IAgentSpecService, SPEC_PROGRESS_FILE, SPEC_REQUIRED_FILES } from '#/features/spec/spec';
import { toInputJsonSchema } from '#/tool/input-schema';
import { ToolSideEffects, type ToolExecution } from '#/tool/toolContract';

import type { IEnterSpecModeTool } from './enter-spec-mode';
import { EnterSpecModeInputSchema, type EnterSpecModeInput } from './enter-spec-mode';
import DESCRIPTION from './enter-spec-mode.md?raw';

export class EnterSpecModeTool implements IEnterSpecModeTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'EnterSpecMode' as const;
  readonly sideEffect = ToolSideEffects.read;
  readonly description: string = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(EnterSpecModeInputSchema);

  constructor(
    @IAgentSpecService private readonly spec: IAgentSpecService,
    @IAgentModeMutexService private readonly mutex: IAgentModeMutexService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
  ) {}

  resolveExecution(_args: EnterSpecModeInput): ToolExecution {
    return {
      description: 'Requesting to enter spec mode',
      approvalRule: this.name,
      execute: async () => {
        const before = await this.spec.status();
        if (before !== null) {
          return {
            isError: true,
            output: 'Spec mode is already active. Use ExitSpecMode when the spec is ready.',
          };
        }

        const previous = this.mutex.activeMode();
        try {
          await this.mutex.switchTo('spec');
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Failed to enter spec mode.';
          return { isError: true, output: `Failed to enter spec mode: ${message}` };
        }

        this.telemetry.track2('spec_enter_resolved', { outcome: 'accepted' });
        const after = await this.spec.status();
        return { output: enteredSpecModeMessage(after?.dir ?? null, previous) };
      },
    };
  }
}

function enteredSpecModeMessage(specDir: string | null, evicted: string | null): string {
  const eviction = evicted === null ? [] : [`Left ${evicted} mode to enter spec mode.`, ''];

  if (specDir === null) {
    return [
      ...eviction,
      'Spec mode is now active.',
      '',
      'Write the requirements, design and tasks documents, then call ExitSpecMode for approval.',
      'No spec directory path is available in this host, so writes cannot be authorised.',
    ].join('\n');
  }

  return [
    ...eviction,
    'Spec mode is now active. Your workflow:',
    '',
    `Spec directory: ${specDir}`,
    '',
    '1. Investigate with read-only tools (Read, Grep, Glob). Use Bash only when needed.',
    '2. Write the requirements document — what to build, and what is out of scope.',
    '3. Write the design document — how to build it, and which alternatives you rejected.',
    '4. Write the tasks document — each task with acceptance criteria that can be checked.',
    '5. Call ExitSpecMode for approval.',
    '',
    'Writes are restricted to the spec directory until the user approves the spec; every write outside it is rejected.',
    `Write ${SPEC_REQUIRED_FILES.join(', ')} there; add ${SPEC_PROGRESS_FILE} only when the spec or the user explicitly asks for it.`,
  ].join('\n');
}
