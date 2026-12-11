import { readdirSync } from 'node:fs';

import { expect, test } from '@playwright/test';

import { loadNodePty } from './terminal-process';

type Spawn = Awaited<ReturnType<typeof loadNodePty>>['spawn'];

const TERMINALS = 20;

function openDescriptors(): number {
  return readdirSync('/dev/fd').length;
}

async function startAndExit(spawn: Spawn): Promise<void> {
  const terminal = spawn('/bin/sh', ['-c', 'exit 0'], { cols: 80, rows: 24 });
  await new Promise<void>((resolve) => {
    terminal.onExit(() => resolve());
  });
}

test('terminals that have exited leave no descriptors open in the worker, so a worker can start terminals past the system pty limit', async () => {
  const { spawn } = await loadNodePty();
  await startAndExit(spawn);
  const before = openDescriptors();
  for (let started = 0; started < TERMINALS; started++) await startAndExit(spawn);
  await expect
    .poll(openDescriptors, { message: `after ${TERMINALS} terminals started and exited, the worker should hold no more descriptors than the ${before} it held before them` })
    .toBeLessThanOrEqual(before);
});
