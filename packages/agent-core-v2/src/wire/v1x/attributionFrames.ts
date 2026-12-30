import type { TurnModelStep, TurnReplyModel } from '#/agent/loop/turnOps';

export const TURN_ATTRIBUTION_SETTLED_TYPE = 'session.turn_attribution_settled';

export interface TurnAttributionSettledFrame {
  readonly type: typeof TURN_ATTRIBUTION_SETTLED_TYPE;
  readonly agentId: string;
  readonly turnId: number;
  readonly requestId?: string;
  readonly replyModel?: TurnReplyModel;
  readonly modelSteps?: readonly TurnModelStep[];
}
