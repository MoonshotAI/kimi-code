import { createDecorator } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { toErrorMessage } from '#/_base/errors/errorMessage';
import type { ToolCall, UserMessage } from '@moonshot-ai/core/llm/message';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IEventDispatcher } from '#/state/eventDispatcher';

import { agentTaskInfo } from './handler';
import { TaskStarted, TaskTerminated } from './taskOps';
import { createTaskCompletionEntry, INLINE_OUTPUT_BYTES } from './taskOutput';
import type { AgentTaskInfo } from './types';
import { IAgentToolExecutorService, type AgentToolExecutionHandler } from '#/agent/toolExecutor/toolExecutor';

export interface AgentTaskNotificationSink {
  notify(entry: UserMessage): void;
  isSuppressed(taskId: string): boolean;
  isSuppressedOnRestore?(taskId: string): boolean;
  consumeSuppressed(taskId: string): boolean;
}

export interface DetachedToolTaskOptions {
  readonly notify?: boolean;
  readonly terminalNotificationSuppressed?: boolean;
}

export const IAgentTaskLifecycleBridge = createDecorator<AgentTaskLifecycleBridge>('agentTaskLifecycleBridge');

export class AgentTaskLifecycleBridge extends Service {
  declare readonly _serviceBrand: undefined;
  private readonly agentId: string;
  private notifications: AgentTaskNotificationSink | undefined;

  constructor(
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IAgentScopeContext scopeContext: IAgentScopeContext,
    @IAgentToolExecutorService private readonly toolExecutor?: IAgentToolExecutorService,
  ) {
    super();
    this.agentId = scopeContext.agentId;
  }

  bindNotifications(sink: AgentTaskNotificationSink): void {
    this.notifications = sink;
  }

  started(info: AgentTaskInfo): void {
    void this.dispatcher.dispatch(new TaskStarted({
      agentId: this.agentId,
      info: { ...info, status: 'running', endedAt: null },
    }));
  }

  terminated(info: AgentTaskInfo): void {
    const terminal = this.notifications?.isSuppressedOnRestore?.(info.taskId)
      ? { ...info, terminalNotificationSuppressed: true }
      : info;
    void this.dispatcher.dispatch(new TaskTerminated({ agentId: this.agentId, info: terminal }));
    this.notifications?.consumeSuppressed(info.taskId);
  }

  trackDetachedTool(
    call: ToolCall,
    handler: AgentToolExecutionHandler,
    options: DetachedToolTaskOptions = {},
  ): void {
    const tracked = handler.snapshot().fields.task !== undefined;
    if (tracked) this.started(this.withSuppression(agentTaskInfo(handler), options));
    const complete = (info: AgentTaskInfo): void => {
      const settled = this.withSuppression(info, options);
      const sink = this.notifications;
      const shouldNotify = tracked && options.notify !== false && sink !== undefined && !sink.isSuppressed(settled.taskId);
      if (tracked) this.terminated(settled);
      if (shouldNotify) this.notifyCompletion(sink, call.id, handler, settled);
      this.toolExecutor?.release(handler.taskId);
    };
    void handler.wait().then(
      () => complete(agentTaskInfo(handler)),
      (error: unknown) => complete({
        ...agentTaskInfo(handler),
        status: 'failed',
        endedAt: Date.now(),
        stopReason: toErrorMessage(error),
      }),
    );
  }

  private withSuppression(info: AgentTaskInfo, options: DetachedToolTaskOptions): AgentTaskInfo {
    return options.terminalNotificationSuppressed === true
      ? { ...info, terminalNotificationSuppressed: true }
      : info;
  }

  private notifyCompletion(
    sink: AgentTaskNotificationSink,
    toolCallId: string,
    handler: AgentToolExecutionHandler,
    info: AgentTaskInfo,
  ): void {
    const output = handler.output(info.kind === 'question' ? 16_000 : INLINE_OUTPUT_BYTES);
    const entry = createTaskCompletionEntry(info, toolCallId, {
      outputPath: output.path,
      outputSizeBytes: output.totalBytes,
      previewBytes: Buffer.byteLength(output.preview),
      truncated: output.truncated,
      fullOutputAvailable: output.path !== undefined,
      preview: output.preview,
    });
    sink.notify(entry);
  }
}
