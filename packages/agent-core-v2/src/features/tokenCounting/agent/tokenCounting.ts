import type { Message, ToolDescription as Tool } from '@moonshot-ai/core/llm/message';
import type { EffectiveProfileReader } from '#/agent/profile/profile';

export function shouldKeepUnsignedThinking(profile: EffectiveProfileReader | undefined): boolean {
  const thinking = profile?.resolveRequestParams?.().model?.thinking;
  return thinking?.keep === 'all' && thinking.effort !== 'off';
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
