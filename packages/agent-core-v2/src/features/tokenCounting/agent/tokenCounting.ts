import type { Message, ToolDescription as Tool } from '@moonshot-ai/core/llm/message';
import { contentsOf } from '@moonshot-ai/core/llm/requester';
import type { IAgentLoopService } from '#/agent/loop/loop';
import { protocolKeepsUnsignedThinking } from '#/features/providerCatalog/catalog/protocol/protocol-base';

export function shouldKeepUnsignedThinking(loop: IAgentLoopService | undefined): boolean {
  const thinking = loop?.resolveRequestParams?.().model?.thinking;
  if (thinking?.keep !== 'all' || thinking.effort === 'off') return false;
  const requester = loop?.loop.baseRequester;
  if (requester === undefined) return true;
  const { protocol, model } = contentsOf(requester);
  return protocolKeepsUnsignedThinking(protocol?.name, model?.spec?.name ?? '');
}

export type TokenCountingStrategy = 'measured+estimated' | 'measured' | 'estimated';

export interface ContextSize {
  readonly size: number;
  readonly measured: number;
  readonly estimated: number;
}

export interface TokenCountingRequest {
  readonly systemPrompt: string;
  readonly tools: readonly Tool[];
  readonly messages: readonly Message[];
}
