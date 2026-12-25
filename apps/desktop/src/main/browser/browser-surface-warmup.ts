import type { onStartupStep } from '../diagnostics/log';

const WARMUP_DELAY_MS = 2000;

let started = false;
const waiting = new Set<() => void>();

export function warmUpAfterStartup(create: () => void): void {
  if (started) create();
  else waiting.add(create);
}

export function startWarmUpsAfter(onStep: typeof onStartupStep): void {
  const stop = onStep((entry) => {
    if (entry.step !== 'ui-usable') return;
    stop();
    setTimeout(() => {
      started = true;
      const ready = [...waiting];
      waiting.clear();
      for (const create of ready) create();
    }, WARMUP_DELAY_MS).unref();
  });
}
