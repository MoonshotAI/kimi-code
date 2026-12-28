/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { z } from 'zod';

import { AgentEvent2, registerEvent2Class } from '#/app/event/event2';

import type { HookExecutionInfo } from '../app/externalHooksRunner';

const hookExecutionSchema = z.object({
  source: z.enum(['command', 'plugin']),
  command: z.string().optional(),
  matcher: z.string().optional(),
  pluginId: z.string().optional(),
});

const hookExecutedSchema = z.object({
  agentId: z.string(),
  turnId: z.number().optional(),
  hookEvent: z.string(),
  hooks: z.array(hookExecutionSchema),
});

export class HookExecuted extends AgentEvent2<z.infer<typeof hookExecutedSchema>> {
  static override readonly type = 'hook.executed';
  static override readonly durable = true;
  static override readonly schema = hookExecutedSchema;
}
export interface HookExecuted {
  readonly agentId: string;
  readonly turnId?: number;
  readonly hookEvent: string;
  readonly hooks: readonly HookExecutionInfo[];
}

registerEvent2Class(HookExecuted);
