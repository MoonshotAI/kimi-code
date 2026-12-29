export const TURN_ATTRIBUTION_SETTLED_TYPE = 'session.turn_attribution_settled';

export interface WireReplyModel {
  readonly provider: string;
  readonly model: string;
}

export interface WireTurnModelStep {
  readonly step: number;
  readonly role: 'step' | 'subagent';
  readonly model: string;
  readonly provider: string;
  readonly isKfc: boolean;
  readonly requestId?: string;
}

export interface TurnAttributionSettledFrame {
  readonly type: typeof TURN_ATTRIBUTION_SETTLED_TYPE;
  readonly agentId: string;
  readonly turnId: number;
  readonly requestId?: string;
  readonly replyModel?: WireReplyModel;
  readonly modelSteps?: readonly WireTurnModelStep[];
}
