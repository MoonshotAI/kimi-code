import { Disposable } from '#/_base/di/lifecycle';
import type { AgentContext } from '#/agent/agentContext/agentContext';
import type { AgentSpaceImpl } from '#/agent/agentContext/agentSpace';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IConfigService } from '#/app/config/config';
import {
  assistantUsageOf,
  assistantUsageTotal,
  findLatestPostCompactionUsageIndex,
  projectCompactionBoundaryMessages,
} from '#/features/compaction/compactionBoundary';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import {
  estimateContextUsagePrefixTokens,
  estimateMessagesTokens,
  estimateMessageTokens,
  estimateTextTokens,
  estimateToolsTokens,
  type MessageTokenEstimateOptions,
} from '@moonshot-ai/core/llm/context-usage';
import type { Message, ToolDescription as Tool } from '@moonshot-ai/core/llm/message';
import { usageSourceOf } from '@moonshot-ai/core/llm/usage';

import {
  TOKEN_COUNTING_SECTION,
  type TokenCountingConfig,
} from '../agent/configSection';
import {
  shouldKeepUnsignedThinking,
  type ContextSize,
  type TokenCountingRequest,
  type TokenCountingStrategy,
} from '../agent/tokenCounting';
import { ISessionTokenCountingService } from './sessionTokenCounting';

export class SessionTokenCountingService extends Disposable implements ISessionTokenCountingService {
  declare readonly _serviceBrand: undefined;

  constructor(
    @IConfigService private readonly config: IConfigService,
    @IAgentLifecycleService private readonly agentLifecycle: IAgentLifecycleService,
  ) {
    super();
  }

  get strategy(): TokenCountingStrategy {
    return (
      this.config.get<TokenCountingConfig>(TOKEN_COUNTING_SECTION)?.strategy ??
      'measured+estimated'
    );
  }

  get(agent: AgentContext, start?: number, end?: number): ContextSize {
    const { history: rawHistory, loop } = this.contextOf(agent);
    const from = normalizeSliceIndex(start ?? 0, rawHistory.length);
    const to = normalizeSliceIndex(end ?? rawHistory.length, rawHistory.length);
    if (to <= from) return { size: 0, measured: 0, estimated: 0 };
    const { index: anchorIndex } = findLatestPostCompactionUsageIndex(rawHistory, rawHistory.length);
    const boundary = anchorIndex >= 0 ? anchorIndex + 1 : 0;
    const measuredEnd = Math.min(to, boundary);
    const estimatedStart = Math.max(from, boundary);
    if (from === 0 && to === boundary) {
      const measured = assistantUsageTotal(rawHistory[anchorIndex]!) ?? 0;
      return { size: measured, measured, estimated: 0 };
    }
    const history = projectCompactionBoundaryMessages(rawHistory);
    const options = { keepThinking: shouldKeepUnsignedThinking(loop) };
    const measured =
      from === 0 && measuredEnd === boundary
        ? (anchorIndex >= 0 ? (assistantUsageTotal(rawHistory[anchorIndex]!) ?? 0) : 0)
        : estimateMessagesTokens(history.slice(from, measuredEnd), options);
    const estimated = estimateMessagesTokens(history.slice(estimatedStart, to), options);
    return { size: measured + estimated, measured, estimated };
  }

  latestMeasured(agent: AgentContext): number {
    const { history } = this.contextOf(agent);
    const { summaryIndex, preservedAssistantIndex } = findLatestPostCompactionUsageIndex(history, history.length);
    const floor = summaryIndex + 1;
    for (let i = history.length - 1; i >= floor; i--) {
      if (i === preservedAssistantIndex) continue;
      const usage = assistantUsageOf(history[i]!);
      if (usage !== undefined && usageSourceOf(usage) !== 'estimated') {
        return assistantUsageTotal(history[i]!) ?? 0;
      }
    }
    return 0;
  }

  statusSize(agent: AgentContext): number {
    const native = this.agentLifecycle.handleOf(agent.agentId)?.accessor.get(IAgentLoopService)?.nativeContext;
    if (native) return native.usage?.usedTokens ?? 0;
    if (this.strategy === 'measured') return this.latestMeasured(agent);
    const { history, loop } = this.contextOf(agent);
    if (history.length === 0) return 0;
    if (this.strategy === 'estimated') {
      return estimateMessagesTokens(
        projectCompactionBoundaryMessages(history),
        { keepThinking: shouldKeepUnsignedThinking(loop) },
      );
    }
    const projected = this.get(agent);
    if (projected.measured > 0 || loop === undefined) return projected.size;
    const systemPrompt = loop.getSystemPrompt();
    const tools = loop.previewRequestContent().tools.filter((tool) => tool.deferred !== true);
    return estimateContextUsagePrefixTokens({ systemPrompt, tools }) + projected.size;
  }

  requestSize(request: TokenCountingRequest): number {
    return (
      estimateContextUsagePrefixTokens({ systemPrompt: request.systemPrompt, tools: request.tools }) +
      estimateMessagesTokens(request.messages)
    );
  }

  estimateText(text: string): number {
    return estimateTextTokens(text);
  }

  estimateMessage(message: Message, options?: MessageTokenEstimateOptions): number {
    return estimateMessageTokens(message, options);
  }

  estimateMessages(messages: readonly Message[], options?: MessageTokenEstimateOptions): number {
    return estimateMessagesTokens(messages, options);
  }

  estimateTools(tools: readonly Tool[]): number {
    return estimateToolsTokens(tools);
  }

  private contextOf(agent: AgentContext): {
    readonly loop: IAgentLoopService | undefined;
    readonly history: readonly Message[];
  } {
    const loop = this.agentLifecycle.handleOf(agent.agentId)?.accessor.get(IAgentLoopService);
    const history = loop?.messages() ?? (agent.space as AgentSpaceImpl).readHistory?.() ?? [];
    return { loop, history };
  }
}

function normalizeSliceIndex(index: number, length: number): number {
  if (index < 0) return Math.max(length + index, 0);
  return Math.min(index, length);
}
