import { anthropicProtocol } from '@moonshot-ai/core/llm/builtin/protocol/anthropic/index';
import { shouldPreserveUnsignedThinking } from '@moonshot-ai/core/llm/builtin/protocol/anthropic/legalize';
import { googleGenAIProtocol } from '@moonshot-ai/core/llm/builtin/protocol/google-genai/index';
import { openAIProtocol } from '@moonshot-ai/core/llm/builtin/protocol/openai/index';
import { openAIResponsesProtocol } from '@moonshot-ai/core/llm/builtin/protocol/openai-responses/index';
import type { Protocol as CoreProtocol } from '@moonshot-ai/core/llm/protocol/protocol';

import type { Protocol } from './protocol';

export type ProtocolBaseId = Protocol;

export interface ProtocolBaseDefinition {
  readonly id: ProtocolBaseId;
  readonly capability?: CoreProtocol['capability'];
}

export interface ResolvedAdapterIdentity {
  readonly baseId: ProtocolBaseId;
  readonly thinkingDriven?: boolean;
  readonly strictThinkingValidation?: boolean;
}

const PROTOCOL_BASES: readonly ProtocolBaseDefinition[] = [
  { id: 'openai', capability: openAIProtocol.capability },
  { id: 'openai_responses', capability: openAIResponsesProtocol.capability },
  { id: 'anthropic', capability: anthropicProtocol.capability },
  { id: 'google-genai', capability: googleGenAIProtocol.capability },
];

export function getProtocolBase(id: ProtocolBaseId): ProtocolBaseDefinition | undefined {
  return PROTOCOL_BASES.find((definition) => definition.id === id);
}

export function protocolKeepsUnsignedThinking(protocol: Protocol | undefined, modelName: string): boolean {
  if (protocol === 'openai_responses') return false;
  if (protocol === 'anthropic') return shouldPreserveUnsignedThinking(modelName);
  return true;
}

export function listProtocolBases(): readonly ProtocolBaseDefinition[] {
  return PROTOCOL_BASES;
}
