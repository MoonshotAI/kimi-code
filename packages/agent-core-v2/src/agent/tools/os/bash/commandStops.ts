const pendingCommandStops = new Set<Promise<void>>();

export function trackCommandStop(ended: Promise<void>): void {
  if (pendingCommandStops.has(ended)) return;
  pendingCommandStops.add(ended);
  void ended.then(() => pendingCommandStops.delete(ended));
}

/** Waits until every command that was asked to stop has ended or was force-killed after its grace period. */
export async function drainCommandStops(): Promise<void> {
  while (pendingCommandStops.size > 0) {
    await Promise.all(pendingCommandStops);
  }
}
