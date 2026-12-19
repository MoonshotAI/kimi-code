import { Disposable, DisposableStore } from '#/_base/di/lifecycle';
import { IAgentLoopService } from '#/agent/loop/loop';
import { CoreLoopEvent } from '#/agent/loop/coreLoopEvent';
import { ContextUndone } from '#/agent/undo/undoService';
import { IEventService } from '#/app/event/event';
import { IEventBus } from '#/app/event/eventBus';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';

import { publishPromptMetadata } from './promptMetadata';
import { ISessionPromptMetadataProjection } from './promptMetadataProjection';
import { lastPromptMetadataText, promptMetadataTextOf } from './promptMetadataSource';
import { ISessionMetadata } from './sessionMetadata';

interface PendingPrompt {
  readonly turnId: number;
  readonly text: string;
}

export class SessionPromptMetadataProjection
  extends Disposable
  implements ISessionPromptMetadataProjection
{
  declare readonly _serviceBrand: undefined;

  private mainSubscription: DisposableStore | undefined;
  private steppedTurnId: number | undefined;
  private pending: PendingPrompt | undefined;

  constructor(
    @IAgentLifecycleService private readonly agents: IAgentLifecycleService,
    @ISessionMetadata private readonly metadata: ISessionMetadata,
    @ISessionContext private readonly ctx: ISessionContext,
    @IEventService private readonly eventService: IEventService,
  ) {
    super();
    this._register(this.agents.onDidCreate(({ agentId }) => {
      if (agentId !== MAIN_AGENT_ID) return;
      this.attachMain();
    }));
    this._register(this.agents.onDidClose(({ agentId }) => {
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
    subscription.add(bus.subscribe(CoreLoopEvent, (envelope) => {
      if (envelope.agentId === MAIN_AGENT_ID) this.observe(envelope.event);
    }));
    subscription.add(bus.subscribe(ContextUndone, () => {
      const loop = handle.accessor.get(IAgentLoopService) as IAgentLoopService | undefined;
      if (loop === undefined) return;
      this.steppedTurnId = undefined;
      this.pending = undefined;
      this.write(lastPromptMetadataText(
        loop.history().map((message) => ({ content: message.content, origin: message.origin })),
      ));
    }));
  }

  private detachMain(): void {
    this.mainSubscription?.dispose();
    this.mainSubscription = undefined;
    this.steppedTurnId = undefined;
    this.pending = undefined;
  }

  private observe(event: CoreLoopEvent['event']): void {
    if (event.type === 'turn.started' || event.type === 'turn.resumed') {
      if (this.pending?.turnId !== event.turnId) this.pending = undefined;
      this.steppedTurnId = undefined;
      return;
    }
    if (event.type === 'step.started') {
      this.steppedTurnId = event.turnId;
      this.flushPending(event.turnId);
      return;
    }
    if (event.type === 'message.appended') {
      this.observeAppended(event);
      return;
    }
    if (event.type !== 'turn.ended') return;
    if (this.steppedTurnId === event.turnId) this.steppedTurnId = undefined;
    if (event.outcome.type === 'blocked' && event.outcome.at === 'turn.starting') {
      if (this.pending?.turnId === event.turnId) this.pending = undefined;
      return;
    }
    this.flushPending(event.turnId);
  }

  private observeAppended(event: Extract<CoreLoopEvent['event'], { type: 'message.appended' }>): void {
    if (event.source !== 'normal' && event.source !== 'notify') return;
    if (event.message.role !== 'user') return;
    const text = promptMetadataTextOf({
      content: event.message.content,
      origin: event.message.attributes?.origin,
    });
    if (text === undefined) return;
    if (this.steppedTurnId === event.turnId) {
      this.write(text);
      return;
    }
    this.pending = { turnId: event.turnId, text };
  }

  private flushPending(turnId: number): void {
    const pending = this.pending;
    if (pending?.turnId !== turnId) return;
    this.pending = undefined;
    this.write(pending.text);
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
