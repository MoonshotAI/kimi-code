import { rm } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

const HELD_PATH_CODES = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY', 'EMFILE', 'ENFILE']);
const REMOVE_RETRY_BUDGET_MS = 5_000;
const REMOVE_RETRY_DELAY_MS = 100;

export async function removeTree(path: string): Promise<void> {
  let deadline: number | undefined;
  for (;;) {
    try {
      await rm(path, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === undefined || !HELD_PATH_CODES.has(code)) throw error;
      deadline ??= Date.now() + REMOVE_RETRY_BUDGET_MS;
      if (Date.now() >= deadline) throw error;
    }
    await sleep(REMOVE_RETRY_DELAY_MS);
  }
}
