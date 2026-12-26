import { renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { getHeapStatistics } from 'node:v8';

export function writeSnapshot(file, data) {
  const pending = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(pending, `${JSON.stringify(data)}\n`);
    renameSync(pending, file);
  } catch (error) {
    rmSync(pending, { force: true });
    throw error;
  }
}

export function onVitestExit({ modules, discovered, vitestReason, unhandled }, save) {
  const counts = { discovered, files: modules.length, passed: 0, failed: 0, skipped: 0, pending: 0 };
  for (const module of modules) {
    for (const test of module.children.allTests()) counts[test.result().state]++;
  }
  process.once('exit', exitCode => {
    const reason = vitestReason === 'passed' && (exitCode !== 0 || unhandled > 0 || counts.failed > 0)
      ? 'failed' : vitestReason;
    const megabytes = bytes => Math.round(bytes / 1024 / 1024);
    const heap = { usedMb: megabytes(process.memoryUsage().heapUsed), limitMb: megabytes(getHeapStatistics().heap_size_limit) };
    const outcome = { vitestReason, unhandled, counts, exitCode, reason, heap };
    try {
      save(outcome);
      writeSync(1, `Vitest execution: ${JSON.stringify(outcome)}\n`);
    } catch {
      console.warn('Could not finalize the Vitest diagnostic report.');
    }
  });
}
