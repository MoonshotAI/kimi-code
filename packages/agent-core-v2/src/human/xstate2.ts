import { createActor as createXStateActor } from 'xstate';
import type { Actor, ActorOptions, AnyActorLogic } from 'xstate';

import { isAbortError } from '@moonshot-ai/core/llm/protocol/errors';

export * from 'xstate';

export type RootActorErrorReporter = (err: unknown) => void;

let reportRootActorError: RootActorErrorReporter = () => {};

export function setRootActorErrorReporter(reporter: RootActorErrorReporter): void {
  reportRootActorError = reporter;
}

function createActorWithRootErrorHandling<TLogic extends AnyActorLogic>(
  logic: TLogic,
  options?: ActorOptions<TLogic>,
): Actor<TLogic> {
  const actor = createXStateActor(logic, options);
  const internal = actor as unknown as { _reportError(err: unknown): void };
  const reportError = internal._reportError.bind(actor);
  internal._reportError = (err: unknown) => {
    if (isAbortError(err)) {
      reportRootActorError(err);
      return;
    }
    reportError(err);
  };
  return actor;
}

export const createActor = createActorWithRootErrorHandling as typeof createXStateActor;
