export const QUIET_MS = 500;

export class QuietGate {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private touches = 0;

  constructor(
    private readonly onQuiet: () => void,
    private readonly quietMs: number = QUIET_MS,
  ) {
    this.touch();
  }

  touch(): void {
    this.touches += 1;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      const { touches } = this;
      setImmediate(() => {
        if (this.timer !== undefined && this.touches === touches) this.onQuiet();
      });
    }, this.quietMs);
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
