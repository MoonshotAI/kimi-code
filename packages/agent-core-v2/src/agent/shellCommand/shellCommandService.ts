import { randomUUID } from 'node:crypto';

import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { userCancellationReason } from '#/_base/utils/abort';
import { escapeXml } from '#/_base/utils/xml-escape';
import { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import { loopUserEntry } from '#/agent/loop/userEntry';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IAgentToolResultTruncationService } from '#/agent/toolResultTruncation/toolResultTruncation';
import { AgentEvent2 } from '#/app/event/event2';
/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { LifecycleScope } from '#/app/scopes';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { Error2, ErrorCodes } from '#/errors';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { defineState } from '#/state/state';
import type { ToolUpdate } from '#/tool/toolContract';

import {
  IAgentShellCommandService,
  type RunShellCommandInput,
  type RunShellCommandResult,
} from './shellCommand';

export interface ShellOutputPayload {
  readonly agentId: string;
  readonly commandId: string;
  readonly update: ToolUpdate;
  readonly taskId?: string;
}

export class ShellOutput extends AgentEvent2<ShellOutputPayload> {
  static override readonly type = 'shell.output';
  static override readonly observable = true;
}
export interface ShellOutput extends ShellOutputPayload {}

export interface ShellStartedPayload {
  readonly agentId: string;
  readonly commandId: string;
  readonly taskId: string;
}

export class ShellStarted extends AgentEvent2<ShellStartedPayload> {
  static override readonly type = 'shell.started';
  static override readonly observable = true;
}
export interface ShellStarted extends ShellStartedPayload {}

export interface ShellCompletedPayload {
  readonly agentId: string;
  readonly commandId: string;
  readonly isError: boolean;
  readonly taskId?: string;
}

export class ShellCompleted extends AgentEvent2<ShellCompletedPayload> {
  static override readonly type = 'shell.completed';
  static override readonly observable = true;
}
export interface ShellCompleted extends ShellCompletedPayload {}

const SHELL_FOREGROUND_TIMEOUT_S = 2 * 60;

export const shellCommandTasksKey = defineState<Map<string, string>>(
  'shellCommand.tasks',
  () => new Map(),
);

export class AgentShellCommandService implements IAgentShellCommandService {
  declare readonly _serviceBrand: undefined;
  private readonly shellCommandControllers = new Map<string, AbortController>();

  constructor(
    @IAgentToolRegistryService private readonly toolRegistry: IAgentToolRegistryService,
    @IAgentContextMemoryService private readonly context: IAgentContextMemoryService,
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentStateService private readonly states: IAgentStateService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IAgentToolResultTruncationService private readonly truncation: IAgentToolResultTruncationService,
  ) {
    this.states.contributeState(shellCommandTasksKey);
  }

  private get shellCommandTasks(): Map<string, string> {
    return this.states.get(shellCommandTasksKey);
  }

  async run(input: RunShellCommandInput): Promise<RunShellCommandResult> {
    this.appendShellInput(input.command);

    const controller = new AbortController();
    if (input.commandId !== undefined) {
      this.shellCommandControllers.set(input.commandId, controller);
    }

    let stdout = '';
    let stderr = '';
    const startedAt = Date.now();
    let isError = false;
    let backgrounded = false;
    try {
      const bash = this.ensureBashTool();
      const execution = await bash.resolveExecution({
        command: input.command,
        timeout: SHELL_FOREGROUND_TIMEOUT_S,
      });
      if (execution.isError === true) {
        const output = typeof execution.output === 'string' ? execution.output : 'Command failed.';
        this.appendShellOutput('', output);
        isError = true;
        return { stdout: '', stderr: output, isError: true };
      }

      const result = await execution.execute({
        origin: 'shellCommand',
        turnId: -1,
        toolCallId: 'shell-command',
        signal: controller.signal,
        onUpdate: (update: ToolUpdate) => {
          if (update.kind === 'stdout') stdout += update.text ?? '';
          else if (update.kind === 'stderr') stderr += update.text ?? '';
          else return;
          if (input.commandId !== undefined) {
            void this.dispatcher.dispatch(
              new ShellOutput({
                agentId: this.scopeContext.agentId,
                commandId: input.commandId,
                update,
                taskId: this.shellCommandTasks.get(input.commandId),
              }),
            );
          }
        },
        onForegroundTaskStart: (taskId: string) => {
          if (input.commandId !== undefined) {
            this.shellCommandTasks.set(input.commandId, taskId);
            void this.dispatcher.dispatch(
              new ShellStarted({
                agentId: this.scopeContext.agentId,
                commandId: input.commandId,
                taskId,
              }),
            );
          }
        },
      });

      const shaped = await this.truncation.truncateForModel({
        result,
        toolName: 'Bash',
        toolCallId: input.commandId ?? randomUUID(),
      });
      isError = shaped.isError === true;
      if (typeof shaped.output === 'string' && shaped.output.startsWith('task_id: ')) {
        this.notifyBackgrounded(shaped.output);
        backgrounded = true;
        return { stdout: shaped.output, stderr: '', isError: false, backgrounded: true };
      }
      if (isError && stdout.length === 0 && stderr.length === 0) {
        stderr = typeof shaped.output === 'string' ? shaped.output : 'Command failed.';
        if (input.commandId !== undefined && stderr.length > 0) {
          void this.dispatcher.dispatch(
            new ShellOutput({
              agentId: this.scopeContext.agentId,
              commandId: input.commandId,
              update: { kind: 'stderr', text: stderr },
              taskId: this.shellCommandTasks.get(input.commandId),
            }),
          );
        }
      }
      if (input.commandId !== undefined) {
        void this.dispatcher.dispatch(
          new ShellCompleted({
            agentId: this.scopeContext.agentId,
            commandId: input.commandId,
            isError,
            taskId: this.shellCommandTasks.get(input.commandId),
          }),
        );
      }
      const injected =
        (isError !== true || shaped.truncated === true) && typeof shaped.output === 'string'
          ? shaped.output
          : stdout;
      this.appendShellOutput(injected, stderr, isError);
      return { stdout, stderr, isError };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      stderr += message;
      isError = true;
      if (input.commandId !== undefined) {
        if (message.length > 0) {
          void this.dispatcher.dispatch(
            new ShellOutput({
              agentId: this.scopeContext.agentId,
              commandId: input.commandId,
              update: { kind: 'stderr', text: message },
              taskId: this.shellCommandTasks.get(input.commandId),
            }),
          );
        }
        void this.dispatcher.dispatch(
          new ShellCompleted({
            agentId: this.scopeContext.agentId,
            commandId: input.commandId,
            isError: true,
            taskId: this.shellCommandTasks.get(input.commandId),
          }),
        );
      }
      this.appendShellOutput(stdout, stderr, true);
      return { stdout, stderr, isError: true };
    } finally {
      if (input.commandId !== undefined) {
        this.shellCommandControllers.delete(input.commandId);
        this.shellCommandTasks.delete(input.commandId);
      }
      this.telemetry.track2('shell_command_finished', {
        duration_ms: Date.now() - startedAt,
        is_error: isError,
        backgrounded,
      });
    }
  }

  cancel(commandId: string): void {
    this.shellCommandControllers.get(commandId)?.abort(userCancellationReason());
  }

  private ensureBashTool() {
    const bash = this.toolRegistry.resolve('Bash');
    if (bash === undefined) {
      throw new Error2(ErrorCodes.INTERNAL, 'Bash tool is not registered.');
    }
    return bash;
  }

  private appendShellInput(command: string): void {
    const text = `<bash-input>\n${escapeXml(command)}\n</bash-input>`;
    this.context.append({
      role: 'user',
      content: [{ type: 'text', text }],
      toolCalls: [],
      origin: { kind: 'shell_command', phase: 'input' },
    });
  }

  private appendShellOutput(stdout: string, stderr: string, isError?: boolean): void {
    const text = `<bash-stdout>${escapeXml(stdout)}</bash-stdout><bash-stderr>${escapeXml(stderr)}</bash-stderr>`;
    this.context.append({
      role: 'user',
      content: [{ type: 'text', text }],
      toolCalls: [],
      origin:
        isError === true
          ? { kind: 'shell_command', phase: 'output', isError: true }
          : { kind: 'shell_command', phase: 'output' },
    });
  }

  private notifyBackgrounded(output: string): void {
    this.loop.submit(
      loopUserEntry({
        message: { role: 'user', content: [{ type: 'text', text: output }] },
        meta: {
          origin: { kind: 'injection', variant: 'shell_command_backgrounded' } as PromptOrigin,
        },
      }),
      { steerIfActive: true },
    );
  }
}

registerScopedService(
  LifecycleScope.Agent,
  IAgentShellCommandService,
  AgentShellCommandService,
  ScopeActivation.OnScopeCreated,
  'shellCommand',
);
