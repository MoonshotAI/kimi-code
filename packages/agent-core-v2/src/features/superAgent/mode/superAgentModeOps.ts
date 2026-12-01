/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { z } from 'zod';

import { AgentStatusUpdated } from '#/agent/usage/usageEvents';
import { AgentEvent2 } from '#/app/event/event2';
import { defineState } from '#/state/state';

const superAgentModeEnterSchema = z.object({
  agentId: z.string(),
  sessionId: z.string().optional(),
});

export class SuperAgentModeEnter extends AgentEvent2<z.infer<typeof superAgentModeEnterSchema>> {
  static override readonly type = 'superagent_mode.enter';
  static override readonly durable = true;
  static override readonly schema = superAgentModeEnterSchema;
}
export interface SuperAgentModeEnter {
  readonly agentId: string;
  readonly sessionId?: string;
}

const superAgentModeExitSchema = z.object({ agentId: z.string() });

export class SuperAgentModeExit extends AgentEvent2<z.infer<typeof superAgentModeExitSchema>> {
  static override readonly type = 'superagent_mode.exit';
  static override readonly durable = true;
  static override readonly schema = superAgentModeExitSchema;
}
export interface SuperAgentModeExit {
  readonly agentId: string;
}

export const superAgentModeKey = defineState('superagentMode', () => false)
  .replayable({
    schema: z.boolean(),
  })
  .on(SuperAgentModeEnter, (_s, e, ctx) => {
    ctx.emit(new AgentStatusUpdated({ agentId: e.agentId, superagentMode: true }));
    return true;
  })
  .on(SuperAgentModeExit, (_s, e, ctx) => {
    ctx.emit(new AgentStatusUpdated({ agentId: e.agentId, superagentMode: false }));
    return false;
  });
