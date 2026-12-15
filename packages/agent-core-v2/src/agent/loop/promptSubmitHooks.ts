import { toDisposable, type IDisposable } from '#/_base/di/lifecycle';

import type { PromptSubmitContext } from './loop';

export type PromptSubmitHook = (
  context: PromptSubmitContext,
  next: () => Promise<void>,
) => void | Promise<void>;

interface Entry {
  readonly id: string;
  readonly hook: PromptSubmitHook;
}

export class PromptSubmitHookSlot {
  private entries: Entry[] = [];

  register(id: string, hook: PromptSubmitHook): IDisposable {
    this.delete(id);
    const entry = { id, hook };
    this.entries.push(entry);
    return toDisposable(() => {
      const index = this.entries.indexOf(entry);
      if (index >= 0) this.entries.splice(index, 1);
    });
  }

  delete(id: string): boolean {
    const index = this.entries.findIndex((entry) => entry.id === id);
    if (index < 0) return false;
    this.entries.splice(index, 1);
    return true;
  }

  async run(context: PromptSubmitContext): Promise<void> {
    const entries = [...this.entries];
    const dispatch = async (index: number): Promise<void> => {
      const entry = entries[index];
      if (entry === undefined) return;
      await entry.hook(context, () => dispatch(index + 1));
    };
    await dispatch(0);
  }
}
