import { Disposable, DisposableStore } from '#/_base/di/lifecycle';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import { AgentLoopEvent } from '#/agent/loop/agentLoopEvent';
import { ContextUndone } from '#/agent/undo/undoService';
import { IEventService } from '#/app/event/event';
import { IEventBus, ISessionEventBus } from '#/app/event/eventBus';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { AgentClosed } from '#/session/agentLifecycle/agentLifecycleEvents';
import { ISessionContext } from '#/session/sessionContext/sessionContext';

import { publishPromptMetadata } from './promptMetadata';
import { ISessionPromptMetadataProjection } from './promptMetadataProjection';
import { lastPromptMetadataText, promptMetadataTextOf } from './promptMetadataSource';
import { ISessionMetadata } from './sessionMetadata';

export class SessionPromptMetadataProjection
  extends Disposable
  implements ISessionPromptMetadataProjection
{
  declare readonly _serviceBrand: undefined;

  private mainSubscription: DisposableStore | undefined;

  constructor(
    @IAgentLifecycleService private readonly agents: IAgentLifecycleService,
    @ISessionMetadata private readonly metadata: ISessionMetadata,
    @ISessionContext private readonly ctx: ISessionContext,
    @IEventService private readonly eventService: IEventService,
    @ISessionEventBus sessionBus: ISessionEventBus,
  ) {
    super();
    this._register(this.agents.onDidCreate(({ agentId }) => {
      if (agentId !== MAIN_AGENT_ID) return;
      this.attachMain();
    }));
    this._register(sessionBus.subscribe(AgentClosed, ({ agentId }) => {
      if (agentId !== MAIN_AGENT_ID) return;
      this.detachMain();
    }));
    this._register({ dispose: () => this.detachMain() });
    this.attachMain();
  }

  private attachMain(): void {
    if (this.mainSubscription !== undefined) return;
    const handle = this.agents.handleOf(MAIN_AGENT_ID);
    const bus = handle?.accessor.get(IEventBus) as IEventBus | undefined;
    if (handle === undefined || bus === undefined) return;
    const subscription = new DisposableStore();
    this.mainSubscription = subscription;
    subscription.add(bus.subscribe(AgentLoopEvent, (envelope) => {
      if (envelope.agentId === MAIN_AGENT_ID) this.observe(envelope.event);
    }));
    subscription.add(bus.subscribe(ContextUndone, () => {
      const loop = handle.accessor.get(IAgentLoopService) as IAgentLoopService | undefined;
      if (loop === undefined) return;
      this.write(lastPromptMetadataText(
        loop.messages().map((message) => ({
          content: message.content,
          origin: message.attributes?.origin as PromptOrigin | undefined,
        })),
      ));
    }));
  }

  private detachMain(): void {
    this.mainSubscription?.dispose();
    this.mainSubscription = undefined;
  }

  private observe(event: AgentLoopEvent['event']): void {
    if (event.type !== 'message.appended' || event.message === undefined) return;
    if (event.source !== 'normal' && event.source !== 'notify') return;
    if (event.message.role !== 'user') return;
    const text = promptMetadataTextOf({
      content: event.message.content,
      origin: event.message.attributes?.origin,
    });
    if (text !== undefined) this.write(text);
  }

  private write(text: string | undefined): void {
    if (this.apply(text)) return;
    void this.metadata.ready.then(() => this.apply(text), () => undefined);
  }

  private apply(text: string | undefined): boolean {
    const patch = this.metadata.applyPromptMetadata(text);
    if (patch === undefined) return false;
    publishPromptMetadata(this.eventService, this.ctx.sessionId, patch);
    return true;
  }
}
