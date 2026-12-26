/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { z } from 'zod';

import { allowMissing } from '#/_base/utils/allowMissing';
import { AgentEvent2 } from '#/app/event/event2';
import { type TokenUsage } from '@moonshot-ai/core/llm/usage';

export type UsageRecordScope = 'session' | 'turn' | 'prediction';

export interface UsageModelState {
  readonly byModel: Record<string, TokenUsage>;
  readonly lastRecordedAt?: number;
}

const usageRecordSchema = z.object({
  agentId: z.string(),
  model: z.string(),
  usage: allowMissing(z.custom<TokenUsage>()),
  usageScope: z.custom<UsageRecordScope>().optional(),
});

export class UsageRecord extends AgentEvent2<z.infer<typeof usageRecordSchema>> {
  static override readonly type = 'usage.record';
  static override readonly durable = true;
  static override readonly schema = usageRecordSchema;
}
export interface UsageRecord {
  readonly agentId: string;
  readonly model: string;
  readonly usage: TokenUsage;
  readonly usageScope?: UsageRecordScope;
}

export function copyUsage(usage: TokenUsage): TokenUsage {
  return { ...usage };
}
