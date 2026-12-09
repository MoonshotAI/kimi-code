import { statSync, watch, type FSWatcher } from 'node:fs';
import { stat, truncate } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import type { ToolOutputFile } from '@moonshot-ai/core/tool/types';

import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { IAgentTaskOutputService } from '#/agent/task/taskOutput';
import { resolveAgentTaskConfig } from '#/agent/task/configSection';
import { IConfigService } from '#/app/config/config';
import { LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import type { IHostProcess, IHostProcessService } from '#/os/interface/hostProcess';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { acquireOrWhenReady, pinnedGeneration, IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { EnvironmentWorkspaceView } from '#/environment/environmentWorkspaceView';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IBashParserService } from '#/app/bashParser/bashParser';
import { analyzeBashReadOnly } from '#/agent/permissionPolicy/policies/bash-read-only';
import {
  DEFAULT_TOOL_RESULT_MAX_CHARS,
  type ExecutableToolContext,
  type ExecutableToolResult,
  type ToolExecution,
} from '#/tool/toolContract';
import {
  type ToolOutputAccumulatorResult,
  ToolOutputAccumulator,
} from '#/tool/output-accumulator';
import { registerAgentToolService } from '#/agent/toolRegistry/toolContribution';
import { toInputJsonSchema } from '#/tool/input-schema';
import { literalRulePattern, matchesGlobRuleSubject } from '#/tool/rule-match';
import { renderPrompt } from '#/_base/utils/render-prompt';
import { sliceOnCodePointBoundary } from '#/_base/text/code-points';
import { isAbortError, userCancellationReason } from '#/_base/utils/abort';
import bashDescriptionTemplate from './bash.md?raw';
import {
  type BashInput,
  BashInputSchema,
  DEFAULT_BACKGROUND_TIMEOUT_S,
  DEFAULT_TIMEOUT_S,
  IBashTool,
  MAX_BACKGROUND_TIMEOUT_S,
  MAX_TIMEOUT_S,
} from './bash';

const MS_PER_SECOND = 1000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const OUTPUT_BUDGET_POLL_MS = 10;
const OUTPUT_LIMIT_FORCE_KILL_GRACE_MS = 250;
const SIGKILL_REAP_GRACE_MS = 500;
const FILE_DRAIN_POLL_MS = 20;

const READ_ONLY_PARSE_OPTIONS = { timeoutMs: 500, maxNodes: 10_000 } as const;

const BACKGROUND_GUIDANCE =
  'For long-running builds, tests, watchers, or servers that the conversation should not wait on, set `run_in_background=true` with a short `description`; the call returns a task ID. Set `disable_timeout=true` only when the task should run without a timeout. You are notified automatically when the task completes, so return control to the user instead of waiting on it. Use `TaskOutput` only for a non-blocking snapshot, and `TaskStop` only to cancel.';

const NO_BACKGROUND_GUIDANCE =
  'Background execution is disabled for this agent. Do not set `run_in_background=true`.';

const TIMEOUT_MOVES_TO_BACKGROUND =
  'Set `timeout` for possibly long-running commands. A foreground command that hits its timeout is moved to the background instead of being killed, and you are notified when it completes. The user can also move a running foreground command to the background at any time.';

const TIMEOUT_KILLS_WITH_BACKGROUND =
  'Set `timeout` for possibly long-running commands. A foreground command that hits its timeout is killed. The user can also move a running foreground command to the background at any time.';

const TIMEOUT_KILLS = 'Set `timeout` for possibly long-running commands. A command that hits its timeout is killed.';

interface BashStopContext {
  readonly reason: unknown;
  readonly abandon: (result?: ExecutableToolResult) => void;
}

function timeoutCapS(isBackground: boolean): number {
  return isBackground ? MAX_BACKGROUND_TIMEOUT_S : MAX_TIMEOUT_S;
}

function normalizeTimeoutMs(timeout: number | undefined, isBackground: boolean): number {
  const defaultSeconds = isBackground ? DEFAULT_BACKGROUND_TIMEOUT_S : DEFAULT_TIMEOUT_S;
  const value = timeout ?? defaultSeconds;
  return Math.min(value, timeoutCapS(isBackground)) * MS_PER_SECOND;
}

async function disposeProcess(proc: IHostProcess, keepOpenOutputStreams = false): Promise<void> {
  try {
    if (keepOpenOutputStreams) {
      await proc.dispose({ keepOpenOutputStreams: true });
    } else {
      await proc.dispose();
    }
  } catch {
  }
}

export class BashTool implements IBashTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'Bash' as const;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(BashInputSchema);

  constructor(
    @IAgentEnvironmentService private readonly environment: IAgentEnvironmentService,
    @ISessionContext private readonly ctx: ISessionContext,
    @ISessionWorkspaceContext private readonly workspaceCtx: ISessionWorkspaceContext,
    @IAgentToolExecutorService private readonly toolExecutor: IAgentToolExecutorService,
    @IAgentTaskOutputService private readonly taskOutputs: IAgentTaskOutputService,
    @IAgentToolPolicyService private readonly toolPolicy: IAgentToolPolicyService,
    @IConfigService private readonly config: IConfigService,
    @IBashParserService private readonly bashParser?: IBashParserService,
  ) {}

  private allowBackground(): boolean {
    return (
      this.toolPolicy.isToolActive('TaskList') &&
      this.toolPolicy.isToolActive('TaskOutput') &&
      this.toolPolicy.isToolActive('TaskStop')
    );
  }

  private autoBackgroundOnTimeout(): boolean {
    return resolveAgentTaskConfig(this.config)?.bashAutoBackgroundOnTimeout ?? true;
  }

  private detachTimeoutMs(): number {
    const configuredS = resolveAgentTaskConfig(this.config)?.bashTaskTimeoutS;
    if (configuredS === undefined) return DEFAULT_BACKGROUND_TIMEOUT_S * MS_PER_SECOND;
    return configuredS * MS_PER_SECOND;
  }

  get description(): string {
    const allowBackground = this.allowBackground();
    return renderPrompt(bashDescriptionTemplate, {
      SHELL_NAME: this.environment.inspect().host?.shellName ?? 'sh',
      TIMEOUT_GUIDANCE: !allowBackground
        ? TIMEOUT_KILLS
        : this.autoBackgroundOnTimeout()
          ? TIMEOUT_MOVES_TO_BACKGROUND
          : TIMEOUT_KILLS_WITH_BACKGROUND,
      BACKGROUND_GUIDANCE: allowBackground ? BACKGROUND_GUIDANCE : NO_BACKGROUND_GUIDANCE,
    });
  }

  resolveExecution(args: BashInput): ToolExecution {
    const expectedGeneration = this.reviewedGeneration();
    const preview = args.command.length > 50 ? `${args.command.slice(0, 50)}…` : args.command;
    let stop = ({ abandon }: BashStopContext): void => {
      abandon({ isError: true, output: 'Aborted before command started' });
    };
    return {
      description: args.run_in_background
        ? `Starting background: ${preview}`
        : `Running: ${preview}`,
      concurrencySafe: this.isConcurrencySafe(args.command),
      display: {
        kind: 'command',
        command: args.command,
        cwd: this.executionCwd(args),
        description: args.description,
        language: 'bash',
      },
      approvalRule: literalRulePattern(this.name, args.command),
      matchesRule: (ruleArgs) => matchesGlobRuleSubject(ruleArgs, args.command),
      stopping: (context) => stop?.(context),
      execute: (ctx) => this.execution(args, ctx, expectedGeneration, (next) => {
        stop = next;
      }),
    };
  }

  private isConcurrencySafe(command: string): boolean {
    if (this.bashParser === undefined) return false;
    const readOnly = analyzeBashReadOnly(this.bashParser.parse(command, READ_ONLY_PARSE_OPTIONS));
    if (readOnly.rejection !== undefined) return false;
    if (readOnly.hasRiskyWindowsArg !== true) return true;
    try {
      return this.environment.inspect().host?.pathClass !== 'win32';
    } catch {
      return false;
    }
  }

  private reviewedGeneration(): string | undefined {
    try {
      return pinnedGeneration(this.environment.inspect());
    } catch {
      return undefined;
    }
  }

  private executionCwd(args: BashInput): string {
    try {
      const view = new EnvironmentWorkspaceView(this.environment.inspect(), this.workspaceCtx);
      return view.resolve(args.cwd ?? view.workDir);
    } catch {
      return args.cwd ?? this.ctx.cwd;
    }
  }

  private spawn(
    processService: IHostProcessService,
    view: EnvironmentWorkspaceView,
    cwd: string | undefined,
    command: string,
    outputFile?: string,
  ): Promise<IHostProcess> {
    const env = view.host;
    const effectiveCwd = view.resolve(cwd ?? view.workDir);
    const shellCwd = view.shellPathBridge?.toShellPath(effectiveCwd) ?? effectiveCwd;
    const shellCommand = `cd ${shellQuote(shellCwd)} && ${command}`;
    const noninteractiveEnv: Record<string, string> = {
      NO_COLOR: '1',
      TERM: 'dumb',
      GIT_TERMINAL_PROMPT: process.env['GIT_TERMINAL_PROMPT'] ?? '0',
      SHELL: env.shellPath,
      KIMI_CODE_SESSION_ID: this.ctx.sessionId,
      KIMI_CODE_WORKSPACE_ID: this.ctx.workspaceId,
    };

    return processService.spawn(env.shellPath, ['-c', shellCommand], {
      cwd: effectiveCwd,
      env: noninteractiveEnv,
      ...(outputFile === undefined ? {} : { outputFile }),
    });
  }

  private async execution(
    args: BashInput,
    ctx: ExecutableToolContext,
    expectedGeneration: string | undefined,
    setStop: (stop: (context: BashStopContext) => void) => void,
  ): Promise<ExecutableToolResult> {
    const { signal, toolCallId, onForegroundTaskStart, taskId = toolCallId, write, prepareOutputFile, flush, set, detach, onDetach } = ctx;
    const validationError = this.validateRunRequest(args, signal);
    if (validationError !== undefined) return validationError;

    const startsInBackground = args.run_in_background === true;
    const foregroundTimeoutMs = normalizeTimeoutMs(args.timeout, false);
    const lease = await acquireOrWhenReady(this.environment, ['process']);
    if (expectedGeneration !== undefined && lease.environment.identity.generation !== expectedGeneration) {
      lease.dispose();
      return { isError: true, output: 'Environment changed before execution. Retry the tool call.' };
    }
    const view = new EnvironmentWorkspaceView(lease.environment, this.workspaceCtx);
    const command = view.host.osKind === 'Windows' ? rewriteWindowsNullRedirect(args.command) : args.command;
    const description = startsInBackground ? args.description!.trim() : foregroundDescription(args);
    const timeoutMs = startsInBackground
      ? args.disable_timeout
        ? undefined
        : args.timeout === undefined
          ? this.detachTimeoutMs()
          : normalizeTimeoutMs(args.timeout, true)
      : foregroundTimeoutMs;
    const builder = new ToolOutputAccumulator();
    let stopWhileStarting: BashStopContext | undefined;
    setStop((context) => {
      stopWhileStarting = context;
    });
    const useOutputFile =
      startsInBackground &&
      lease.environment.identity.environmentId === LOCAL_ENVIRONMENT_ID &&
      lease.environment.process?.supportsOutputFile === true;
    let outputTarget: ToolOutputFile | undefined;
    let unsubscribeOutput: (() => void) | undefined;
    let budgetMonitor: OutputFileBudgetMonitor | undefined;
    let outputLimitForceHandle: ReturnType<typeof setTimeout> | undefined;
    let spawnedProc: IHostProcess | undefined;
    let outputLimitTripped = false;
    let outputBytes = 0;
    let stopReason: string | undefined;
    let stopRequested = false;
    let termRequestedAt: number | undefined;
    const killForOutputLimit = (target: IHostProcess): void => {
      termRequestedAt ??= Date.now();
      void target.kill('SIGTERM').catch(() => {});
      if (outputLimitForceHandle !== undefined) return;
      outputLimitForceHandle = setTimeout(() => {
        outputLimitForceHandle = undefined;
        if (target.exitCode === null || target.isProcessGroupAlive?.() === true) {
          void target.kill('SIGKILL').catch(() => {});
        }
      }, OUTPUT_LIMIT_FORCE_KILL_GRACE_MS);
      outputLimitForceHandle.unref?.();
    };
    const tripOutputLimit = (): void => {
      if (outputLimitTripped) return;
      outputLimitTripped = true;
      stopReason = outputLimitReason();
      unsubscribeOutput?.();
      unsubscribeOutput = undefined;
      if (spawnedProc !== undefined) killForOutputLimit(spawnedProc);
    };
    const onProcessOutput = (_kind: 'stdout' | 'stderr', text: string): void => {
      outputBytes += Buffer.byteLength(text);
      if (!outputLimitTripped && outputBytes > MAX_OUTPUT_BYTES) {
        tripOutputLimit();
      }
      if (!outputLimitTripped) builder.write(text);
    };
    let proc: IHostProcess;
    try {
      outputTarget = useOutputFile ? await prepareOutputFile?.() : undefined;
      if (outputTarget !== undefined) {
        unsubscribeOutput = outputTarget.onAppend((chunk) => {
          if (chunk.length === 0) return;
          onProcessOutput('stdout', chunk);
        });
        budgetMonitor = monitorOutputFileBudget(outputTarget.path, MAX_OUTPUT_BYTES, tripOutputLimit);
      }
      proc = lease.track(
        await this.spawn(lease.environment.process!, view, args.cwd, command, outputTarget?.path),
        this.ctx.sessionId,
      );
      spawnedProc = proc;
      if (proc.outputFile === undefined) {
        unsubscribeOutput?.();
        unsubscribeOutput = undefined;
        budgetMonitor?.dispose();
        budgetMonitor = undefined;
      } else if (outputLimitTripped) {
        killForOutputLimit(proc);
      }
    } catch (error) {
      unsubscribeOutput?.();
      budgetMonitor?.dispose();
      if (outputLimitForceHandle !== undefined) clearTimeout(outputLimitForceHandle);
      lease.dispose();
      return {
        isError: true,
        output: error instanceof Error ? error.message : String(error),
      };
    }
    closeProcessStdin(proc);

    let detached = startsInBackground;
    let timedOut = false;
    let detachScenario: 'foreground_detached' | 'foreground_detached_by_user' = 'foreground_detached_by_user';
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    let forceHandle: ReturnType<typeof setTimeout> | undefined;
    const forceStop = async (): Promise<void> => {
      try {
        if (proc.exitCode === null || proc.isProcessGroupAlive?.() === true) await proc.kill('SIGKILL');
      } finally {
        await disposeProcess(proc);
        lease.dispose();
      }
    };
    const setFields = (status: 'running' | 'completed' | 'failed' | 'timed_out' | 'killed', exitCode: number | null): void => {
      set?.({
        task: {
          kind: 'process',
          description,
          command,
          pid: proc.pid,
          exitCode,
          parentToolCallId: toolCallId,
          timeoutMs,
          timedOut: status === 'timed_out' || undefined,
          stopReason,
        },
      });
    };
    const armTimeout = (duration: number | undefined): void => {
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
      timeoutHandle = undefined;
      if (duration === undefined || duration <= 0) return;
      timeoutHandle = setTimeout(() => {
        timeoutHandle = undefined;
        if (this.allowBackground() && this.autoBackgroundOnTimeout() && !detached) {
          detachScenario = 'foreground_detached';
          detached = true;
          const started = this.backgroundStartedResult(taskId, proc, description, {
            title: 'Command timed out and moved to background',
            brief: `Backgrounded ${taskId} after timeout`,
          }, builder, 'foreground_detached');
          detach?.(started.output, started.brief);
          armTimeout(this.detachTimeoutMs());
          return;
        }
        timedOut = true;
        termRequestedAt ??= Date.now();
        stopReason = 'Timed out';
        void proc.kill('SIGTERM').catch(() => {});
        const graceMs = resolveAgentTaskConfig(this.config)?.killGracePeriodMs ?? 5_000;
        if (forceHandle !== undefined) clearTimeout(forceHandle);
        forceHandle = setTimeout(() => {
          void forceStop();
        }, graceMs);
        forceHandle.unref?.();
      }, duration);
      timeoutHandle.unref?.();
    };
    const requestDetach = (output: string, scenario: 'background_started' | 'foreground_detached' | 'foreground_detached_by_user', brief?: string): void => {
      detached = true;
      detachScenario = scenario === 'background_started' ? 'foreground_detached_by_user' : scenario;
      detach?.(output, brief);
      if (scenario !== 'background_started') armTimeout(this.detachTimeoutMs());
    };
    onDetach?.(() => {
      if (!detached) armTimeout(this.detachTimeoutMs());
      detached = true;
      const started = this.backgroundStartedResult(
        taskId,
        proc,
        description,
        {
          title: 'Task moved to background by the user',
          brief: `Backgrounded ${taskId} by the user`,
        },
        builder,
        detachScenario,
      );
      return {
        content: [{ type: 'text', text: started.output }],
        brief: started.brief,
      };
    });
    const stop = ({ reason, abandon }: BashStopContext): void => {
      stopRequested = true;
      termRequestedAt ??= Date.now();
      if (typeof reason === 'string') stopReason = reason;
      else if (isAbortError(reason)) stopReason = userCancellationReason().message;
      else if (reason instanceof Error) stopReason = reason.message;
      void proc.kill('SIGTERM').catch(() => {});
      const graceMs = resolveAgentTaskConfig(this.config)?.killGracePeriodMs ?? 5_000;
      if (forceHandle !== undefined) clearTimeout(forceHandle);
      forceHandle = setTimeout(() => {
        void forceStop().finally(() => {
          setFields('killed', proc.exitCode);
          abandon();
        });
      }, graceMs);
      forceHandle.unref?.();
    };
    setStop(stop);
    if (stopWhileStarting !== undefined) stop(stopWhileStarting);

    if (!startsInBackground) onForegroundTaskStart?.(taskId);
    setFields('running', null);
    armTimeout(startsInBackground ? timeoutMs : foregroundTimeoutMs);
    try {
      if (startsInBackground) {
        const started = this.backgroundStartedResult(taskId, proc, description, {
          title: 'Background task started',
          brief: `Started ${taskId}`,
        });
        requestDetach(started.output, 'background_started', started.brief);
      }
      let status: 'completed' | 'failed' | 'timed_out' | 'killed';
      try {
        const outcome = await executeProcess(
          proc,
          signal,
          onProcessOutput,
          (text) => write?.(text),
          {
            flushOutput: async () => {
              await flush?.();
            },
            isStopping: () => timedOut || stopRequested,
            onSignalStop: () => {
              termRequestedAt ??= Date.now();
            },
            isOutputLimitTripped: () => outputLimitTripped,
            checkOutputBudget: () => {
              budgetMonitor?.checkNow();
              return outputLimitTripped;
            },
          },
        );
        status = timedOut
          ? 'timed_out'
          : outputLimitTripped
            ? 'failed'
            : outcome.exitCode === 0
              ? 'completed'
              : 'failed';
      } catch (error) {
        status = timedOut
          ? 'timed_out'
          : outputLimitTripped
            ? 'failed'
            : signal.aborted
              ? 'killed'
              : 'failed';
        if (!signal.aborted && stopReason === undefined && !(error instanceof ProcessExitError)) {
          stopReason = error instanceof Error ? error.message : String(error);
        }
      } finally {
        unsubscribeOutput?.();
        unsubscribeOutput = undefined;
        budgetMonitor?.dispose();
        budgetMonitor = undefined;
        if (timeoutHandle !== undefined) {
          clearTimeout(timeoutHandle);
          timeoutHandle = undefined;
        }
        if (forceHandle !== undefined) {
          clearTimeout(forceHandle);
          forceHandle = undefined;
        }
        if (outputLimitForceHandle !== undefined) {
          clearTimeout(outputLimitForceHandle);
          outputLimitForceHandle = undefined;
        }
        if (outputLimitTripped || timedOut || stopRequested || signal.aborted) {
          const graceMs = outputLimitTripped
            ? OUTPUT_LIMIT_FORCE_KILL_GRACE_MS
            : (resolveAgentTaskConfig(this.config)?.killGracePeriodMs ?? 5_000);
          const remainingGraceMs = termRequestedAt === undefined
            ? graceMs
            : Math.max(0, graceMs - (Date.now() - termRequestedAt));
          await ensureProcessGroupStopped(proc, remainingGraceMs);
        }
        if (outputLimitTripped && outputTarget !== undefined) {
          await truncateOutputFile(outputTarget.path, MAX_OUTPUT_BYTES);
        }
        lease.dispose();
      }
      setFields(status, proc.exitCode);
      return await this.completionResult(taskId, proc, builder, timeoutMs ?? foregroundTimeoutMs, {
        status,
        stopReason,
        exitCode: proc.exitCode,
      });
    } finally {
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
      if (forceHandle !== undefined) clearTimeout(forceHandle);
    }
  }

  private async completionResult(
    taskId: string,
    proc: IHostProcess,
    builder: ToolOutputAccumulator,
    foregroundTimeoutMs: number,
    current: {
      readonly status: 'completed' | 'failed' | 'timed_out' | 'killed';
      readonly stopReason?: string;
      readonly exitCode: number | null;
    },
  ): Promise<ExecutableToolResult> {
    const exitCode = current.exitCode;
    let result: ToolOutputAccumulatorResult;
    if (current.status === 'timed_out') {
      const timeoutLabel = formatTimeoutLabel(foregroundTimeoutMs);
      result = builder.error(`Command killed by timeout (${timeoutLabel})`, {
        brief: `Killed by timeout (${timeoutLabel})`,
      });
    } else if (
      current.status === 'killed' &&
      current.stopReason === userCancellationReason().message
    ) {
      result = builder.error('Interrupted by user', { brief: 'Interrupted by user' });
    } else if (
      (current.status === 'failed' || current.status === 'killed') &&
      current.stopReason !== undefined
    ) {
      result = builder.error(current.stopReason, { brief: current.stopReason });
    } else if (exitCode === 0) {
      result = builder.ok('Command executed successfully.');
    } else {
      if (builder.nChars === 0) builder.write(`Process exited with code ${String(exitCode)}`);
      result = builder.error(`Command failed with exit code: ${String(exitCode)}.`, {
        brief: `Failed with exit code: ${String(exitCode)}`,
      });
    }
    return this.addOutputReference(taskId, result, builder.totalChars);
  }

  private async addOutputReference(
    taskId: string,
    result: ToolOutputAccumulatorResult,
    totalChars: number,
  ): Promise<ExecutableToolResult> {
    if (totalChars <= DEFAULT_TOOL_RESULT_MAX_CHARS) return result;
    const output = await this.taskOutputs.readTaskOutputSnapshot(taskId, 0);
    if (output === undefined || output.outputPath.length === 0) return result;

    const taskOutputHint = this.allowBackground()
      ? `\nnext_step: Use TaskOutput(task_id="${taskId}") to query the task output.`
      : '';
    const taskInfo = `task_id: ${taskId}\noutput_size_bytes: ${String(output.outputSizeBytes)}${taskOutputHint}`;
    const existingSuffix = result.spill?.suffix;
    return {
      ...result,
      spill: {
        outputPath: output.outputPath,
        totalChars,
        suffix: existingSuffix !== undefined ? `${existingSuffix}\n${taskInfo}` : taskInfo,
      },
    };
  }

  private validateRunRequest(
    args: BashInput,
    signal: AbortSignal,
  ): ExecutableToolResult | undefined {
    if (signal.aborted) return { isError: true, output: 'Aborted before command started' };
    if (args.command.length === 0) return { isError: true, output: 'Command cannot be empty.' };
    if (args.run_in_background !== true) return undefined;
    if (!this.allowBackground()) {
      return {
        isError: true,
        output:
          'Background execution is not available for this agent because TaskOutput and TaskStop are not enabled.',
      };
    }
    if (!args.description?.trim()) {
      return {
        isError: true,
        output: 'description is required when run_in_background is true.',
      };
    }
    return undefined;
  }

  private backgroundStartedResult(
    taskId: string,
    proc: IHostProcess,
    description: string,
    labels: { title: string; brief: string },
    builder = new ToolOutputAccumulator(),
    scenario: 'background_started' | 'foreground_detached' | 'foreground_detached_by_user' = 'background_started',
  ): ExecutableToolResult & { readonly output: string; readonly brief: string } {
    const status = 'running';
    const detachedByUser = scenario === 'foreground_detached_by_user' ? 'detached_by_user: true\n' : '';
    const metadata =
      `task_id: ${taskId}\n` +
      `pid: ${String(proc.pid)}\n` +
      `description: ${description}\n` +
      `status: ${status}\n` +
      detachedByUser +
      `automatic_notification: true\n` +
      this.nextStepLines(scenario) +
      'human_shell_hint: The task is visible in the background-task panel.';

    const foregroundResult = builder.ok('');
    const retainedOutput = foregroundResult.output.length > 0 ? foregroundResult.output : '';
    const foregroundOutput = sliceOnCodePointBoundary(retainedOutput, DEFAULT_TOOL_RESULT_MAX_CHARS);
    let truncationNotice = '';
    if (foregroundOutput.length < retainedOutput.length) {
      const fullOutputHint = this.allowBackground()
        ? `use TaskOutput(task_id="${taskId}") to read the full output, including output produced after this message`
        : 'you will be automatically notified when it completes';
      truncationNotice =
        `\n[foreground output truncated: ${String(builder.totalChars)} characters were produced ` +
        `before this task moved to the background; only the first ${String(foregroundOutput.length)} are shown. ` +
        `The task is still running and its output keeps growing — ${fullOutputHint}.]`;
    }
    const result: ExecutableToolResult & {
      readonly brief: string;
      readonly output: string;
    } = {
      isError: false,
      output:
        foregroundOutput.length === 0
          ? metadata
          : `${metadata}\n\nforeground_output:\n${foregroundOutput}${truncationNotice}`,
      brief: labels.brief,
    };
    return result;
  }

  private nextStepLines(
    scenario: 'background_started' | 'foreground_detached' | 'foreground_detached_by_user',
  ): string {
    if (scenario === 'foreground_detached' || scenario === 'foreground_detached_by_user') {
      const avoid = this.allowBackground()
        ? 'do NOT wait, poll, or call TaskOutput on it'
        : 'do NOT wait or poll';
      const moved =
        scenario === 'foreground_detached_by_user'
          ? 'The user moved this task to the background.'
          : 'The task now runs in the background.';
      return (
        `next_step: ${moved} You will be automatically notified ` +
        `when it completes — ${avoid}; continue with your current work.\n`
      );
    }
    if (!this.allowBackground()) {
      return 'next_step: You will be automatically notified when it completes.\n';
    }
    return (
      'next_step: The completion arrives automatically in a later turn — do NOT wait, poll, ' +
      'or call TaskOutput on it; continue with your current work.\n' +
      'next_step: Use TaskStop only if the task must be cancelled.\n'
    );
  }
}

registerAgentToolService(IBashTool, BashTool, {
  name: 'Bash',
  domain: 'os/backends',
  requiredEnvironmentCapabilities: ['process'],
});

function formatTimeoutLabel(timeoutMs: number): string {
  return timeoutMs % 1000 === 0 ? `${String(timeoutMs / 1000)}s` : `${String(timeoutMs)}ms`;
}

function foregroundDescription(args: BashInput): string {
  const explicit = args.description?.trim();
  if (explicit !== undefined && explicit.length > 0) return explicit;
  const preview = args.command.length > 60 ? `${args.command.slice(0, 60)}…` : args.command;
  return `Bash: ${preview}`;
}

function closeProcessStdin(proc: IHostProcess): void {
  try {
    proc.stdin.end();
  } catch {
  }
}

function outputLimitReason(): string {
  return (
    'Output limit exceeded: the command produced more than 16 MiB and was ' +
    'terminated. Redirect large output to a file (e.g. `command > out.txt`) and ' +
    'inspect it in slices instead.'
  );
}

function shellQuote(s: string): string {
  return `'${s.replaceAll("'", "'\\''")}'`;
}

const WINDOWS_NUL_REDIRECT = /(\d?&?>+\s*)[Nn][Uu][Ll](?=\s|$|[|&;)\n])/g;

function rewriteWindowsNullRedirect(command: string): string {
  return command.replace(WINDOWS_NUL_REDIRECT, '$1/dev/null');
}

type ProcessOutputKind = 'stdout' | 'stderr';

const STREAM_DRAIN_GRACE_MS = 250;

interface OutputFileBudgetMonitor {
  checkNow(): void;
  dispose(): void;
}

function monitorOutputFileBudget(
  outputFile: string,
  maxBytes: number,
  onExceeded: () => void,
): OutputFileBudgetMonitor {
  let active = true;
  let watcher: FSWatcher | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;

  const dispose = (): void => {
    if (!active) return;
    active = false;
    const currentWatcher = watcher;
    watcher = undefined;
    try {
      currentWatcher?.close();
    } catch {
    }
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };

  const checkNow = (): void => {
    if (!active) return;
    try {
      if (statSync(outputFile).size > maxBytes) {
        dispose();
        onExceeded();
      }
    } catch {
    }
  };

  try {
    watcher = watch(outputFile, checkNow);
    watcher.on('error', () => {
      const currentWatcher = watcher;
      watcher = undefined;
      try {
        currentWatcher?.close();
      } catch {
      }
    });
    watcher.unref?.();
  } catch {
  }

  timer = setInterval(checkNow, OUTPUT_BUDGET_POLL_MS);
  timer.unref?.();
  checkNow();

  return { checkNow, dispose };
}

async function truncateOutputFile(path: string, maxBytes: number): Promise<void> {
  try {
    const info = await stat(path);
    if (info.size > maxBytes) await truncate(path, maxBytes);
  } catch {
  }
}

async function waitForDelayOrAbort(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (delayMs <= 0 || signal?.aborted === true) return;
  await new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, delayMs);
    timer.unref?.();
    signal?.addEventListener('abort', done, { once: true });
  });
}

async function waitUntilProcessGroupGone(proc: IHostProcess, maxMs: number): Promise<boolean> {
  if (proc.isProcessGroupAlive?.() !== true) return true;
  const deadline = Date.now() + maxMs;
  while (proc.isProcessGroupAlive()) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) return false;
    await waitForDelayOrAbort(Math.min(FILE_DRAIN_POLL_MS, remainingMs));
  }
  return true;
}

async function ensureProcessGroupStopped(proc: IHostProcess, graceMs: number): Promise<void> {
  if (await waitUntilProcessGroupGone(proc, graceMs)) return;
  await proc.kill('SIGKILL').catch(() => {});
  await waitUntilProcessGroupGone(proc, Math.min(Math.max(graceMs, SIGKILL_REAP_GRACE_MS), 1_000));
}

async function waitForOutputFileDrain(
  proc: IHostProcess,
  flushOutput: () => Promise<void>,
  signal: AbortSignal,
  shouldStop: () => boolean,
): Promise<void> {
  await flushOutput().catch(() => {});
  if (signal.aborted || shouldStop() || proc.isProcessGroupAlive?.() !== true) {
    return;
  }
  const deadline = Date.now() + STREAM_DRAIN_GRACE_MS;
  while (!signal.aborted && !shouldStop()) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;
    await waitForDelayOrAbort(Math.min(FILE_DRAIN_POLL_MS, remainingMs), signal);
    await flushOutput().catch(() => {});
    if (!proc.isProcessGroupAlive()) break;
  }
}

async function executeProcess(
  proc: IHostProcess,
  signal: AbortSignal,
  onOutput: (kind: ProcessOutputKind, text: string) => void,
  write: (text: string) => void,
  options: {
    readonly flushOutput: () => Promise<void>;
    readonly isStopping: () => boolean;
    readonly onSignalStop: () => void;
    readonly isOutputLimitTripped: () => boolean;
    readonly checkOutputBudget: () => boolean;
  },
): Promise<{ readonly exitCode: number | null }> {
  const requestStop = (): void => {
    options.onSignalStop();
    void proc.kill('SIGTERM').catch(() => {});
  };
  if (signal.aborted) requestStop();
  else signal.addEventListener('abort', requestStop, { once: true });

  if (proc.outputFile !== undefined) {
    try {
      const exitCode = await proc.wait();
      const shouldStopDrain = (): boolean => options.isStopping() || options.checkOutputBudget();
      if (!signal.aborted && !shouldStopDrain()) {
        await waitForOutputFileDrain(proc, options.flushOutput, signal, shouldStopDrain);
      } else if (!options.isOutputLimitTripped()) {
        await options.flushOutput().catch(() => {});
      }
      options.checkOutputBudget();
      signal.removeEventListener('abort', requestStop);
      if (signal.aborted) throw signal.reason;
      if (exitCode !== 0) throw new ProcessExitError(exitCode);
      return { exitCode };
    } catch (error) {
      if (!(error instanceof ProcessExitError)) {
        options.checkOutputBudget();
        if (!options.isOutputLimitTripped()) {
          await options.flushOutput().catch(() => {});
        }
      }
      signal.removeEventListener('abort', requestStop);
      throw error;
    } finally {
      await disposeProcess(proc);
    }
  }

  const forwardOutput = (kind: ProcessOutputKind, text: string): void => {
    if (text.length === 0) return;
    write(text);
    onOutput(kind, text);
  };
  const stdoutObserver = observeProcessStream(proc.stdout, 'stdout', signal, forwardOutput);
  const stderrObserver = observeProcessStream(proc.stderr, 'stderr', signal, forwardOutput);
  const streamDrained = Promise.all([stdoutObserver.promise, stderrObserver.promise]).then(() => undefined);
  void streamDrained.catch(() => {});

  let keepOpenOutputStreams = false;
  try {
    const exitCode = await proc.wait();
    const drained = await waitForStreamDrain(streamDrained);
    keepOpenOutputStreams = !drained && !signal.aborted && !options.isStopping();
    if (!drained) {
      stdoutObserver.detach();
      stderrObserver.detach();
    }
    signal.removeEventListener('abort', requestStop);
    if (signal.aborted) throw signal.reason;
    if (exitCode !== 0) throw new ProcessExitError(exitCode);
    return { exitCode };
  } catch (error) {
    if (!(error instanceof ProcessExitError)) {
      await waitForStreamDrainSettled(streamDrained);
      stdoutObserver.detach();
      stderrObserver.detach();
    }
    signal.removeEventListener('abort', requestStop);
    throw error;
  } finally {
    await disposeProcess(proc, keepOpenOutputStreams);
  }
}

function observeProcessStream(
  stream: Readable,
  kind: ProcessOutputKind,
  signal: AbortSignal,
  onChunk: (kind: ProcessOutputKind, text: string) => void,
): { readonly promise: Promise<void>; readonly detach: () => void } {
  stream.setEncoding('utf8');
  const onData = (chunk: string): void => {
    onChunk(kind, chunk);
  };
  stream.on('data', onData);

  let detach = (): void => {};
  const promise = new Promise<void>((resolve, reject) => {
    let ended = false;
    let settled = false;
    const cleanup = (): void => {
      stream.removeListener('data', onData);
      stream.removeListener('end', onEnd);
      stream.removeListener('close', onClose);
      stream.removeListener('error', onError);
    };
    const done = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const fail = (error: unknown): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    detach = done;
    const onEnd = (): void => {
      ended = true;
      done();
    };
    const onClose = (): void => {
      if (ended || signal.aborted) {
        done();
        return;
      }
      fail(createPrematureCloseError());
    };
    const onError = (error: Error): void => {
      if (signal.aborted) done();
      else fail(error);
    };
    stream.once('end', onEnd);
    stream.once('close', onClose);
    stream.once('error', onError);
  });
  return { promise, detach };
}

async function waitForStreamDrain(streamDrained: Promise<void>): Promise<boolean> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      streamDrained.then(() => true),
      new Promise<false>((resolve) => {
        timeout = setTimeout(() => {
          resolve(false);
        }, STREAM_DRAIN_GRACE_MS);
        timeout.unref?.();
      }),
    ]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

async function waitForStreamDrainSettled(streamDrained: Promise<void>): Promise<void> {
  try {
    await waitForStreamDrain(streamDrained);
  } catch {
  }
}

class ProcessExitError extends Error {
  constructor(readonly exitCode: number | null) {
    super(`Process exited with code ${exitCode}`);
    this.name = 'ProcessExitError';
  }
}

function createPrematureCloseError(): Error {
  const error = new Error('Premature close') as NodeJS.ErrnoException;
  error.code = 'ERR_STREAM_PREMATURE_CLOSE';
  return error;
}
