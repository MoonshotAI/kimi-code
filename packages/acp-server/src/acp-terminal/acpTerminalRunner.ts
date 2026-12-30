import { PassThrough, Writable, type Readable } from 'node:stream';

import {
  IAgentEnvironmentOverlay,
  LOCAL_ENVIRONMENT_ID,
  type EnvironmentLease,
  type HostProcessOptions,
  type IHostProcess,
  type IHostProcessService,
  ISessionContext,
} from '@moonshot-ai/agent-core-v2';

import { AcpHostFileSystem, IAcpConnection, type IAcpTerminalHandle } from '../acp-fs';

const OUTPUT_BYTE_LIMIT = 4 * 1024 * 1024;
const OUTPUT_POLL_MS = 250;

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
    return new AcpTerminalProcess(handle, this.connection);
  }
}

const WINDOW_NOTICE = '[ACP terminal snapshot boundary: output may be missing or repeated.]\n';

function windowOverlap(previous: string, current: string): { length: number; ambiguous: boolean } {
  const limit = Math.min(previous.length, current.length);
  const borders = new Uint32Array(limit);
  function extend(length: number, code: number): number {
    while (length > 0 && current.charCodeAt(length) !== code) length = borders[length - 1]!;
    return current.charCodeAt(length) === code ? length + 1 : length;
  }
  for (let i = 1; i < limit; i++) {
    borders[i] = extend(borders[i - 1]!, current.charCodeAt(i));
  }
  let length = 0;
  for (let i = previous.length - limit; i < previous.length; i++) {
    length = extend(length, previous.charCodeAt(i));
  }
  return { length, ambiguous: length > 0 && borders[length - 1]! > 0 };
}

class AcpTerminalProcess implements IHostProcess {
  declare readonly _serviceBrand: undefined;
  readonly stdin: Writable;
  readonly stdout: PassThrough;
  readonly stderr: Readable;
  readonly pid = 0;

  private _exitCode: number | null = null;
  private previous = '';
  private truncated = false;
  private ambiguous = false;
  private polling: Promise<void> | undefined;
  private readonly pollTimer: ReturnType<typeof setInterval>;
  private readonly waitPromise: Promise<number>;
  private released = false;

  constructor(
    private readonly handle: IAcpTerminalHandle,
    private readonly connection: IAcpConnection,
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
    this.pollTimer = setInterval(() => {
      this.polling ??= this.pump().finally(() => { this.polling = undefined; });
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
      await this.connection.releaseTerminal(this.handle);
    } catch {
    }
  }

  private async run(): Promise<number> {
    try {
      const status = await this.handle.waitForExit();
      this._exitCode = status.exitCode ?? -1;
      this.stopPolling();
      await this.polling;
      if (!this.released) await this.pump(true);
      if (this.ambiguous) {
        const separator = this.previous && !this.previous.endsWith('\n') ? '\n' : '';
        this.stdout.write(separator + WINDOW_NOTICE.trimEnd());
      }
      return this._exitCode;
    } finally {
      this.stopPolling();
      this.previous = '';
      this.stdout.end();
    }
  }

  private async pump(final = false): Promise<void> {
    try {
      const { output, truncated } = await this.handle.currentOutput();
      if (this.released || this.stdout.writableEnded) return;
      const previous = this.previous;
      const firstTruncation = truncated && !this.truncated;
      this.previous = output;
      this.truncated = truncated;
      if (output.startsWith(previous) && !firstTruncation) {
        if (output.length > previous.length) this.stdout.write(output.slice(previous.length));
        return;
      }

      const overlap = truncated ? windowOverlap(previous, output) : { length: 0, ambiguous: false };
      if (overlap.length <= 1 || (firstTruncation && overlap.length === previous.length)) {
        this.stdout.write((previous && !previous.endsWith('\n') ? '\n' : '') + WINDOW_NOTICE);
        this.stdout.write(output);
        return;
      }
      if (overlap.ambiguous) {
        this.ambiguous = true;
      }
      if (output.length > overlap.length) this.stdout.write(output.slice(overlap.length));
    } catch {
      if (final) this.ambiguous = true;
    }
  }

  private stopPolling(): void {
    clearInterval(this.pollTimer);
  }
}

export class AcpEnvironmentOverlay implements IAgentEnvironmentOverlay {
  declare readonly _serviceBrand: undefined;

  constructor(
    @ISessionContext private readonly session: ISessionContext,
    @IAcpConnection private readonly connection: IAcpConnection,
  ) {}

  decorate(lease: EnvironmentLease): EnvironmentLease {
    if (lease.environment.identity.environmentId !== LOCAL_ENVIRONMENT_ID) return lease;
    const process = this.connection.terminalEnabled
      ? new AcpProcessService(this.session.sessionId, this.session.cwd, this.connection, lease.environment.process!)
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
