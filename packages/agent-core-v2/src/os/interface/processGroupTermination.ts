import type { IHostProcess } from './hostProcess';

const PROCESS_GROUP_POLL_MS = 50;

export interface ProcessGroupTermination {
  readonly selfExitGraceMs: number;
  readonly terminationGraceMs: number;
}

export async function terminateProcessGroup(
  process: IHostProcess,
  { selfExitGraceMs, terminationGraceMs }: ProcessGroupTermination,
): Promise<void> {
  try {
    if (await stopsWithin(process, selfExitGraceMs)) return;
    await process.kill();
    if (await stopsWithin(process, terminationGraceMs)) return;
    await process.kill('SIGKILL');
    await stopsWithin(process, terminationGraceMs);
  } catch {}
}

async function stopsWithin(process: IHostProcess, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  const exited = await Promise.race([
    process.wait().then(
      () => true,
      () => true,
    ),
    new Promise<false>((resolve) => {
      graceTimer = setTimeout(() => {
        resolve(false);
      }, ms);
      graceTimer.unref?.();
    }),
  ]);
  clearTimeout(graceTimer);
  if (!exited) return false;
  while (await hasLiveMembers(process)) {
    if (Date.now() >= deadline) return false;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, PROCESS_GROUP_POLL_MS).unref?.();
    });
  }
  return true;
}

async function hasLiveMembers(process: IHostProcess): Promise<boolean> {
  if (process.isProcessGroupAlive?.() !== true) return false;
  return (await process.countProcessGroupMembers?.()) !== 0;
}
