import { QuietGate } from './quiet-gate';
import { getEarlyInput } from './slot';

export interface PromptGuard {
  accepts(): boolean;
  dispose(): void;
}

export async function guardPromptFromEarlyKeys(): Promise<PromptGuard> {
  const early = getEarlyInput();
  const unguarded = { accepts: () => true, dispose: () => {} };
  if (early === undefined) return unguarded;
  const pressed = await early.takeWaitingKeys();
  early.withdraw();
  if (!pressed) return unguarded;
  let open = false;
  const gate = new QuietGate(() => {
    open = true;
  });
  return {
    accepts: () => {
      if (!open) gate.touch();
      return open;
    },
    dispose: () => {
      gate.dispose();
    },
  };
}
