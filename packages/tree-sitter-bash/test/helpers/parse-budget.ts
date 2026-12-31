import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { expect, vi } from 'vitest';

import { parse } from '#/parse';

import type { budgetInputs } from './budget-inputs';

export async function expectRealBudget(name: keyof typeof budgetInputs, source: string): Promise<void> {
  const probe = fileURLToPath(new URL('./real-parse-budget.ts', import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, ['--import', import.meta.resolve('tsx'), probe, name]);
  expect(stdout).toBe(`${name}:${source.length}`);
}

export function parseWithElapsedTime(source: string, elapsedMs: number) {
  const clock = vi.spyOn(Date, 'now').mockReturnValueOnce(0).mockReturnValue(elapsedMs);
  try {
    return parse(source);
  } finally {
    clock.mockRestore();
  }
}
