import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { IDisposable } from '#/_base/di/lifecycle';
import type { Event2, Event2Class } from '#/app/event/event2';
import type { Hooks } from '#/hooks';

import type { StateFold } from './state';

export type EventDispatcherHooks = {
  readonly onDidRestore: Record<string, never>;
};

export type RestorePhase = 'new' | 'restoring' | 'ready' | 'failed';

export interface ReplayOutcome {
  readonly ok: boolean;
}

export interface DurableAgentRuntimeParticipant<State = any> {
  readonly id: string;
  readonly events: readonly Event2Class<any, any>[];
  readonly undoable: boolean;
  readonly mutableReplay?: boolean;
  readonly transition: StateFold<State>;
  readonly onUndo?: (state: State, count: number) => State;
  onWillReplay?(): void;
  onDidReplay?(state: State, outcome: ReplayOutcome): void;
  getState(): State;
  commit(state: State): void;
}

export interface DurableRuntimeParticipantHost {
  attach(participant: DurableAgentRuntimeParticipant): IDisposable;
}

export interface IEventDispatcher extends DurableRuntimeParticipantHost {
  readonly _serviceBrand: undefined;

  readonly hooks: Hooks<EventDispatcherHooks>;

  readonly restorePhase: RestorePhase;

  dispatch(event: Event2<any>): Promise<void>;
  onDidCommit<P, E extends Event2<P>>(cls: Event2Class<P, E>, listener: (event: E) => void): IDisposable;
  onDidDispatch<P, E extends Event2<P>>(cls: Event2Class<P, E>, listener: (event: E) => void): IDisposable;
  attachLate(participant: DurableAgentRuntimeParticipant): Promise<IDisposable>;
  restore(): Promise<void>;
  whenRestoreSettled(): Promise<void>;
  flush(): Promise<void>;
}

export const IEventDispatcher: ServiceIdentifier<IEventDispatcher> =
  createDecorator<IEventDispatcher>('eventDispatcher');
