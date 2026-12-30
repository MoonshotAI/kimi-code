import {
  AgentLoopEvent,
  IAgentLifecycleService,
  IAgentLoopService,
  IEventBus,
  interactions,
  PromptAborted,
  PromptCompleted,
  PromptQueued,
  PromptSteered,
  PromptSubmitted,
  type IDisposable,
  type ISessionScopeHandle,
  type LoopSnapshot,
  type PromptState,
} from '@moonshot-ai/agent-core-v2';
import type { LoopEmitted } from '@moonshot-ai/core/loop/index';

import type { PendingInteraction } from '../../protocol/interaction';
import { MAIN_AGENT_ID } from '../../transport/mainAgent';
import { listPendingInteractions } from '../conversation/interactionWire';
import { promptIntake } from '../promptIntake/promptIntake';

export interface SessionStopPoint extends IDisposable {
  reached(pending?: readonly PendingInteraction[]): boolean;
}

export function watchSessionStopPoint(
  session: ISessionScopeHandle,
  sessionId: string,
  onReached: () => void,
): SessionStopPoint {
  const subscriptions: IDisposable[] = [];
  let disposed = false;
  const main = session.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID);
  const loop = main?.accessor.get(IAgentLoopService);
  const work = new MainAgentWork(loop);
  const reached = (pending: readonly PendingInteraction[] = listPendingInteractions(sessionId)): boolean =>
    pending.length > 0
    || (work.idle() && promptIntake.inFlight(sessionId, MAIN_AGENT_ID).length === 0);
  const check = (): void => {
    if (!disposed && reached()) onReached();
  };
  if (main !== undefined && loop !== undefined) {
    work.seed(loop.snapshot());
    work.observeInFlight(promptIntake.inFlight(sessionId, MAIN_AGENT_ID));
    const bus = main.accessor.get(IEventBus);
    subscriptions.push(
      promptIntake.onDidChange((changedSessionId) => {
        if (changedSessionId !== sessionId) return;
        for (const promptId of work.untracked()) {
          const snapshot = loop.promptSnapshot(promptId);
          if (snapshot !== undefined && !isTerminal(snapshot.state)) work.receive(promptId);
        }
        work.observeInFlight(promptIntake.inFlight(sessionId, MAIN_AGENT_ID));
        check();
      }),
      bus.subscribe(PromptSubmitted, (event) => {
        work.receiveIfPending(event.promptId);
        check();
      }),
      bus.subscribe(PromptQueued, (event) => {
        work.receiveIfPending(event.promptId);
        check();
      }),
      bus.subscribe(PromptCompleted, (event) => {
        work.settle(event.promptId);
        check();
      }),
      bus.subscribe(PromptSteered, (event) => {
        work.attachToActiveTurn(event.promptIds);
        check();
      }),
      bus.subscribe(PromptAborted, (event) => {
        work.settle(event.promptId);
        check();
      }),
      bus.subscribe(AgentLoopEvent, (envelope) => {
        work.project(envelope.event);
        check();
      }),
    );
    if (typeof loop.loop?.onDidChangeState === 'function') {
      subscriptions.push({
        dispose: loop.loop.onDidChangeState(() => {
          work.syncLoopState();
          check();
        }),
      });
    }
  }
  if (main === undefined) subscriptions.push(promptIntake.onDidChange((changedSessionId) => {
    if (changedSessionId === sessionId) check();
  }));
  subscriptions.push({ dispose: interactions.onDidChangePending(check) });
  return {
    reached,
    dispose() {
      disposed = true;
      for (const subscription of subscriptions.splice(0)) subscription.dispose();
    },
  };
}

class MainAgentWork {
  constructor(private readonly loop: IAgentLoopService | undefined) {}

  private readonly received = new Set<string>();
  private readonly turnPromptIds = new Map<number, Set<string>>();
  private readonly startBlockedNotifyTurns = new Set<number>();
  private activeTurnId: number | undefined;
  private turnActive = false;

  private inFlight: readonly string[] = [];

  seed(snapshot: LoopSnapshot): void {
    this.turnActive = snapshot.state === 'running';
    this.activeTurnId = snapshot.activeTurnId;
    if (snapshot.activeTurnId !== undefined) {
      for (const promptId of this.loop?.loop.state.turn?.promptIds ?? []) {
        this.attach(snapshot.activeTurnId, promptId);
      }
    }
    if (snapshot.activePromptId !== undefined) this.received.add(snapshot.activePromptId);
    for (const entry of snapshot.queue) {
      const promptId = entry.attributes?.promptId;
      if (promptId !== undefined) this.received.add(promptId);
    }
  }

  observeInFlight(promptIds: readonly string[]): void {
    this.inFlight = promptIds;
  }

  untracked(): readonly string[] {
    return this.inFlight.filter((promptId) => !this.received.has(promptId));
  }

  idle(): boolean {
    return !this.turnActive && this.received.size === 0;
  }

  receive(promptId: string): void {
    this.received.add(promptId);
  }

  receiveIfPending(promptId: string): void {
    const state = this.loop?.promptSnapshot(promptId)?.state;
    if (state === undefined || !isTerminal(state)) this.received.add(promptId);
  }

  settle(promptId: string): void {
    this.received.delete(promptId);
  }

  attachToActiveTurn(promptIds: readonly string[]): void {
    if (this.activeTurnId === undefined) return;
    for (const promptId of promptIds) this.attach(this.activeTurnId, promptId);
  }

  syncLoopState(): void {
    const state = this.loop?.loop?.state;
    if (state === undefined) return;
    const running = state.status === 'running';
    if (!running) {
      this.turnActive = false;
      this.activeTurnId = undefined;
      return;
    }
    this.turnActive = true;
    if (state.turn !== undefined) this.activeTurnId = state.turn.id;
  }

  project(event: LoopEmitted): void {
    if (event.type === 'turn.started' || event.type === 'turn.resumed') {
      this.turnActive = true;
      this.activeTurnId = event.turnId;
      if (event.type === 'turn.started' && event.startBlocked === true && event.trigger === 'notify') {
        this.startBlockedNotifyTurns.add(event.turnId);
      }
      for (const promptId of event.promptIds) this.attach(event.turnId, promptId);
      return;
    }
    if (event.type === 'message.appended') {
      if (event.promptId !== undefined) this.attach(event.turnId, event.promptId);
      return;
    }
    if (event.type === 'turn.ended') {
      const stillLive = new Set<string>();
      const state = this.loop?.loop?.state;
      if (state !== undefined) {
        for (const entry of state.inbox?.normal ?? []) {
          const id = entry.attributes?.promptId;
          if (id !== undefined) stillLive.add(id);
        }
        for (const entry of state.inbox?.notify ?? []) {
          const id = entry.attributes?.promptId;
          if (id !== undefined) stillLive.add(id);
        }
        for (const item of state.turn?.pending ?? []) {
          if (item.kind === 'remind') continue;
          const id = item.message.attributes?.promptId;
          if (id !== undefined) stillLive.add(id);
        }
      }
      const preserveNotify = this.startBlockedNotifyTurns.delete(event.turnId);
      for (const promptId of event.promptIds ?? []) {
        if (!preserveNotify && !stillLive.has(promptId)) this.received.delete(promptId);
      }
      for (const promptId of this.turnPromptIds.get(event.turnId) ?? []) {
        if (!preserveNotify && !stillLive.has(promptId)) this.received.delete(promptId);
      }
      this.turnPromptIds.delete(event.turnId);
      if (this.activeTurnId === event.turnId) this.activeTurnId = undefined;
      this.turnActive = event.continuation === 'turn';
      return;
    }
    if (event.type === 'prompt.canceled' && event.canceled) this.received.delete(event.promptId);
  }

  private attach(turnId: number, promptId: string): void {
    let promptIds = this.turnPromptIds.get(turnId);
    if (promptIds === undefined) {
      promptIds = new Set();
      this.turnPromptIds.set(turnId, promptIds);
    }
    promptIds.add(promptId);
  }
}

function isTerminal(state: PromptState): boolean {
  return state === 'completed' || state === 'failed' || state === 'cancelled' || state === 'blocked';
}
