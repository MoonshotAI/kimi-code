import { spawn, type ChildProcess } from 'node:child_process';
import { Duplex } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';

import type { HostEntry } from '@moonshot-ai/agent-core-v2';
import { rcompare, valid } from 'semver';

import { HOST_API_LEVEL, HOST_PROTOCOL_VERSION } from './hostProtocol';
import type { HostSession } from './hostSession';
import { StdioHostSession } from './stdioHostSession';
import { sshMultiplexArgs, sshMultiplexExitArgs } from './sshOptions';

export type HostStatus = 'pending' | 'connecting' | 'ready' | 'disconnected';

export type HostConnectFailure =
  | 'host_not_found'
  | 'connection_refused'
  | 'host_unreachable'
  | 'connect_timeout'
  | 'authentication_failed'
  | 'host_key_changed'
  | 'executor_not_found'
  | 'executor_outdated'
  | 'remote_busy'
  | 'remote_start_failed'
  | 'unknown';

interface BootstrapMarker {
  readonly protocol: number | undefined;
  readonly api_level?: number;
  readonly version?: string;
  readonly error?: string;
  readonly message?: string;
}

export class HostConnectError extends Error {
  constructor(
    readonly failure: HostConnectFailure,
    message: string,
    readonly remoteVersion?: string,
  ) {
    super(message);
    this.name = 'HostConnectError';
  }
}

const BOOTSTRAP_MARKER = '__KIMI_ENSURE_DAEMON__';
const DEFAULT_REMOTE_BIN = '~/.kimi-code/bin/kimi';
const DISCOVERY_BIN_TAG = '__KAP_CAND__';
const DISCOVERY_CODE_TAG = '__KAP_END__';
const REMOTE_BIN_DISCOVERY = [
  'for p in "$HOME/.kimi-code/bin/kimi" "$(command -v kimi 2>/dev/null)" "$HOME/.local/bin/kimi" /usr/local/bin/kimi /opt/homebrew/bin/kimi "$HOME/.local/share/pnpm/kimi" "$HOME/Library/pnpm/kimi" "$HOME/.bun/bin/kimi"; do',
  '  [ -n "$p" ] && [ -f "$p" ] && [ -x "$p" ] || continue',
  `  printf '${DISCOVERY_BIN_TAG}%s\\n' "$p"`,
  '  "$p" server ensure-daemon --probe 2>&1',
  '  c=$?',
  `  printf '${DISCOVERY_CODE_TAG}%s\\n' "$c"`,
  'done',
].join('\n');
const BARE_BIN = /^[A-Za-z0-9._+-]+$/;
const VERSION_LINE = /^v?\d+\.\d+\.\d+\S*$/;
const SSH_OPTIONS = [
  '-o',
  'BatchMode=yes',
  '-o',
  'ConnectTimeout=10',
  '-o',
  'ServerAliveInterval=15',
  '-o',
  'ServerAliveCountMax=3',
  '-o',
  'StrictHostKeyChecking=accept-new',
];
const BOOTSTRAP_TIMEOUT_MS = 60_000;
const VERSION_TIMEOUT_MS = 20_000;
const MAX_RECONNECT_DELAY_MS = 30_000;
const RECOVER_PROBE_TIMEOUT_MS = 3_000;
const CONTROL_EXIT_TIMEOUT_MS = 5_000;
const MAX_STDOUT_DIAGNOSTIC_CHARS = 2_048;
const MAX_BOOTSTRAP_MESSAGE_CHARS = 1_024;
const DISCOVERY_TIMEOUT_MS = 30_000;
const SSH_CONNECTION_FAILURES: ReadonlySet<HostConnectFailure> = new Set([
  'host_not_found', 'connection_refused', 'host_unreachable', 'connect_timeout', 'authentication_failed', 'host_key_changed',
]);
const FAILURE_RECOVERY: Readonly<Record<HostConnectFailure, 'backoff' | 'wake' | 'manual'>> = {
  host_not_found: 'backoff',
  connection_refused: 'backoff',
  host_unreachable: 'backoff',
  connect_timeout: 'backoff',
  remote_busy: 'backoff',
  remote_start_failed: 'backoff',
  unknown: 'backoff',
  authentication_failed: 'wake',
  host_key_changed: 'manual',
  executor_not_found: 'manual',
  executor_outdated: 'manual',
};
const ENSURE_DAEMON_FAILURES: Readonly<Record<string, HostConnectFailure>> = {
  version_mismatch_busy: 'remote_busy',
  lock_timeout: 'remote_start_failed',
  start_timeout: 'remote_start_failed',
};

function shQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function remoteBinCommand(remoteBin: string | undefined): string {
  const bin = remoteBin ?? DEFAULT_REMOTE_BIN;
  if (BARE_BIN.test(bin)) return bin;
  return bin.startsWith('~/') ? `"$HOME"/${shQuote(bin.slice(2))}` : shQuote(bin);
}

export function remoteKimiCommand(remoteBin: string | undefined, subcommand: string): string {
  return `${remoteBinCommand(remoteBin)} ${subcommand}`;
}

export function classifySshFailure(stderr: string, exitCode: number | null): HostConnectFailure {
  if (/Could not resolve hostname|Name or service not known|nodename nor servname/i.test(stderr)) return 'host_not_found';
  if (/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(stderr)) return 'host_key_changed';
  if (/Permission denied|Too many authentication failures/i.test(stderr)) return 'authentication_failed';
  if (/Connection refused/i.test(stderr)) return 'connection_refused';
  if (/No route to host|Network is unreachable/i.test(stderr)) return 'host_unreachable';
  if (/timed out/i.test(stderr)) return 'connect_timeout';
  if (exitCode === 126 || exitCode === 127) return 'executor_not_found';
  if (/unknown command|unknown option|too many arguments|excess arguments|has been deprecated/i.test(stderr)) return 'executor_outdated';
  return 'unknown';
}

function readVersionLine(stdout: string): string | undefined {
  return stdout
    .split('\n')
    .map((line) => line.trim())
    .findLast((line) => VERSION_LINE.test(line));
}

function readMarker(stdout: string): BootstrapMarker | undefined {
  const line = stdout.split('\n').find((candidate) => candidate.startsWith(BOOTSTRAP_MARKER));
  if (line === undefined) return undefined;
  try {
    const marker: unknown = JSON.parse(line.slice(BOOTSTRAP_MARKER.length));
    if (typeof marker === 'object' && marker !== null) return marker as BootstrapMarker;
  } catch {
  }
  return undefined;
}

function outdatedError(version: string | undefined, binLabel?: string): HostConnectError {
  const label = version ?? '(unknown version)';
  return new HostConnectError(
    'executor_outdated',
    binLabel === undefined
      ? `kimi ${label} on this host is too old for this app; run \`kimi upgrade\` on the host`
      : `kimi ${label} at ${binLabel} is too old for this app; run \`${binLabel} upgrade\` on the host or set remote_bin to a newer kimi path`,
    version,
  );
}

export function checkBootstrapOutput(stdout: string, binLabel?: string): boolean {
  const marker = readMarker(stdout);
  if (marker === undefined) return false;
  const version = marker.version ?? readVersionLine(stdout);
  if (marker.protocol === undefined || marker.protocol < HOST_PROTOCOL_VERSION) throw outdatedError(version, binLabel);
  if (marker.api_level === undefined || marker.api_level < HOST_API_LEVEL) throw outdatedError(version, binLabel);
  if (marker.error !== undefined) {
    throw new HostConnectError(
      ENSURE_DAEMON_FAILURES[marker.error] ?? 'unknown',
      marker.message ?? marker.error,
      version,
    );
  }
  return true;
}

interface SshResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function sshFailure(result: SshResult): HostConnectError {
  const detail = result.stderr.trim() || result.stdout.trim().slice(-MAX_STDOUT_DIAGNOSTIC_CHARS);
  return new HostConnectError(
    classifySshFailure(result.stderr, result.code),
    detail || `ssh exited with code ${String(result.code)}`,
    readVersionLine(result.stdout),
  );
}

interface ProbedBin {
  readonly bin: string;
  readonly stdout: string;
  readonly code?: number;
}

function parseProbedBins(stdout: string): ProbedBin[] {
  const probed: ProbedBin[] = [];
  const seen = new Set<string>();
  let bin: string | undefined;
  let lines: string[] = [];
  const flush = (code?: number): void => {
    if (bin === undefined || seen.has(bin)) return;
    seen.add(bin);
    probed.push(code === undefined ? { bin, stdout: lines.join('\n') } : { bin, stdout: lines.join('\n'), code });
  };
  for (const line of stdout.split('\n')) {
    if (line.startsWith(DISCOVERY_BIN_TAG)) {
      flush();
      bin = line.slice(DISCOVERY_BIN_TAG.length).trim();
      lines = [];
    } else if (bin !== undefined && line.startsWith(DISCOVERY_CODE_TAG)) {
      flush(Number(line.slice(DISCOVERY_CODE_TAG.length)));
      bin = undefined;
    } else if (bin !== undefined) {
      lines.push(line);
    }
  }
  flush();
  return probed;
}

function highestRemoteVersion(versions: readonly (string | undefined)[]): string | undefined {
  const present = versions.filter((version): version is string => version !== undefined);
  return present.filter((version) => valid(version) !== null).toSorted((a, b) => rcompare(a, b))[0] ?? present[0];
}

function outdatedCandidatesError(outdated: readonly { bin: string; version?: string }[]): HostConnectError {
  const version = highestRemoteVersion(outdated.map((item) => item.version));
  const primary = outdated.find((item) => item.version === version) ?? outdated[0] ?? { bin: DEFAULT_REMOTE_BIN };
  const tried = outdated.map((item) => `${item.bin} (${item.version ?? 'unknown'})`).join(', ');
  return new HostConnectError(
    'executor_outdated',
    `kimi ${version ?? '(unknown version)'} at ${primary.bin} is too old for this app; tried ${tried}; run \`${primary.bin} upgrade\` on the host or set remote_bin to a newer kimi path`.slice(0, MAX_BOOTSTRAP_MESSAGE_CHARS),
    version,
  );
}

function identityArgs(entry: HostEntry): string[] {
  return entry.identityFile === undefined
    ? []
    : ['-i', entry.identityFile, '-o', 'IdentitiesOnly=yes'];
}

function baseSshArgs(entry: HostEntry, platform: NodeJS.Platform): string[] {
  return ['-T', ...SSH_OPTIONS, ...sshMultiplexArgs({ platform }), ...identityArgs(entry)];
}

interface ActiveHostSession {
  readonly session: StdioHostSession;
  readonly child: ChildProcess;
}

function createProcessStream(child: ChildProcess, initial: Buffer): Duplex {
  const source = child.stdout;
  const sink = child.stdin;
  if (source === null || sink === null) {
    return new Duplex({
      read() {},
      write(_chunk, _encoding, callback) {
        callback(new Error('SSH stdio is unavailable'));
      },
    });
  }
  source.pause();
  const onData = (chunk: Buffer): void => {
    if (!stream.push(chunk)) source.pause();
  };
  const onEnd = (): void => {
    stream.push(null);
  };
  const onSourceError = (error: Error): void => {
    stream.destroy(error);
  };
  const onSinkError = (error: Error): void => {
    stream.destroy(error);
  };
  const onChildClose = (): void => {
    stream.destroy();
  };
  const stream = new Duplex({
    read() {
      source.resume();
    },
    write(chunk, encoding, callback) {
      if (sink.destroyed || !sink.writable) {
        callback(new Error('SSH stdin is closed'));
        return;
      }
      sink.write(chunk, encoding, callback);
    },
  });
  source.on('data', onData);
  if (source.readableEnded) {
    stream.push(null);
  } else {
    source.once('end', onEnd);
  }
  source.on('error', onSourceError);
  source.once('close', () => {
    source.off('error', onSourceError);
  });
  sink.on('error', onSinkError);
  sink.once('close', () => {
    sink.off('error', onSinkError);
  });
  child.once('close', onChildClose);
  stream.on('error', () => {
    if (!child.killed && child.exitCode === null && child.signalCode === null) child.kill();
  });
  stream.once('close', () => {
    child.off('close', onChildClose);
    source.off('data', onData);
    source.off('end', onEnd);
    source.destroy();
    sink.destroy();
  });
  if (initial.length > 0) stream.push(initial);
  return stream;
}

export interface SshKapBridgeOptions {
  readonly sshProgram?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly onChange?: () => void;
  readonly platform?: NodeJS.Platform;
}

export class SshKapBridge {
  private statusValue: HostStatus = 'pending';
  private failureValue: HostConnectFailure | undefined;
  private errorValue: string | undefined;
  private remoteVersionValue: string | undefined;
  private sessionValue: ActiveHostSession | undefined;
  private connecting: Promise<HostSession> | undefined;
  private probing: Promise<void> | undefined;
  private resolvedRemoteBin: string | undefined;
  private resolvingBin: Promise<string> | undefined;
  private freshProbeResult: { bin: string; stdout: string } | undefined;
  private readonly children = new Set<ChildProcess>();
  private disposed = false;
  private reconnectAbort: AbortController | undefined;
  private readonly sshProgram: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly platform: NodeJS.Platform;

  constructor(
    private readonly entry: HostEntry,
    private readonly options: SshKapBridgeOptions = {},
  ) {
    this.sshProgram = options.sshProgram ?? 'ssh';
    this.env = options.env ?? process.env;
    this.platform = options.platform ?? process.platform;
  }

  get status(): HostStatus {
    return this.statusValue;
  }

  get failure(): HostConnectFailure | undefined {
    return this.failureValue;
  }

  get error(): string | undefined {
    return this.errorValue;
  }

  get remoteVersion(): string | undefined {
    return this.remoteVersionValue;
  }

  get session(): HostSession | undefined {
    return this.sessionValue?.session;
  }

  connect(): Promise<HostSession> {
    if (this.disposed) return Promise.reject(new HostConnectError('unknown', 'host bridge disposed'));
    if (this.sessionValue !== undefined) return Promise.resolve(this.sessionValue.session);
    return this.establishOnce();
  }

  resumeIfIdle(): Promise<HostSession> | undefined {
    if (this.disposed || this.statusValue !== 'ready' || this.sessionValue !== undefined) return undefined;
    return this.establishOnce();
  }

  start(): void {
    void this.connect().catch(() => {});
  }

  probeHealth(): void {
    if (this.disposed || this.connecting !== undefined) return;
    const active = this.sessionValue;
    if (active !== undefined) this.probeActive(active);
  }

  recover(): void {
    if (this.disposed || this.connecting !== undefined) return;
    const active = this.sessionValue;
    if (active !== undefined) {
      this.probeActive(active);
      return;
    }
    if (this.statusValue === 'ready') return;
    if (this.failureValue !== undefined && FAILURE_RECOVERY[this.failureValue] === 'manual') return;
    this.cancelReconnect();
    this.start();
  }

  private probeActive(active: ActiveHostSession): void {
    this.probing ??= active.session
      .request({ method: 'GET', path: '/api/v1/healthz', headers: {}, timeoutMs: RECOVER_PROBE_TIMEOUT_MS })
      .then(
        () => {},
        async () => {
          if (this.disposed || this.sessionValue !== active) return;
          this.sessionValue = undefined;
          active.session.close(new Error('host health check failed'));
          active.child.kill();
          this.update('connecting', this.failureValue, this.errorValue);
          await this.exitControlMaster();
          if (!this.disposed) this.start();
        },
      )
      .finally(() => {
        this.probing = undefined;
      });
  }

  private async exitControlMaster(): Promise<void> {
    const exitArgs = sshMultiplexExitArgs({ platform: this.platform });
    if (exitArgs.length === 0) return;
    await this.collect([...exitArgs, this.entry.host], CONTROL_EXIT_TIMEOUT_MS);
  }

  private cancelReconnect(): void {
    this.reconnectAbort?.abort();
    this.reconnectAbort = undefined;
  }

  private establishOnce(): Promise<HostSession> {
    this.connecting ??= this.establish().finally(() => {
      this.connecting = undefined;
    });
    return this.connecting;
  }

  dispose(): void {
    this.disposed = true;
    this.cancelReconnect();
    const active = this.sessionValue;
    this.sessionValue = undefined;
    active?.session.close(new Error('host bridge disposed'));
    active?.child.kill();
    for (const child of this.children) child.kill();
  }

  async probe(): Promise<void> {
    const bin = await this.remoteBinToUse();
    const fresh = this.freshProbeResult;
    this.freshProbeResult = undefined;
    if (fresh?.bin === bin && checkBootstrapOutput(fresh.stdout, bin)) return;
    const result = await this.collect(
      [
        ...baseSshArgs(this.entry, this.platform),
        this.entry.host,
        remoteKimiCommand(bin, 'server ensure-daemon --probe'),
      ],
      VERSION_TIMEOUT_MS,
    );
    if (checkBootstrapOutput(result.stdout, bin)) return;
    throw await this.withOutdatedVersion(sshFailure(result), bin);
  }

  private remoteBinToUse(): Promise<string> {
    if (this.entry.remoteBin) return Promise.resolve(this.entry.remoteBin);
    if (this.resolvedRemoteBin !== undefined) return Promise.resolve(this.resolvedRemoteBin);
    this.resolvingBin ??= this.resolveRemoteBin().finally(() => {
      this.resolvingBin = undefined;
    });
    return this.resolvingBin;
  }

  private async resolveRemoteBin(): Promise<string> {
    const discovery = await this.collect(
      [...baseSshArgs(this.entry, this.platform), this.entry.host, REMOTE_BIN_DISCOVERY],
      DISCOVERY_TIMEOUT_MS,
    );
    const { code, stderr } = discovery;
    if (
      code !== 0 &&
      (code === null || code === 255 || code < 0 || SSH_CONNECTION_FAILURES.has(classifySshFailure(stderr, code)))
    ) {
      throw sshFailure(discovery);
    }

    const outdated: { bin: string; version?: string }[] = [];
    let fallbackBin: string | undefined;
    for (const { bin, stdout, code: probeCode } of parseProbedBins(discovery.stdout)) {
      if (this.disposed) throw new HostConnectError('unknown', 'host bridge disposed');
      let error: HostConnectError;
      try {
        if (checkBootstrapOutput(stdout, bin)) {
          this.resolvedRemoteBin = bin;
          this.freshProbeResult = { bin, stdout };
          return bin;
        }
        const failure = classifySshFailure(stdout, probeCode ?? null);
        if (failure === 'executor_not_found') continue;
        if (failure !== 'executor_outdated') {
          fallbackBin ??= bin;
          continue;
        }
        error = new HostConnectError('executor_outdated', '', readVersionLine(stdout));
      } catch (caught) {
        if (!(caught instanceof HostConnectError)) throw caught;
        error = caught;
      }
      if (error.failure === 'executor_outdated') {
        const resolved = await this.withOutdatedVersion(error, bin);
        outdated.push({ bin, version: resolved instanceof HostConnectError ? resolved.remoteVersion : undefined });
      } else if (SSH_CONNECTION_FAILURES.has(error.failure)) {
        throw error;
      } else {
        fallbackBin ??= bin;
      }
    }
    if (outdated.length > 0) throw outdatedCandidatesError(outdated);
    if (fallbackBin !== undefined) return fallbackBin;
    throw new HostConnectError(
      'executor_not_found',
      `kimi was not found on this host (checked ${DEFAULT_REMOTE_BIN}, command -v kimi, and common install paths); set remote_bin to a kimi binary path`.slice(0, MAX_BOOTSTRAP_MESSAGE_CHARS),
    );
  }

  private async withOutdatedVersion(error: unknown, bin?: string): Promise<unknown> {
    if (
      this.disposed ||
      !(error instanceof HostConnectError) ||
      error.failure !== 'executor_outdated' ||
      error.remoteVersion !== undefined
    ) {
      return error;
    }
    const result = await this.collect(
      [
        ...baseSshArgs(this.entry, this.platform),
        this.entry.host,
        `${remoteBinCommand(bin ?? this.resolvedRemoteBin ?? this.entry.remoteBin)} --version`,
      ],
      VERSION_TIMEOUT_MS,
    );
    const version = readVersionLine(result.stdout);
    return version === undefined ? error : new HostConnectError(error.failure, error.message, version);
  }

  private update(status: HostStatus, failure?: HostConnectFailure, error?: string): void {
    this.statusValue = status;
    this.failureValue = failure;
    this.errorValue = error;
    this.options.onChange?.();
  }

  private async establish(): Promise<HostSession> {
    if (this.statusValue !== 'ready') this.update('connecting', this.failureValue, this.errorValue);
    try {
      const active = await this.openSession();
      if (this.disposed) {
        active.session.close(new Error('host bridge disposed'));
        active.child.kill();
        throw new HostConnectError('unknown', 'host bridge disposed');
      }
      this.sessionValue = active;
      this.cancelReconnect();
      this.update('ready');
      return active.session;
    } catch (caught) {
      const error = await this.withOutdatedVersion(caught);
      const failure = error instanceof HostConnectError ? error.failure : 'unknown';
      const message = error instanceof Error ? error.message : String(error);
      this.sessionValue = undefined;
      if (this.disposed) throw error instanceof HostConnectError ? error : new HostConnectError(failure, message);
      if (error instanceof HostConnectError && error.remoteVersion !== undefined) {
        this.remoteVersionValue = error.remoteVersion;
      }
      this.update('disconnected', failure, message);
      if (FAILURE_RECOVERY[failure] === 'backoff') void this.reconnect();
      throw error instanceof HostConnectError ? error : new HostConnectError(failure, message);
    }
  }

  private async openSession(): Promise<ActiveHostSession> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await this.openSessionWithBin(await this.remoteBinToUse());
      } catch (error) {
        lastError = error;
        if (this.disposed || this.entry.remoteBin || !(error instanceof HostConnectError) || error.failure !== 'executor_not_found') throw error;
        this.resolvedRemoteBin = undefined;
        this.freshProbeResult = undefined;
      }
    }
    throw lastError;
  }

  private openSessionWithBin(bin: string): Promise<ActiveHostSession> {
    if (this.disposed) return Promise.reject(new HostConnectError('unknown', 'host bridge disposed'));
    return new Promise<ActiveHostSession>((resolve, reject) => {
      const child = spawn(
        this.sshProgram,
        [
          ...baseSshArgs(this.entry, this.platform),
          this.entry.host,
          remoteKimiCommand(bin, 'server ensure-daemon'),
        ],
        { stdio: ['pipe', 'pipe', 'pipe'], env: this.env },
      );
      this.track(child);
      if (this.disposed) {
        child.kill();
        reject(new HostConnectError('unknown', 'host bridge disposed'));
        return;
      }

      let bootstrap = Buffer.alloc(0);
      let preMarkerStdout = '';
      let stderr = '';
      let settled = false;
      let activeSession: ActiveHostSession | undefined;
      const timer = setTimeout(() => {
        stderr += '\nssh timed out';
        child.kill();
      }, BOOTSTRAP_TIMEOUT_MS);
      const finishReject = (error: HostConnectError): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.kill();
        reject(error);
      };

      const onStdout = (chunk: Buffer): void => {
        bootstrap = Buffer.concat([bootstrap, chunk]);
        const markerIndex = bootstrap.indexOf(`\n${BOOTSTRAP_MARKER}`);
        const markerStart = bootstrap.toString('utf8', 0, BOOTSTRAP_MARKER.length) === BOOTSTRAP_MARKER
          ? 0
          : markerIndex < 0 ? -1 : markerIndex + 1;
        if (markerStart < 0) return;
        const lineEnd = bootstrap.indexOf('\n', markerStart);
        if (lineEnd < 0) return;
        let marker: unknown;
        try {
          marker = JSON.parse(bootstrap.toString('utf8', markerStart + BOOTSTRAP_MARKER.length, lineEnd));
        } catch {
          return;
        }
        if (typeof marker !== 'object' || marker === null) return;
        preMarkerStdout = bootstrap.toString('utf8', 0, lineEnd + 1);
        try {
          if (!checkBootstrapOutput(preMarkerStdout, bin)) return;

          clearTimeout(timer);
          child.stdout?.off('data', onStdout);
          const stream = createProcessStream(child, bootstrap.subarray(lineEnd + 1));
          const session = new StdioHostSession(stream);
          activeSession = { session, child };
          settled = true;
          resolve(activeSession);
        } catch (error) {
          finishReject(error instanceof HostConnectError ? error : new HostConnectError('unknown', String(error)));
        }
      };
      child.stdout?.on('data', onStdout);
      child.stdout?.on('end', () => {
        if (activeSession !== undefined) return;
        if (bootstrap.length > 0) {
          preMarkerStdout = bootstrap.toString('utf8');
          try {
            checkBootstrapOutput(preMarkerStdout, bin);
          } catch (error) {
            finishReject(error instanceof HostConnectError ? error : new HostConnectError('unknown', String(error)));
          }
        }
      });

      child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
        stderr += chunk;
      });
      child.on('error', (error) => {
        stderr += error.message;
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          preMarkerStdout ||= bootstrap.toString('utf8');
          reject(sshFailure({ code, stdout: preMarkerStdout, stderr }));
          return;
        }
        if (activeSession !== undefined) {
          activeSession.session.close();
          if (this.sessionValue !== activeSession) return;
          this.sessionValue = undefined;
          if (this.disposed || this.statusValue !== 'ready' || code === 0) return;
          this.update('connecting', this.failureValue, this.errorValue);
          void this.reconnect();
        }
      });
    });
  }

  private async reconnect(): Promise<void> {
    if (this.reconnectAbort !== undefined || this.disposed) return;
    const controller = new AbortController();
    this.reconnectAbort = controller;
    try {
      for (
        let delay = 1000;
        !this.disposed && !controller.signal.aborted;
        delay = Math.min(delay * 2, MAX_RECONNECT_DELAY_MS)
      ) {
        await sleep(delay, undefined, { signal: controller.signal }).catch(() => {});
        if (this.disposed || controller.signal.aborted || this.sessionValue !== undefined) return;
        try {
          await this.establishOnce();
          return;
        } catch (error) {
          if (error instanceof HostConnectError && FAILURE_RECOVERY[error.failure] !== 'backoff') return;
        }
      }
    } finally {
      if (this.reconnectAbort === controller) this.reconnectAbort = undefined;
    }
  }

  private track(child: ChildProcess): void {
    if (this.disposed) {
      child.kill();
      return;
    }
    this.children.add(child);
    child.on('close', () => {
      this.children.delete(child);
    });
  }

  private collect(args: readonly string[], timeoutMs: number): Promise<SshResult> {
    return new Promise((resolve) => {
      const child = spawn(this.sshProgram, args, { stdio: ['ignore', 'pipe', 'pipe'], env: this.env });
      this.track(child);
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        stderr += '\nssh timed out';
        child.kill();
      }, timeoutMs);
      child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
        stdout += chunk;
      });
      child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
        stderr += chunk;
      });
      child.on('error', (error) => {
        stderr += error.message;
      });
      child.once('close', (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
    });
  }
}
