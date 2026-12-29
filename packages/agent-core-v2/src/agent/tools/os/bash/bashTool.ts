import { open, stat, type FileHandle } from 'node:fs/promises';
import type { Readable } from 'node:stream';

import { CLOSED } from '@moonshot-ai/core/loop/contract/outcome';
import { textToolContent } from '@moonshot-ai/core/tool/tool-executor';
import type {
  ToolExecuteContext,
  ToolPrepareContext,
  ToolPreparation,
  ToolReturn,
  ToolStoppingContext,
} from '@moonshot-ai/core/tool/types';
import {
  type AgentToolContext,
  type AgentToolFields,
  IAgentToolExecutorService,
} from '#/agent/toolExecutor/toolExecutor';
import {
  stopPreparedTool,
  failedToolReturn,
  timedToolReturn,
  type AgentToolPrepared,
} from '#/agent/toolExecutor/toolPrepared';
import { IAgentTaskOutputService } from '#/features/task/agent/taskOutput';
import { resolveAgentTaskConfig } from '#/features/task/agent/configSection';
import { SessionClosedError } from '#/features/task/agent/task';
import { IConfigService } from '#/app/config/config';
import type { IHostProcess, IHostProcessService } from '#/os/interface/hostProcess';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { acquireOrWhenReady, pinnedGeneration, IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { EnvironmentWorkspaceView } from '#/environment/environmentWorkspaceView';
import { IBashParserService } from '#/app/bashParser/bashParser';
import { analyzeBashReadOnly } from '#/agent/permissionPolicy/policies/bash-read-only';
import {
  DEFAULT_TOOL_RESULT_MAX_CHARS,
  DEFAULT_TOOL_RESULT_MAX_RETAINED_CHARS,
} from '#/tool/toolContract';
import { ToolOutputAccumulator } from '#/tool/output-accumulator';
import { toInputJsonSchema } from '#/tool/input-schema';
import { literalRulePattern, matchesGlobRuleSubject } from '#/tool/rule-match';
import { Emitter, Event } from '#/_base/event';
import { renderPrompt } from '#/_base/utils/render-prompt';
import { sliceOnCodePointBoundary } from '@moonshot-ai/core/utils/code-points';
import { isAbortError, userCancellationReason } from '#/_base/utils/abort';
import bashDescriptionTemplate from './bash.md?raw';
import { trackCommandStop } from './commandStops';
import {
  BASH_INTERRUPTED_BY_USER,
  type BashInput,
  BashInputSchema,
  createBashInputSchema,
  DEFAULT_TIMEOUT_S,
  IBashTool,
  isBashUserCancellation,
  MAX_BACKGROUND_TIMEOUT_S,
  MAX_TIMEOUT_S,
} from './bash';

const MS_PER_SECOND = 1000;
const MAX_RELAY_OUTPUT_BYTES = 16 * 1024 * 1024;
const MAX_OUTPUT_FILE_BYTES = 5 * 1024 * 1024 * 1024;
const OUTPUT_FILE_SIZE_CHECK_MS = 5_000;

const READ_ONLY_PARSE_OPTIONS = { timeoutMs: 500, maxNodes: 10_000 } as const;

const BACKGROUND_GUIDANCE =
  'For long-running builds, tests, watchers, or servers that the conversation should not wait on, set `run_in_background=true` with a short `description`; the call returns a task ID. Background commands run without a timeout by default. You are notified automatically when the task completes. Use `TaskList` to check running tasks, `TaskOutput` to wait or read incremental output (`timeout: 0` for a snapshot), and `TaskStop` only to cancel. Do not use `&` or `nohup` for this: such processes are not tasks you can check or stop, and they end with the session.';

const DEFAULT_PARAMETERS = toInputJsonSchema(BashInputSchema);
const STOP_ON_TIMEOUT_PARAMETERS = toInputJsonSchema(createBashInputSchema(false));

const TIMEOUT_MOVES_TO_BACKGROUND =
  'Set `timeout` for possibly long-running commands. A foreground command that hits its timeout is moved to the background instead of being killed, and you are notified when it completes. The user can also move a running foreground command to the background at any time.';

const TIMEOUT_STOPS_COMMAND =
  'Set `timeout` for possibly long-running commands. A foreground command that hits its timeout is killed. The user can also move a running foreground command to the background at any time.';

interface BashStopContext {
  readonly reason: unknown;
  readonly abandon: (result?: ToolReturn) => void;
}

export interface BashPrepared extends AgentToolPrepared {
  readonly expectedGeneration: string | undefined;
  stop: (context: BashStopContext) => void;
}

function timeoutCapS(isBackground: boolean): number {
  return isBackground ? MAX_BACKGROUND_TIMEOUT_S : MAX_TIMEOUT_S;
}

function normalizeTimeoutMs(timeout: number | undefined, isBackground: boolean): number {
  const value = timeout ?? DEFAULT_TIMEOUT_S;
  return Math.min(value, timeoutCapS(isBackground)) * MS_PER_SECOND;
}

async function disposeProcess(proc: IHostProcess): Promise<void> {
  try {
    await proc.dispose();
  } catch {
  }
}

export class BashTool implements IBashTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'Bash' as const;

  constructor(
    @IAgentEnvironmentService private readonly environment: IAgentEnvironmentService,
    @ISessionContext private readonly ctx: ISessionContext,
    @ISessionWorkspaceContext private readonly workspaceCtx: ISessionWorkspaceContext,
    @IAgentToolExecutorService private readonly toolExecutor: IAgentToolExecutorService,
    @IAgentTaskOutputService private readonly taskOutputs: IAgentTaskOutputService,
    @IConfigService private readonly config: IConfigService,
    @IBashParserService private readonly bashParser?: IBashParserService,
  ) {}

  private autoBackgroundOnTimeout(): boolean {
    return resolveAgentTaskConfig(this.config)?.bashAutoBackgroundOnTimeout ?? true;
  }

  get parameters(): Record<string, unknown> {
    return this.autoBackgroundOnTimeout() ? DEFAULT_PARAMETERS : STOP_ON_TIMEOUT_PARAMETERS;
  }

  private detachTimeoutMs(): number {
    const configuredS = resolveAgentTaskConfig(this.config)?.bashTaskTimeoutS;
    if (configuredS === undefined) return 0;
    return configuredS * MS_PER_SECOND;
  }

  get description(): string {
    return renderPrompt(bashDescriptionTemplate, {
      SHELL_NAME: this.environment.inspect().host?.shellName ?? 'sh',
      TIMEOUT_GUIDANCE: this.autoBackgroundOnTimeout() ? TIMEOUT_MOVES_TO_BACKGROUND : TIMEOUT_STOPS_COMMAND,
      BACKGROUND_GUIDANCE,
    });
  }

  prepare({ args }: ToolPrepareContext<BashInput>): ToolPreparation<BashPrepared> {
    const expectedGeneration = this.reviewedGeneration();
    const preview = args.command.length > 50 ? `${args.command.slice(0, 50)}…` : args.command;
    return {
      type: 'execute',
      prepared: {
        expectedGeneration,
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
        matchesRule: (ruleArgs, decision) => matchesGlobRuleSubject(ruleArgs, args.command, decision),
        stop: ({ abandon }) => {
          abandon(failedToolReturn('Aborted before command started'));
        },
      },
    };
  }

  stopping(context: ToolStoppingContext<AgentToolFields, BashPrepared>): void {
    stopPreparedTool(context);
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
    outputFile: string | undefined,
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
      outputFile,
    });
  }

  async execute(
    ctx: ToolExecuteContext<BashInput, AgentToolContext, AgentToolFields, BashPrepared>,
  ): Promise<ToolReturn> {
    const { args, call, signal, taskId, prepared } = ctx;
    const toolCallId = call.id;
    const { expectedGeneration } = prepared;
    const validationError = this.validateRunRequest(args, signal);
    if (validationError !== undefined) return timedToolReturn(ctx, validationError);

    const startsInBackground = args.run_in_background === true;
    const foregroundTimeoutMs = normalizeTimeoutMs(args.timeout, false);
    const lease = await acquireOrWhenReady(this.environment, ['process']);
    if (expectedGeneration !== undefined && lease.environment.identity.generation !== expectedGeneration) {
      lease.dispose();
      return timedToolReturn(ctx, failedToolReturn('Environment changed before execution. Retry the tool call.'));
    }
    const view = new EnvironmentWorkspaceView(lease.environment, this.workspaceCtx);
    const command = view.host.osKind === 'Windows' ? rewriteWindowsNullRedirect(args.command) : args.command;
    const description = startsInBackground ? args.description!.trim() : foregroundDescription(args);
    const timeoutMs = startsInBackground
      ? args.timeout === undefined
        ? this.detachTimeoutMs()
        : normalizeTimeoutMs(args.timeout, true)
      : foregroundTimeoutMs;
    const candidateOutputFile = this.taskOutputs.openExternalFile === undefined
      ? undefined
      : this.taskOutputs.taskOutputPhysicalPath(taskId);
    const builder = new ToolOutputAccumulator();
    let stopWhileStarting: BashStopContext | undefined;
    prepared.stop = (context) => {
      stopWhileStarting = context;
    };
    let detached = startsInBackground;
    const detachedChanged = new Emitter<void>();
    const markDetached = (): void => {
      detached = true;
      detachedChanged.fire();
    };
    // Only a command that writes straight to its output file can outlive this process.
    const keepsRunning = (): boolean =>
      detached && proc.outputFile !== undefined && resolveAgentTaskConfig(this.config)?.keepAliveOnExit === true;
    const leavesRunning = (reason: unknown): boolean =>
      (reason === CLOSED || reason instanceof SessionClosedError) && keepsRunning();
    let proc: IHostProcess;
    try {
      proc = await this.spawn(lease.environment.process!, view, args.cwd, command, candidateOutputFile);
      proc = lease.track(
        proc,
        this.ctx.sessionId,
        {
          endLeftovers: resolveAgentTaskConfig(this.config)?.keepAliveOnExit !== true,
          keepOnExit: keepsRunning,
          onDidChangeKeepOnExit: Event.any(
            detachedChanged.event,
            Event.map(this.config.onDidSectionChange, () => undefined),
          ),
        },
      );
    } catch (error) {
      lease.dispose();
      return timedToolReturn(ctx, failedToolReturn(error instanceof Error ? error.message : String(error)));
    }
    closeProcessStdin(proc);

    const outputFile = proc.outputFile;
    const directOutput = outputFile !== undefined ? ctx.useOutputFile() : undefined;
    let timedOut = false;
    let stopReason: string | undefined;
    let leftRunning = false;
    let outputLimitTripped = false;
    let outputBytes = 0;
    let detachScenario: 'foreground_detached' | 'foreground_detached_by_user' = 'foreground_detached_by_user';
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    let forceHandle: ReturnType<typeof setTimeout> | undefined;
    let sizeHandle: ReturnType<typeof setInterval> | undefined;
    const onProcessOutput = (_kind: 'stdout' | 'stderr', text: string): void => {
      outputBytes += Buffer.byteLength(text);
      if (!outputLimitTripped && outputBytes > MAX_RELAY_OUTPUT_BYTES) {
        outputLimitTripped = true;
        stopReason = outputLimitReason();
        void proc.kill('SIGTERM').catch(() => {});
      }
      builder.write(text);
    };
    const onOutputFileSize = (size: number): void => {
      if (outputLimitTripped || proc.exitCode !== null || size <= MAX_OUTPUT_FILE_BYTES) return;
      outputLimitTripped = true;
      stopReason = outputFileLimitReason();
      void proc.kill('SIGTERM').catch(() => {});
    };
    const unfollow = outputFile !== undefined && directOutput?.follow !== undefined && !startsInBackground
      ? directOutput.follow(0, (text, offset) => {
          builder.write(text);
          directOutput.emit(text, offset);
        })
      : undefined;
    if (outputFile !== undefined) {
      sizeHandle = setInterval(() => {
        void stat(outputFile)
          .then((info) => onOutputFileSize(info.size))
          .catch(() => {});
      }, OUTPUT_FILE_SIZE_CHECK_MS);
      sizeHandle.unref?.();
    }
    let markEnded = (): void => {};
    const ended = new Promise<void>((resolve) => {
      markEnded = resolve;
    });
    const forceStop = async (): Promise<void> => {
      try {
        if (proc.exitCode === null) await proc.kill('SIGKILL');
      } finally {
        await disposeProcess(proc);
        lease.dispose();
        markEnded();
      }
    };
    const setFields = (status: 'running' | 'completed' | 'failed' | 'timed_out' | 'killed', exitCode: number | null): void => {
      ctx.set({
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
          leftRunning: leftRunning || undefined,
        },
      });
    };
    const armTimeout = (duration: number | undefined): void => {
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
      timeoutHandle = undefined;
      if (duration === undefined || duration <= 0) return;
      timeoutHandle = setTimeout(() => {
        timeoutHandle = undefined;
        if (!detached && this.autoBackgroundOnTimeout()) {
          detachScenario = 'foreground_detached';
          markDetached();
          unfollow?.();
          const started = this.backgroundStartedResult(taskId, proc, description, {
            title: 'Command timed out and moved to background',
            brief: `Backgrounded ${taskId} after timeout`,
          }, builder, 'foreground_detached');
          ctx.detach(started.output, { content: textToolContent(started.output), brief: started.brief });
          armTimeout(this.detachTimeoutMs());
          return;
        }
        timedOut = true;
        stopReason = 'Timed out';
        trackCommandStop(ended);
        void proc.kill('SIGTERM').catch(() => {});
        const graceMs = resolveAgentTaskConfig(this.config)?.killGracePeriodMs ?? 5_000;
        forceHandle = setTimeout(() => {
          void forceStop();
        }, graceMs);
        forceHandle.unref?.();
      }, duration);
      timeoutHandle.unref?.();
    };
    const requestDetach = (output: string, scenario: 'background_started' | 'foreground_detached' | 'foreground_detached_by_user', brief?: string): void => {
      markDetached();
      unfollow?.();
      detachScenario = scenario === 'background_started' ? 'foreground_detached_by_user' : scenario;
      ctx.detach(output, {
        content: textToolContent(output),
        ...(brief === undefined ? {} : { brief }),
      });
      if (scenario !== 'background_started') armTimeout(this.detachTimeoutMs());
    };
    ctx.onDetach(() => {
      if (!detached) armTimeout(this.detachTimeoutMs());
      markDetached();
      unfollow?.();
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
        content: textToolContent(started.output),
        brief: started.brief,
      };
    });
    const stop = ({ reason, abandon }: BashStopContext): void => {
      if (proc.exitCode === null && leavesRunning(reason)) {
        leftRunning = true;
        stopReason = view.host.osKind === 'Windows' ? KEPT_ON_WINDOWS : `The session closed and left this command running (pid ${String(proc.pid)}). It is no longer tracked; stop it with kill when it is not needed.`;
        setFields('running', null);
        proc.unref?.();
        lease.dispose();
        abandon();
        return;
      }
      if (!detached && isBashUserCancellation(reason)) {
        prepared.interruptionResult = (abort) => {
          if (builder.nChars === 0) return undefined;
          if (builder.nChars <= DEFAULT_TOOL_RESULT_MAX_CHARS) {
            return abort.type === 'abandoned' ? builder.error(abort.reason) : undefined;
          }
          const log = ctx.output(0);
          const saved = log.error === undefined && ctx.snapshot().outputError === undefined && log.totalBytes > 0;
          const notice = abort.type === 'stopped' ? BASH_INTERRUPTED_BY_USER : abort.reason;
          return {
            ...builder.error(''),
            spill: {
              totalChars: builder.totalChars,
              outputPath: saved ? log.path : undefined,
              separateNotice: ctx.context.origin === 'shellCommand' ? undefined : notice,
            },
          };
        };
      }
      if (typeof reason === 'string') stopReason = reason;
      else if (isAbortError(reason)) stopReason = userCancellationReason().message;
      else if (reason instanceof Error) stopReason = reason.message;
      trackCommandStop(ended);
      void proc.kill('SIGTERM').catch(() => {});
      const graceMs = resolveAgentTaskConfig(this.config)?.killGracePeriodMs ?? 5_000;
      forceHandle = setTimeout(() => {
        void forceStop().finally(() => {
          setFields('killed', proc.exitCode);
          abandon();
        });
      }, graceMs);
      forceHandle.unref?.();
    };
    prepared.stop = stop;
    if (stopWhileStarting !== undefined) stop(stopWhileStarting);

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
        const outcome = await executeProcess(proc, signal, onProcessOutput, (text) => {
          ctx.write(text);
        }, leavesRunning);
        status = timedOut ? 'timed_out' : outcome.exitCode === 0 ? 'completed' : 'failed';
      } catch (error) {
        status = timedOut ? 'timed_out' : signal.aborted ? 'killed' : 'failed';
        if (!signal.aborted && stopReason === undefined && !(error instanceof ProcessExitError)) {
          stopReason = error instanceof Error ? error.message : String(error);
        }
      } finally {
        await directOutput?.drain();
        unfollow?.();
        lease.dispose();
      }
      const resultBuilder = detached && outputFile !== undefined
        ? new ToolOutputAccumulator()
        : builder;
      const fileSizeBytes = resultBuilder === builder || outputFile === undefined
        ? 0
        : await hydrateBuilderFromFile(outputFile, resultBuilder);
      setFields(status, proc.exitCode);
      const result = await this.completionResult(
        ctx,
        taskId,
        proc,
        resultBuilder,
        timeoutMs,
        {
          status,
          stopReason,
          exitCode: proc.exitCode,
        },
        Math.max(resultBuilder.totalChars, fileSizeBytes),
      );
      return timedToolReturn(ctx, result);
    } finally {
      unfollow?.();
      if (sizeHandle !== undefined) clearInterval(sizeHandle);
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
      if (forceHandle !== undefined) clearTimeout(forceHandle);
      markEnded();
    }
  }

  private async completionResult(
    ctx: ToolExecuteContext<BashInput, AgentToolContext, AgentToolFields, BashPrepared>,
    taskId: string,
    proc: IHostProcess,
    builder: ToolOutputAccumulator,
    foregroundTimeoutMs: number,
    current: {
      readonly status: 'completed' | 'failed' | 'timed_out' | 'killed';
      readonly stopReason?: string;
      readonly exitCode: number | null;
    },
    totalChars = builder.totalChars,
  ): Promise<ToolReturn> {
    const exitCode = current.exitCode;
    const result = this.buildCompletionReturn(ctx, builder, foregroundTimeoutMs, current, exitCode);
    if (ctx.prepared.interruptionResult !== undefined) return result;
    return this.addOutputReference(ctx, taskId, result, totalChars);
  }

  private buildCompletionReturn(
    ctx: ToolExecuteContext<BashInput, AgentToolContext, AgentToolFields, BashPrepared>,
    builder: ToolOutputAccumulator,
    foregroundTimeoutMs: number,
    current: {
      readonly status: 'completed' | 'failed' | 'timed_out' | 'killed';
      readonly stopReason?: string;
    },
    exitCode: number | null,
  ): ToolReturn {
    if (current.status === 'timed_out') {
      const timeoutLabel = formatTimeoutLabel(foregroundTimeoutMs);
      return builder.toErrorToolReturn(ctx, `Command killed by timeout (${timeoutLabel})`, {
        brief: `Killed by timeout (${timeoutLabel})`,
      });
    }
    if (
      current.status === 'killed' &&
      current.stopReason === userCancellationReason().message
    ) {
      return builder.toErrorToolReturn(ctx, BASH_INTERRUPTED_BY_USER, { brief: BASH_INTERRUPTED_BY_USER });
    }
    if (
      (current.status === 'failed' || current.status === 'killed') &&
      current.stopReason !== undefined
    ) {
      return builder.toErrorToolReturn(ctx, current.stopReason, { brief: current.stopReason });
    }
    if (exitCode === 0) {
      return builder.toToolReturn(ctx, 'Command executed successfully.');
    }
    if (builder.nChars === 0) builder.write(`Process exited with code ${String(exitCode)}`);
    return builder.toErrorToolReturn(ctx, `Command failed with exit code: ${String(exitCode)}.`, {
      brief: `Failed with exit code: ${String(exitCode)}`,
    });
  }

  private async addOutputReference(
    ctx: ToolExecuteContext<BashInput, AgentToolContext, AgentToolFields, BashPrepared>,
    taskId: string,
    result: ToolReturn,
    totalChars: number,
  ): Promise<ToolReturn> {
    if (totalChars <= DEFAULT_TOOL_RESULT_MAX_CHARS) return result;
    const output = await this.taskOutputs.readTaskOutputSnapshot(taskId, 0);
    if (output === undefined || output.outputPath.length === 0) return result;

    const taskInfo =
      `task_id: ${taskId}\n` +
      `output_size_bytes: ${String(output.outputSizeBytes)}` +
      (ctx.snapshot().detached
        ? `\nnext_step: Use TaskOutput(task_id="${taskId}", timeout=0) to read incremental task output, or Read the output_path directly.`
        : '');
    const existingSuffix = ctx.fields().spill?.suffix;
    ctx.set({
      spill: {
        outputPath: output.outputPath,
        totalChars,
        suffix: existingSuffix !== undefined ? `${existingSuffix}\n${taskInfo}` : taskInfo,
      },
    });
    return result;
  }

  private validateRunRequest(
    args: BashInput,
    signal: AbortSignal,
  ): ToolReturn | undefined {
    if (signal.aborted) return failedToolReturn('Aborted before command started');
    if (args.command.length === 0) return failedToolReturn('Command cannot be empty.');
    if (args.run_in_background !== true) return undefined;
    if (!args.description?.trim()) {
      return failedToolReturn('description is required when run_in_background is true.');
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
  ): { readonly output: string; readonly brief: string } {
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
      truncationNotice =
        `\n[foreground output truncated: ${String(builder.totalChars)} characters were produced ` +
        `before this task moved to the background; only the first ${String(foregroundOutput.length)} are shown. ` +
        `The task is still running and its output keeps growing — use TaskOutput(task_id="${taskId}", timeout=0) ` +
        `to read incremental output, including output produced after this message.]`;
    }
    return {
      output:
        foregroundOutput.length === 0
          ? metadata
          : `${metadata}\n\nforeground_output:\n${foregroundOutput}${truncationNotice}`,
      brief: labels.brief,
    };
  }

  private nextStepLines(
    scenario: 'background_started' | 'foreground_detached' | 'foreground_detached_by_user',
  ): string {
    if (scenario === 'foreground_detached' || scenario === 'foreground_detached_by_user') {
      const moved =
        scenario === 'foreground_detached_by_user'
          ? 'The user moved this task to the background.'
          : 'The task now runs in the background.';
      return (
        `next_step: ${moved} You will be automatically notified ` +
        'when it completes — do NOT wait or poll it with TaskOutput; continue with your current work.\n'
      );
    }
    return (
      'next_step: The completion arrives automatically in a later turn — do NOT wait or poll it ' +
      'with TaskOutput right after starting; continue with your current work. Use TaskList to check current tasks, and TaskOutput only when you genuinely need its output or completion.\n' +
      'next_step: Use TaskStop only if the task must be cancelled.\n'
    );
  }
}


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

function outputFileLimitReason(): string {
  return 'Output limit exceeded: the command produced more than 5 GiB of output and was terminated.';
}

async function hydrateBuilderFromFile(path: string, builder: ToolOutputAccumulator): Promise<number> {
  let file: FileHandle | undefined;
  try {
    file = await open(path, 'r');
    const { size } = await file.stat();
    if (size === 0) return 0;
    const length = Math.min(size, DEFAULT_TOOL_RESULT_MAX_RETAINED_CHARS);
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await file.read(buffer, 0, length, 0);
    builder.write(buffer.subarray(0, bytesRead).toString('utf8'));
    return size;
  } catch {
    return 0;
  } finally {
    await file?.close();
  }
}

function shellQuote(s: string): string {
  return `'${s.replaceAll("'", "'\\''")}'`;
}

// `proc.pid` is Git Bash's launcher there, which ends with this process while the command goes on.
const KEPT_ON_WINDOWS =
  'The session closed and left this command running. It is no longer tracked. When it is not needed, find its Windows process ID by its port or command line, then stop it with `taskkill //T //F //PID <pid>`.';

const WINDOWS_NUL_REDIRECT = /(\d?&?>+\s*)[Nn][Uu][Ll](?=\s|$|[|&;)\n])/g;

function rewriteWindowsNullRedirect(command: string): string {
  return command.replace(WINDOWS_NUL_REDIRECT, '$1/dev/null');
}

type ProcessOutputKind = 'stdout' | 'stderr';

const STREAM_DRAIN_GRACE_MS = 250;

async function executeProcess(
  proc: IHostProcess,
  signal: AbortSignal,
  onOutput: (kind: ProcessOutputKind, text: string) => void,
  write: (text: string) => void,
  leavesRunning: (reason: unknown) => boolean,
): Promise<{ readonly exitCode: number | null }> {
  const forwardOutput = (kind: ProcessOutputKind, text: string): void => {
    if (text.length === 0) return;
    write(text);
    onOutput(kind, text);
  };
  const streamDrained = Promise.all([
    observeProcessStream(proc.stdout, 'stdout', signal, forwardOutput),
    observeProcessStream(proc.stderr, 'stderr', signal, forwardOutput),
  ]).then(() => undefined);
  void streamDrained.catch(() => {});

  const requestStop = (): void => {
    if (leavesRunning(signal.reason)) return;
    void proc.kill('SIGTERM').catch(() => {});
  };
  if (signal.aborted) requestStop();
  else signal.addEventListener('abort', requestStop, { once: true });

  try {
    const exitCode = await proc.wait();
    await waitForStreamDrain(streamDrained);
    signal.removeEventListener('abort', requestStop);
    if (signal.aborted) throw signal.reason;
    if (exitCode !== 0) throw new ProcessExitError(exitCode);
    return { exitCode };
  } catch (error) {
    await waitForStreamDrainSettled(streamDrained);
    signal.removeEventListener('abort', requestStop);
    throw error;
  } finally {
    await disposeProcess(proc);
  }
}

function observeProcessStream(
  stream: Readable,
  kind: ProcessOutputKind,
  signal: AbortSignal,
  onChunk: (kind: ProcessOutputKind, text: string) => void,
): Promise<void> {
  stream.setEncoding('utf8');
  const onData = (chunk: string): void => {
    onChunk(kind, chunk);
  };
  stream.on('data', onData);

  return new Promise<void>((resolve, reject) => {
    let ended = false;
    const cleanup = (): void => {
      stream.removeListener('data', onData);
      stream.removeListener('end', onEnd);
      stream.removeListener('close', onClose);
      stream.removeListener('error', onError);
    };
    const done = (): void => {
      cleanup();
      resolve();
    };
    const fail = (error: unknown): void => {
      cleanup();
      reject(error);
    };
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
}

async function waitForStreamDrain(streamDrained: Promise<void>): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      streamDrained,
      new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, STREAM_DRAIN_GRACE_MS);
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
