import { Service } from '#/_base/di/service';
import { toDisposable, type IDisposable } from '#/_base/di/lifecycle';
import { IAgentToolDedupeService } from '#/agent/toolDedupe/toolDedupe';
import { IAgentToolResultTruncationService } from '#/agent/toolResultTruncation/toolResultTruncation';
import { IAgentExternalHooksService } from '#/features/externalHooks/agent/agentExternalHooks';
import { IAgentToolSelectService } from '#/features/toolSelect/toolSelect';
import type { ToolResult } from '#/tool/executor';
import type { ExecutableToolResult } from '#/tool/toolContract';

import { IAgentToolExecutorService } from './toolExecutor';
import {
  legacyDidExecuteContext,
  legacyRejectedResult,
  legacyResultOf,
  legacyResultToToolResult,
  normalizeLegacyResult,
  type LegacyAfterContext,
} from './legacyHooks';
import { IAgentToolResultPipelineService, type AgentToolResultReplacement } from './toolResultPipeline';

export class AgentToolResultPipelineService extends Service implements IAgentToolResultPipelineService {
  declare readonly _serviceBrand: undefined;

  private readonly replacements = new Set<AgentToolResultReplacement>();

  constructor(
    @IAgentToolExecutorService toolExecutor: IAgentToolExecutorService,
    @IAgentToolResultTruncationService private readonly truncation: IAgentToolResultTruncationService,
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

  private applyReplacements(context: LegacyAfterContext, result: ToolResult): ToolResult {
    let current = result;
    for (const replace of this.replacements) {
      current = replace(context, current) ?? current;
    }
    return current;
  }

  private async settle(context: LegacyAfterContext): Promise<ToolResult> {
    let current = context.result;
    if (current.outcome.type === 'failed' && current.outcome.error.phase === 'resolve') {
      const text = this.toolSelect.describeMissingTool?.(context.call.name);
      if (text !== undefined) current = legacyRejectedResult(context, text);
    }
    const working: LegacyAfterContext = { ...context, result: current };
    let result: ExecutableToolResult = legacyResultOf(working);
    result = await this.toolDedupe.settleResult?.(
      context.call.id,
      context.call.name,
      context.args,
      result,
      context.context.trace,
    ) ?? result;
    const replacedOutput = await this.externalHooks.rewriteToolOutput?.(
      legacyDidExecuteContext(working, result),
      context.context.steerSignal,
    );
    if (replacedOutput !== undefined) result = { ...result, output: replacedOutput };

    if (context.prepared?.hasResult === true || replacedOutput !== undefined) {
      result = await this.truncation.truncateForModel({
        toolName: context.call.name,
        toolCallId: context.call.id,
        result,
      });
      result = normalizeLegacyResult(result);
    }

    if (context.prepared !== undefined) {
      context.prepared.note = result.note;
      context.prepared.isError = result.isError;
      context.prepared.spill = result.spill;
      context.prepared.spillExempt = result.spillExempt;
      context.prepared.truncated = result.truncated;
    }
    return this.applyReplacements(context, legacyResultToToolResult(working, result));
  }
}
