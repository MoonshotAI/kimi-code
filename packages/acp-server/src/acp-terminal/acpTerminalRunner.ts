import { PassThrough, Writable, type Readable } from 'node:stream';

import {
  IAgentEnvironmentOverlay,
  LOCAL_ENVIRONMENT_ID,
  LifecycleScope,
  ScopeActivation,
  overrideScopedService,
  type EnvironmentLease,
  type HostProcessOptions,
  type IHostProcess,
  type IHostProcessService,
  ISessionContext,
} from '@moonshot-ai/agent-core-v2';

import { AcpHostFileSystem, IAcpConnection, type IAcpTerminalHandle } from '../acp-fs';
import { log } from '../log';

const OUTPUT_BYTE_LIMIT = 4 * 1024 * 1024;
const OUTPUT_POLL_MS = 250;
/**
 * How much of the already-forwarded output is remembered so the seam can be
 * re-found after the client drops earlier bytes (see `pumpOnce`). Only the
 * seam search needs it, so it is deliberately far smaller than the client's
 * retained window.
 */
const RESYNC_TAIL_CHARS = 1024;

export interface AcpTerminalTimerHandle {
  unref?(): void;
}

export interface AcpTerminalTimers {
  setInterval(callback: () => void, intervalMs: number): AcpTerminalTimerHandle;
  clearInterval(handle: AcpTerminalTimerHandle): void;
}

export const ACP_TERMINAL_TIMERS: AcpTerminalTimers = {
  setInterval: (callback, intervalMs) => setInterval(callback, intervalMs),
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

const TRUNCATION_NOTICE =
  '\n[terminal] output truncated at 4 MiB; earlier bytes are not recoverable\n';

function isBashToolInvocation(args: readonly string[], options?: HostProcessOptions): boolean {
  return (
    args.length === 2 &&
    args[0] === '-c' &&
    options?.env?.['NO_COLOR'] === '1' &&
    options?.env?.['TERM'] === 'dumb'
  );
}

function envRecordToAcp(
  env: Record<string, string> | undefined,
): Array<{ name: string; value: string }> | undefined {
  if (env === undefined) return undefined;
  return Object.entries(env).map(([name, value]) => ({ name, value }));
}

class AcpProcessService implements IHostProcessService {
  declare readonly _serviceBrand: undefined;

  constructor(
    private readonly sessionId: string,
    private readonly cwd: string,
    private readonly connection: IAcpConnection,
    private readonly local: IHostProcessService,
    private readonly timers: AcpTerminalTimers = ACP_TERMINAL_TIMERS,
  ) {}

  async spawn(
    command: string,
    args: readonly string[] = [],
    options?: HostProcessOptions,
  ): Promise<IHostProcess> {
    if (!isBashToolInvocation(args, options)) {
      return this.local.spawn(command, args, options);
    }

    const handle = await this.connection.get().createTerminal({
      sessionId: this.sessionId,
      command,
      args: [...args],
      env: envRecordToAcp(options?.env),
      cwd: options?.cwd ?? this.cwd,
      outputByteLimit: OUTPUT_BYTE_LIMIT,
    });
    this.connection.notifyTerminalCreated({
      sessionId: this.sessionId,
      shellCommand: args[1] ?? '',
      terminalId: handle.id,
    });
    return new AcpTerminalProcess(handle, this.timers);
  }
}

class AcpTerminalProcess implements IHostProcess {
  declare readonly _serviceBrand: undefined;
  readonly stdin: Writable;
  readonly stdout: PassThrough;
  readonly stderr: Readable;
  readonly pid = 0;

  private _exitCode: number | null = null;
  private emitted = 0;
  private windowTail = '';
  private accountedWindow: string | undefined;
  private unprovenBytes = 0;
  private unprovenDropLogged = false;
  private truncatedNotified = false;
  private lastPumpError: unknown;
  private pumpChain: Promise<void> = Promise.resolve();
  private readonly pollTimer: AcpTerminalTimerHandle;
  private readonly waitPromise: Promise<number>;
  private released = false;

  constructor(
    private readonly handle: IAcpTerminalHandle,
    private readonly timers: AcpTerminalTimers = ACP_TERMINAL_TIMERS,
  ) {
    this.stdin = new Writable({
      write(_chunk, _encoding, callback) {
        callback();
      },
    });
    this.stdout = new PassThrough();
    const stderr = new PassThrough();
    stderr.end();
    this.stderr = stderr;
    const waitPromise = this.run();
    waitPromise.catch(() => {});
    this.waitPromise = waitPromise;
    this.pollTimer = this.timers.setInterval(() => {
      void this.pump();
    }, OUTPUT_POLL_MS);
    this.pollTimer.unref?.();
  }

  get exitCode(): number | null {
    return this._exitCode;
  }

  wait(): Promise<number> {
    return this.waitPromise;
  }

  async kill(_signal?: NodeJS.Signals): Promise<void> {
    await this.handle.kill();
  }

  async dispose(): Promise<void> {
    if (this.released) return;
    this.released = true;
    this.stopPolling();
    try {
      await this.handle.release();
    } catch (error) {
      log.warn('acp: terminal release failed', {
        terminalId: this.handle.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async run(): Promise<number> {
    try {
      const status = await this.handle.waitForExit();
      this._exitCode = status.exitCode ?? -1;
      const drained = await this.pump();
      if (!drained) {
        log.warn('acp: final terminal output read failed; output may be incomplete', {
          terminalId: this.handle.id,
          error: this.describePumpError(),
        });
      }
      return this._exitCode;
    } finally {
      // A `waitForExit` rejection must not leave the poll timer running or the
      // stdout stream open forever.
      this.stopPolling();
      this.stdout.end();
    }
  }

  private pump(): Promise<boolean> {
    const next = this.pumpChain.then(() => this.pumpOnce());
    this.pumpChain = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  private async pumpOnce(): Promise<boolean> {
    try {
      const { output, truncated } = await this.handle.currentOutput();
      const previous = this.accountedWindow;
      if (truncated === true || output.length < this.emitted) {
        // The client dropped earlier bytes to stay inside `outputByteLimit`, so
        // `output` is now a sliding window whose length stops growing. A window
        // that is byte-identical to the one already accounted for is the idle
        // case: nothing is new and no seam work is needed.
        if (output === previous) return true;
        this.notifyTruncated();
        this.forwardSlidWindow(output, previous);
        this.accountedWindow = output;
        this.emitted = output.length;
        return true;
      }
      const fresh = output.length - this.emitted;
      if (fresh > 0) this.forward(output.slice(this.emitted));
      this.endUnprovenEpisode();
      this.accountedWindow = output;
      this.emitted = output.length;
      return true;
    } catch (error) {
      this.lastPumpError = error;
      return false;
    }
  }

  /**
   * Forward what a slid window adds. The forwarded bytes end with `windowTail`,
   * and in the previous window that tail sat at `previous.length - tail.length`,
   * so the seam cannot start later than that offset in the new window. A
   * candidate is only trusted when the bytes in front of it are the very bytes
   * that stood in front of the tail in the previous window: everything a proven
   * anchor skips is then byte-equal to output that was already forwarded, so a
   * proven anchor never drops content that was never forwarded. Already-
   * forwarded repeated content may still be dropped — by the anchor, by the
   * unchanged-window short-circuit and by the unproven path below; that is the
   * deliberate trade for not re-emitting megabytes of duplicates.
   *
   * Content alone can never prove the seam (a repeating stream repeats its own
   * tail), so a candidate that fails the check cannot be told apart from a
   * coincidental repeat, and re-emitting the whole window is then mostly
   * duplicate volume. It is spent from a budget of one window per proven seam.
   * Once that is used up the window is dropped without forwarding, and that
   * drop is not limited to repeats: in a strictly periodic stream a unique
   * record sitting more than `RESYNC_TAIL_CHARS` behind the window end is never
   * forwarded either, until the next proven seam — the same records base drops,
   * at the price of the flood this budget removes. The drop is logged once per
   * episode. When no candidate exists at all the tail has left the window,
   * everything in it may be unseen, and it is forwarded.
   */
  private forwardSlidWindow(output: string, previous: string | undefined): void {
    const tail = this.windowTail;
    if (previous === undefined || tail.length === 0) {
      this.forward(output);
      return;
    }
    const maxStart = previous.length - tail.length;
    const at = maxStart < 0 ? -1 : output.lastIndexOf(tail, maxStart);
    if (at < 0) {
      this.forward(output);
      return;
    }
    const context = previous.slice(maxStart - at, maxStart);
    if (output.startsWith(context)) {
      this.forward(output.slice(at + tail.length));
      this.endUnprovenEpisode();
      return;
    }
    if (this.unprovenBytes < output.length) {
      this.forward(output);
      this.unprovenBytes += output.length;
      return;
    }
    // Unproven and out of budget: advance the frontier without re-emitting, and
    // say so once per episode so the loss is not silent.
    if (!this.unprovenDropLogged) {
      this.unprovenDropLogged = true;
      log.warn('acp: dropping a terminal window whose seam could not be proven; unseen output may be lost', {
        terminalId: this.handle.id,
        windowBytes: output.length,
      });
    }
    this.windowTail = output.slice(-RESYNC_TAIL_CHARS);
  }

  /** A proven seam ends the unproven-drop episode and refills the budget. */
  private endUnprovenEpisode(): void {
    this.unprovenBytes = 0;
    this.unprovenDropLogged = false;
  }

  private forward(chunk: string): void {
    if (chunk.length === 0) return;
    this.stdout.write(chunk);
    this.windowTail =
      chunk.length >= RESYNC_TAIL_CHARS
        ? chunk.slice(-RESYNC_TAIL_CHARS)
        : (this.windowTail + chunk).slice(-RESYNC_TAIL_CHARS);
  }

  private describePumpError(): string {
    const error = this.lastPumpError;
    return error instanceof Error ? error.message : String(error);
  }

  private notifyTruncated(): void {
    if (this.truncatedNotified) return;
    this.truncatedNotified = true;
    this.stdout.write(TRUNCATION_NOTICE);
  }

  private stopPolling(): void {
    this.timers.clearInterval(this.pollTimer);
  }
}

export class AcpEnvironmentOverlay implements IAgentEnvironmentOverlay {
  declare readonly _serviceBrand: undefined;

  constructor(
    @ISessionContext private readonly session: ISessionContext,
    @IAcpConnection private readonly connection: IAcpConnection,
    private readonly timers: AcpTerminalTimers = ACP_TERMINAL_TIMERS,
  ) {}

  decorate(lease: EnvironmentLease): EnvironmentLease {
    if (lease.environment.identity.environmentId !== LOCAL_ENVIRONMENT_ID) return lease;
    const process = this.connection.terminalEnabled
      ? new AcpProcessService(
          this.session.sessionId,
          this.session.cwd,
          this.connection,
          lease.environment.process!,
          this.timers,
        )
      : lease.environment.process;
    const fs = new AcpHostFileSystem(this.session, this.connection);
    const environment = new Proxy(lease.environment, {
      get: (target, property) => {
        if (property === 'fs') return fs;
        if (property === 'process') return process;
        return Reflect.get(target, property, target);
      },
    });
    return { ...lease, environment };
  }
}

overrideScopedService(
  LifecycleScope.Session,
  IAgentEnvironmentOverlay,
  AcpEnvironmentOverlay,
  ScopeActivation.OnDemand,
  'acp',
);
