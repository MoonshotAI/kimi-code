import type { EarlyInput } from './early-input';

const SLOT = Symbol.for('kimi-code.early-input');

interface Slot {
  readonly early: EarlyInput | undefined;
}

const holder = globalThis as { [SLOT]?: Slot };

export function earlyInputDecided(): boolean {
  return holder[SLOT] !== undefined;
}

export function setEarlyInput(early: EarlyInput | undefined): void {
  holder[SLOT] = { early };
}

export function getEarlyInput(): EarlyInput | undefined {
  return holder[SLOT]?.early;
}
