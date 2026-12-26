import type { EarlyInput } from './early-input';
import { QuietGate } from './quiet-gate';

export interface PromptGuard {
  accepts(): boolean;
  dispose(): void;
}

export async function guardPromptFromEarlyKeys(early: EarlyInput): Promise<PromptGuard | undefined> {
  const pressed = await early.takeWaitingKeys();
  early.withdraw();
  if (!pressed) return undefined;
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
