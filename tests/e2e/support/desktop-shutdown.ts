import { TIMEOUTS, until, WaitTimeoutError } from '@moonshot-ai/testkit/fixtures';

import type { HeldExit } from './held-command';

export interface DesktopShutdown {
  readonly launch: number;
  readonly exitMs: number | null;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly processCloseMs: number | null;
  readonly pipesReleasedMs: number | null;
  readonly context: 'pending' | 'fulfilled' | 'rejected';
  readonly contextMs: number | null;
  readonly observedMs: number;
  readonly background?: readonly HeldExit[];
}

export interface ShutdownResult {
  readonly evidence: DesktopShutdown;
  readonly problem?: string;
}

export class ShutdownObserver {
  private readonly started = performance.now();
  private exitMs: number | null = null;
  private exitCode: number | null = null;
  private signal: string | null = null;
  private processCloseMs: number | null = null;
  private pipesReleasedMs: number | null = null;
  private contextMs: number | null = null;
  private context: DesktopShutdown['context'] = 'pending';
  private reason: unknown;

  constructor(private readonly launch: number, close: () => Promise<void>) {
    void close().then(
      () => {
        this.context = 'fulfilled';
        this.contextMs = this.elapsed();
      },
      (error: unknown) => {
        this.context = 'rejected';
        this.contextMs = this.elapsed();
        this.reason = error;
      },
    );
  }

  private elapsed(): number {
    return Math.round(performance.now() - this.started);
  }

  exited(code: number | null, signal: string | null): void {
    this.exitMs = this.elapsed();
    this.exitCode = code;
    this.signal = signal;
  }

  processClosed(): void {
    this.processCloseMs = this.elapsed();
  }

  releasingPipes(): void {
    this.pipesReleasedMs = this.elapsed();
  }

  get settled(): boolean {
    return this.context !== 'pending';
  }

  async finish(timeoutMs = TIMEOUTS.wait): Promise<ShutdownResult> {
    if (!this.settled && this.pipesReleasedMs !== null) {
      try {
        await until('Playwright to finish closing after pipe release', () => this.settled, { timeoutMs });
      } catch (error) {
        if (!(error instanceof WaitTimeoutError)) throw error;
      }
    }
    const evidence: DesktopShutdown = {
      launch: this.launch,
      exitMs: this.exitMs,
      exitCode: this.exitCode,
      signal: this.signal,
      processCloseMs: this.processCloseMs,
      pipesReleasedMs: this.pipesReleasedMs,
      context: this.context,
      contextMs: this.contextMs,
      observedMs: this.elapsed(),
    };
    return this.context === 'rejected'
      ? { evidence, problem: `Closing the Desktop app reported: ${this.reason instanceof Error ? this.reason.message : String(this.reason)}` }
      : { evidence };
  }
}
