import type { ToolResult } from '@moonshot-ai/core/tool/types';
import { toDisposable, type IDisposable } from '#/_base/di/lifecycle';
import { Service } from '#/_base/di/service';
import { IAgentTaskOutputService } from '#/features/task/agent/taskOutput';
import { IAgentToolDedupeService } from '#/agent/toolDedupe/toolDedupe';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IAgentExternalHooksService } from '#/features/externalHooks/agent/agentExternalHooks';
import { IAgentToolSelectService } from '#/features/toolSelect/toolSelect';

import { IAgentToolExecutorService, type AgentToolAfterContext } from './toolExecutor';
import {
  hasSettledToolResult,
  isSyntheticToolResult,
  nativeToolDurationMs,
  writeSettledOpenFields,
} from './toolPrepared';
import {
  didExecuteContextOf,
  normalizeToolResultData,
  openFieldsFromResultData,
  rejectedToolResult,
  toolResultDataOf,
  toolResultDataToToolResult,
  type AgentToolResultData,
} from './toolResult';
import { defaultToolResultLimiter, preserveInTaskOutputs } from './toolResultLimit';
import { IAgentToolResultPipelineService, type AgentToolResultReplacement } from './toolResultPipeline';

export class AgentToolResultPipelineService extends Service implements IAgentToolResultPipelineService {
  declare readonly _serviceBrand: undefined;

  private readonly replacements = new Set<AgentToolResultReplacement>();

  constructor(
    @IAgentToolExecutorService private readonly toolExecutor: IAgentToolExecutorService,
    @IAgentToolRegistryService private readonly toolRegistry: IAgentToolRegistryService,
    @IAgentTaskOutputService private readonly taskOutputs: IAgentTaskOutputService,
    @IAgentToolSelectService private readonly toolSelect: IAgentToolSelectService,
    @IAgentToolDedupeService private readonly toolDedupe: IAgentToolDedupeService,
    @IAgentExternalHooksService private readonly externalHooks: IAgentExternalHooksService,
  ) {
    super();
    this._register(toolExecutor.registerResultSettler((context) => this.settle(context)));
  }

  registerResultReplacement(replace: AgentToolResultReplacement): IDisposable {
    this.replacements.add(replace);
    return toDisposable(() => {
      this.replacements.delete(replace);
    });
  }

  private applyReplacements(context: AgentToolAfterContext, result: ToolResult): ToolResult {
    let current = result;
    for (const replace of this.replacements) {
      current = replace(context, current) ?? current;
    }
    return current;
  }

  private async settle(context: AgentToolAfterContext): Promise<ToolResult> {
    let current = context.result;
    if (current.outcome.type === 'failed' && current.outcome.error.phase === 'resolve') {
      const text = this.toolSelect.describeMissingTool?.(context.call.name);
      if (text !== undefined) current = rejectedToolResult(context, text);
    }
    const snapshot = this.toolExecutor.handler(context.taskId)?.snapshot();
    const hasResult = hasSettledToolResult(current);
    const working: AgentToolAfterContext = { ...context, result: current };
    const partial = current.outcome.type === 'aborted'
      ? context.prepared?.interruptionResult?.(current.outcome.error)
      : undefined;
    let data: AgentToolResultData = partial ?? toolResultDataOf(working, hasResult);
    data = await this.toolDedupe.settleResult?.(
      context.call.id,
      context.call.name,
      context.args,
      data,
      context.context.trace,
    ) ?? data;
    const replacedOutput = await this.externalHooks.rewriteToolOutput?.(
      didExecuteContextOf(working, data, isSyntheticToolResult(snapshot, current)),
      context.context.steerSignal,
    );
    if (replacedOutput !== undefined) data = { ...data, output: replacedOutput };

    if (hasResult || partial !== undefined || replacedOutput !== undefined) {
      data = normalizeToolResultData(await this.limit(context, data));
    }

    writeSettledOpenFields(context, openFieldsFromResultData(data));
    const settled = this.applyReplacements(context, toolResultDataToToolResult(working, data));
    const durationMs = nativeToolDurationMs(snapshot, settled);
    return durationMs === undefined ? settled : { ...settled, durationMs };
  }

  private async limit(context: AgentToolAfterContext, data: AgentToolResultData): Promise<AgentToolResultData> {
    const limiter = this.toolRegistry.resolve(context.call.name)?.resultLimiter ?? defaultToolResultLimiter;
    const { body, truncated } = await limiter.limit(data.output, {
      call: context.call,
      ...(data.spill === undefined ? {} : { spill: data.spill }),
      preserve: preserveInTaskOutputs(this.taskOutputs, context.call.name),
    });
    if (!truncated) return data;
    const { spill: _spill, ...rest } = data;
    return { ...rest, output: body, truncated: true };
  }
}
