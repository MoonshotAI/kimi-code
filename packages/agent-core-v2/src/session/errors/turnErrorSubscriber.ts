import { toKimiErrorPayload } from '#/_base/errors/serialize';
import { AgentErrorEvent } from '#/features/mcp/agent/mcpEvents';
import { IEventDispatcher } from '#/state/eventDispatcher';

export class TurnErrorSubscriber {
  constructor(@IEventDispatcher private readonly dispatcher: IEventDispatcher) {}

  reportFailure(agentId: string, error: unknown): void {
    void this.dispatcher.dispatch(new AgentErrorEvent({ ...toKimiErrorPayload(error), agentId }));
  }
}
