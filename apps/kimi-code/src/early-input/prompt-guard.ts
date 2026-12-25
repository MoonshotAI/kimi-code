import { QuietGate } from './quiet-gate';
import { getEarlyInput } from './slot';

export interface PromptGuard {
  accepts(): boolean;
  dispose(): void;
}

export function guardPromptFromEarlyKeys(): PromptGuard {
  const early = getEarlyInput();
  if (early === undefined) return { accepts: () => true, dispose: () => {} };
  early.withdraw();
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
