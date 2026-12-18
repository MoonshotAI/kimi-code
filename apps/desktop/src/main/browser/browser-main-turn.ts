export class BrowserMainTurns {
  private active: { number: number; lifetime: AbortController } | undefined;

  start(number: number): void {
    this.finish();
    this.active = { number, lifetime: new AbortController() };
  }

  finish(number?: number): void {
    if (number !== undefined && this.active?.number !== number) return;
    const previous = this.active;
    this.active = undefined;
    previous?.lifetime.abort();
  }

  bind(number: number, signal: AbortSignal): { mainTurnNumber?: number; signal: AbortSignal } {
    const turn = this.active;
    if (turn?.number !== number) return { signal: AbortSignal.abort() };
    return { mainTurnNumber: number, signal: AbortSignal.any([signal, turn.lifetime.signal]) };
  }
}
