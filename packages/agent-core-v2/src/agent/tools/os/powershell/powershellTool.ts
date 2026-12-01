import { access } from 'node:fs/promises';
import { homedir } from 'node:os';

import { renderPrompt } from '#/_base/utils/render-prompt';
import { acquireOrWhenReady, IAgentEnvironmentService, pinnedGeneration } from '#/agent/environmentBinding/agentEnvironment';
import { resolveAgentTaskConfig } from '#/agent/task/configSection';
import { IAgentTaskService } from '#/agent/task/task';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { registerAgentToolService } from '#/agent/toolRegistry/toolContribution';
import { IConfigService } from '#/app/config/config';
import { IFlagService } from '#/app/flag/flag';
import { EnvironmentWorkspaceView } from '#/environment/environmentWorkspaceView';
import { OPERATION_LOG_FLAG_ID } from '#/features/operationLog/flag';
import type { IHostProcess, IHostProcessService } from '#/os/interface/hostProcess';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { toInputJsonSchema } from '#/tool/input-schema';
import { ToolOutputAccumulator } from '#/tool/output-accumulator';
import { literalRulePattern, matchesGlobRuleSubject } from '#/tool/rule-match';
import {
  DEFAULT_TOOL_RESULT_MAX_CHARS,
  ToolSideEffects,
  type ExecutableToolResult,
  type ToolExecution,
  type ToolUpdate,
} from '#/tool/toolContract';

import {
  DEFAULT_BACKGROUND_TIMEOUT_S,
  DEFAULT_TIMEOUT_S,
  MAX_BACKGROUND_TIMEOUT_S,
  MAX_TIMEOUT_S,
} from '../bash/bash';
import { ProcessTask } from '../bash/process-task';
import {
  MS_PER_SECOND,
  ShellToolResults,
  foregroundDescription,
  killSpawnedProcess,
  normalizeTimeoutMs,
} from '../shell/shellToolResults';
import {
  IPowerShellTool,
  type PowerShellExecutable,
  type PowerShellInput,
  PowerShellInputSchema,
  buildPowerShellArgs,
  normalizePowerShellOutput,
  type PowerShellResolveDeps,
  resolvePowerShellExecutable,
} from './powershell';
import powerShellDescriptionTemplate from './powershell.md?raw';

export interface PowerShellToolOverrides {
  readonly resolveExecutable?: (deps: PowerShellResolveDeps) => Promise<PowerShellExecutable>;
}

function renderPowerShellDescription(): string {
  return renderPrompt(powerShellDescriptionTemplate, {
    DEFAULT_TIMEOUT_S,
    DEFAULT_BACKGROUND_TIMEOUT_S,
    MAX_TIMEOUT_S,
    MAX_BACKGROUND_TIMEOUT_S,
  });
}

function withoutBackgroundDescription(description: string): string {
  return description.replace(
    /\r?\n\r?\nIf `run_in_background=true`,[\s\S]*?point them to the background-task panel\./,
    '\n\nBackground execution is disabled for this agent. Do not set `run_in_background=true`.',
  );
}

function withoutAutoBackgroundOnTimeout(description: string): string {
  return description.replace(
    'a foreground call that hits its timeout is moved to the background instead of being killed.',
    'a foreground call that hits its timeout is killed.',
  );
}

export class PowerShellTool implements IPowerShellTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'PowerShell' as const;
  readonly sideEffect = ToolSideEffects.shell;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(PowerShellInputSchema);

  constructor(
    @IAgentEnvironmentService private readonly environment: IAgentEnvironmentService,
    @ISessionContext private readonly ctx: ISessionContext,
    @ISessionWorkspaceContext private readonly workspaceCtx: ISessionWorkspaceContext,
    @IAgentTaskService private readonly tasks: IAgentTaskService,
    @IAgentToolPolicyService private readonly toolPolicy: IAgentToolPolicyService,
    @IConfigService private readonly config: IConfigService,
    private readonly overrides: PowerShellToolOverrides = {},
    @IFlagService private readonly flags?: IFlagService,
  ) {
    this.results = new ShellToolResults(this.tasks, () => this.allowBackground());
  }

  private readonly results: ShellToolResults;

  private allowBackground(): boolean {
    return (
      this.flags?.enabled(OPERATION_LOG_FLAG_ID) !== true &&
      this.toolPolicy.isToolActive('TaskList') &&
      this.toolPolicy.isToolActive('TaskOutput') &&
      this.toolPolicy.isToolActive('TaskStop')
    );
  }

  private autoBackgroundOnTimeout(): boolean {
    if (this.flags?.enabled(OPERATION_LOG_FLAG_ID) === true) return false;
    return resolveAgentTaskConfig(this.config)?.bashAutoBackgroundOnTimeout ?? true;
  }

  private detachTimeoutMs(): number {
    const configuredS = resolveAgentTaskConfig(this.config)?.bashTaskTimeoutS;
    if (configuredS === undefined) return DEFAULT_BACKGROUND_TIMEOUT_S * MS_PER_SECOND;
    return configuredS * MS_PER_SECOND;
  }

  get description(): string {
    const rendered = renderPowerShellDescription();
    if (!this.allowBackground()) return withoutBackgroundDescription(rendered);
    if (!this.autoBackgroundOnTimeout()) return withoutAutoBackgroundOnTimeout(rendered);
    return rendered;
  }

  resolveExecution(args: PowerShellInput): ToolExecution {
    const expectedGeneration = this.reviewedGeneration();
    const preview = args.command.length > 50 ? `${args.command.slice(0, 50)}…` : args.command;
    return {
      description: args.run_in_background
        ? `Starting background: ${preview}`
        : `Running: ${preview}`,
      display: {
        kind: 'command',
        command: args.command,
        cwd: this.executionCwd(args),
        description: args.description,
      },
      approvalRule: literalRulePattern(this.name, args.command),
      matchesRule: (ruleArgs) => matchesGlobRuleSubject(ruleArgs, args.command),
      execute: ({ signal, onUpdate, onForegroundTaskStart, toolCallId }) =>
        this.execution(args, signal, toolCallId, onUpdate, onForegroundTaskStart, expectedGeneration),
    };
  }

  private reviewedGeneration(): string | undefined {
    try {
      return pinnedGeneration(this.environment.inspect());
    } catch {
      return undefined;
    }
  }

  private executionCwd(args: PowerShellInput): string {
    try {
      const view = new EnvironmentWorkspaceView(this.environment.inspect(), this.workspaceCtx);
      return view.resolve(args.cwd ?? view.workDir);
    } catch {
      return args.cwd ?? this.ctx.cwd;
    }
  }

  private resolveExecutableDeps(): PowerShellResolveDeps {
    return {
      env: process.env as Record<string, string | undefined>,
      osHomeDir: homedir(),
      isFile: async (path: string): Promise<boolean> => {
        try {
          await access(path);
          return true;
        } catch {
          return false;
        }
      },
    };
  }

  private async resolveExecutable(): Promise<PowerShellExecutable> {
    const resolver = this.overrides.resolveExecutable ?? resolvePowerShellExecutable;
    return resolver(this.resolveExecutableDeps());
  }

  private spawn(
    processService: IHostProcessService,
    effectiveCwd: string,
    script: string,
    exe: PowerShellExecutable,
  ): Promise<IHostProcess> {
    return processService.spawn(exe.path, buildPowerShellArgs(script), {
      cwd: effectiveCwd,
      env: {
        NO_COLOR: '1',
        POWERSHELL_TELEMETRY_OPTOUT: '1',
        POWERSHELL_UPDATECHECK_OPTOUT: '1',
      },
    });
  }

  private async execution(
    args: PowerShellInput,
    signal: AbortSignal,
    toolCallId: string,
    onUpdate?: (update: ToolUpdate) => void,
    onForegroundTaskStart?: (taskId: string) => void,
    expectedGeneration?: string,
  ): Promise<ExecutableToolResult> {
    const validationError = this.results.validateRunRequest(args, signal);
    if (validationError !== undefined) return validationError;

    const startsInBackground = args.run_in_background === true;
    const foregroundTimeoutMs = normalizeTimeoutMs(args.timeout, false);
    const lease = await acquireOrWhenReady(this.environment, ['process']);
    if (expectedGeneration !== undefined && lease.environment.identity.generation !== expectedGeneration) {
      lease.dispose();
      return { isError: true, output: 'Environment changed before execution. Retry the tool call.' };
    }
    const view = new EnvironmentWorkspaceView(lease.environment, this.workspaceCtx);
    const effectiveCwd = view.resolve(args.cwd ?? view.workDir);
    const description = startsInBackground
      ? args.description!.trim()
      : foregroundDescription('PowerShell', args.command, args.description);
    const timeoutMs = startsInBackground
      ? args.disable_timeout
        ? undefined
        : normalizeTimeoutMs(args.timeout, true)
      : foregroundTimeoutMs;

    const builder = new ToolOutputAccumulator();
    let proc: IHostProcess;
    let exe: PowerShellExecutable;
    try {
      exe = await this.resolveExecutable();
      proc = lease.track(
        await this.spawn(lease.environment.process!, effectiveCwd, args.command, exe),
        this.ctx.sessionId,
      );
    } catch (error) {
      lease.dispose();
      return {
        isError: true,
        output: error instanceof Error ? error.message : String(error),
      };
    }

    let collectForegroundOutput = !startsInBackground;
    let foregroundOutputPersisted = false;
    let foregroundTaskId: string | undefined;
    const onProcessOutput = startsInBackground
      ? undefined
      : (kind: 'stdout' | 'stderr', text: string): void => {
          if (!collectForegroundOutput) return;
          const normalized = normalizePowerShellOutput(text);
          onUpdate?.({ kind, text: normalized });
          builder.write(normalized);
          if (
            !foregroundOutputPersisted &&
            builder.totalChars > DEFAULT_TOOL_RESULT_MAX_CHARS &&
            foregroundTaskId !== undefined
          ) {
            this.tasks.persistOutput(foregroundTaskId);
            foregroundOutputPersisted = true;
          }
        };

    let taskId: string;
    try {
      taskId = this.tasks.registerTask(
        new ProcessTask(
          proc,
          args.command,
          description,
          onProcessOutput,
          () => lease.dispose(),
          toolCallId,
        ),
        {
          detached: startsInBackground,
          detachable: this.flags?.enabled(OPERATION_LOG_FLAG_ID) !== true,
          timeoutMs,
          detachTimeoutMs: this.detachTimeoutMs(),
          autoBackgroundOnTimeout: this.allowBackground() && this.autoBackgroundOnTimeout(),
          signal: startsInBackground ? undefined : signal,
        },
      );
      foregroundTaskId = startsInBackground ? undefined : taskId;
    } catch (error) {
      collectForegroundOutput = false;
      await killSpawnedProcess(proc);
      lease.dispose();
      return {
        isError: true,
        output: error instanceof Error ? error.message : String(error),
      };
    }

    if (!startsInBackground) onForegroundTaskStart?.(taskId);

    if (startsInBackground) {
      return this.results.backgroundStartedResult(taskId, proc, description, {
        title: 'Background task started',
        brief: `Started ${taskId}`,
      });
    }

    try {
      const release = await this.tasks.waitForForegroundRelease(taskId);
      if (release === 'detached' || release === 'timeout_detached') {
        collectForegroundOutput = false;
        const labels =
          release === 'timeout_detached'
            ? {
                title: 'Command timed out and moved to background',
                brief: `Backgrounded ${taskId} after timeout`,
              }
            : {
                title: 'Task moved to background by the user',
                brief: `Backgrounded ${taskId} by the user`,
              };
        return this.results.backgroundStartedResult(
          taskId,
          proc,
          description,
          labels,
          builder,
          release === 'timeout_detached' ? 'foreground_detached' : 'foreground_detached_by_user',
        );
      }

      return await this.results.foregroundCompletionResult(
        taskId,
        proc,
        builder,
        foregroundTimeoutMs,
      );
    } finally {
      collectForegroundOutput = false;
    }
  }
}

registerAgentToolService(IPowerShellTool, PowerShellTool, {
  name: 'PowerShell',
  domain: 'os/backends',
  requiredEnvironmentCapabilities: ['process'],
  when: () => process.platform === 'win32',
});
