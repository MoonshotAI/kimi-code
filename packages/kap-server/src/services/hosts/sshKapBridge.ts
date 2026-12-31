import { spawn, type ChildProcess } from 'node:child_process';
import { Duplex } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';

import type { HostEntry } from '@moonshot-ai/agent-core-v2';
import { rcompare, valid } from 'semver';

import { HOST_API_LEVEL, HOST_PROTOCOL_VERSION } from './hostProtocol';
import type { HostSession } from './hostSession';
import { StdioHostSession } from './stdioHostSession';
import { sshMultiplexArgs, sshMultiplexExitArgs } from './sshOptions';
import {
  bootstrapCommand,
  configuredRemote,
  DEFAULT_REMOTE_BIN,
  parseProbedBins,
  REMOTE_BIN_DISCOVERY,
  remoteKimiCommand,
  type ResolvedRemote,
  WINDOWS_MISSING_COMMAND_RE,
  WINDOWS_REMOTE_BIN_DISCOVERY,
  windowsDiscovery,
  windowsShell,
  windowsSyntaxError,
} from './sshRemote';

export type HostStatus = 'pending' | 'connecting' | 'ready' | 'disconnected';

export type HostConnectFailure =
  | 'host_not_found'
  | 'connection_refused'
  | 'host_unreachable'
  | 'connect_timeout'
  | 'authentication_failed'
  | 'host_key_changed'
  | 'executor_not_found'
  | 'executor_not_found_windows'
  | 'executor_outdated'
  | 'remote_busy'
  | 'remote_start_failed'
  | 'remote_ipc_auth_failed'
  | 'unknown';

interface Discovery {
  readonly remote: ResolvedRemote;
  readonly probed: boolean;
}

interface BootstrapMarker {
  readonly protocol: number | undefined;
  readonly api_level?: number;
  readonly version?: string;
  readonly windows_ipc?: boolean;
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
const MAX_POWERSHELL_HOSTS = 256;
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
  executor_not_found_windows: 'manual',
  executor_outdated: 'manual',
  remote_ipc_auth_failed: 'manual',
};
const ENSURE_DAEMON_FAILURES: Readonly<Record<string, HostConnectFailure>> = {
  version_mismatch_busy: 'remote_busy',
  lock_timeout: 'remote_start_failed',
  start_timeout: 'remote_start_failed',
  ipc_auth_failed: 'remote_ipc_auth_failed',
};

const powerShellHosts = new Set<string>();

export function classifySshFailure(stderr: string, exitCode: number | null): HostConnectFailure {
  if (/Could not resolve hostname|Name or service not known|nodename nor servname/i.test(stderr)) return 'host_not_found';
  if (/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(stderr)) return 'host_key_changed';
  if (/Permission denied|Too many authentication failures/i.test(stderr)) return 'authentication_failed';
  if (/Connection refused/i.test(stderr)) return 'connection_refused';
  if (/No route to host|Network is unreachable/i.test(stderr)) return 'host_unreachable';
  if (/timed out/i.test(stderr)) return 'connect_timeout';
  return classifyExecutorFailure(stderr, exitCode);
}

function classifyExecutorFailure(output: string, exitCode: number | null): 'executor_not_found' | 'executor_outdated' | 'unknown' {
  if (exitCode === 126 || exitCode === 127 || exitCode === 9009 || WINDOWS_MISSING_COMMAND_RE.test(output)) {
    return 'executor_not_found';
  }
  if (/unknown command|unknown option|too many arguments|excess arguments|has been deprecated/i.test(output)) return 'executor_outdated';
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

export function checkBootstrapOutput(
  stdout: string,
  binLabel?: string,
  platform: ResolvedRemote['target'] = 'posix',
): boolean {
  const marker = readMarker(stdout);
  if (marker === undefined) return false;
  const version = marker.version ?? readVersionLine(stdout);
  if (marker.protocol === undefined || marker.protocol < HOST_PROTOCOL_VERSION) throw outdatedError(version, binLabel);
  if (marker.api_level === undefined || marker.api_level < HOST_API_LEVEL) throw outdatedError(version, binLabel);
  if ((platform === 'windows' || windowsShell(stdout)) && marker.windows_ipc !== true) {
    throw outdatedError(version, binLabel);
  }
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

class WindowsShellMismatch extends Error {}

function sshFailure(result: SshResult, remote?: ResolvedRemote): Error {
  const { stdout, stderr, code } = result;
  const failure = classifySshFailure(stderr, code);
  const windowsMissing = code === 9009 || WINDOWS_MISSING_COMMAND_RE.test(stderr);
  const shellMarker = /^"?__KAP_OS__.*$/m;
  if (
    remote?.shell === 'posix' && remote.target === 'posix' && !remote.bin.startsWith('/') &&
    code !== null && code >= 0 && code !== 255 && !SSH_CONNECTION_FAILURES.has(failure) &&
    (windowsShell(stdout) || (!shellMarker.test(stdout) && (windowsMissing || windowsSyntaxError(stderr))))
  ) {
    return new WindowsShellMismatch();
  }
  const detail = stderr.trim() || stdout.replace(shellMarker, '').trim().slice(-MAX_STDOUT_DIAGNOSTIC_CHARS);
  const missingOnWindows = failure === 'executor_not_found' && (remote?.target === 'windows' || windowsMissing);
  return new HostConnectError(
    missingOnWindows ? 'executor_not_found_windows' : failure,
    detail || `ssh exited with code ${String(code)}`,
    readVersionLine(stdout),
  );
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
  private resolvedRemote: ResolvedRemote | undefined;
  private resolving: Promise<Discovery> | undefined;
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
    return this.withRemote(async (remote, probed) => {
      if (probed) return;
      const command = bootstrapCommand(remote, 'server ensure-daemon --probe');
      const result = await this.collect(this.remoteCommandArgs(command), VERSION_TIMEOUT_MS);
      if (!checkBootstrapOutput(result.stdout, remote.bin, remote.target)) throw sshFailure(result, remote);
    });
  }

  private async withRemote<T>(run: (remote: ResolvedRemote, probed: boolean) => Promise<T>): Promise<T> {
    const configured = this.entry.remoteBin;
    let remote = this.resolvedRemote ?? (configured === undefined ? undefined : configuredRemote(configured));
    let retried = false;
    for (;;) {
      let probed = false;
      if (!remote) ({ remote, probed } = await this.discover());
      try {
        const result = await run(remote, probed);
        this.resolvedRemote = remote;
        return result;
      } catch (error) {
        if (this.disposed) throw error;
        if (!retried && configured !== undefined && error instanceof WindowsShellMismatch) {
          remote = { bin: configured, target: 'windows', shell: 'powershell' };
        } else if (
          !retried && configured === undefined && error instanceof HostConnectError &&
          (error.failure === 'executor_not_found' || error.failure === 'executor_not_found_windows')
        ) {
          this.resolvedRemote = undefined;
          remote = undefined;
        } else {
          if (
            error instanceof HostConnectError &&
            error.failure === 'executor_outdated' && error.remoteVersion === undefined
          ) {
            const version = await this.readRemoteVersion(remote);
            if (version !== undefined) throw new HostConnectError(error.failure, error.message, version);
          }
          throw error;
        }
        retried = true;
      }
    }
  }

  private discover(): Promise<Discovery> {
    this.resolving ??= this.discoverRemote().finally(() => {
      this.resolving = undefined;
    });
    return this.resolving;
  }

  private async discoverRemote(): Promise<Discovery> {
    const key = `${this.sshProgram}\0${this.entry.host}\0${this.entry.identityFile ?? ''}`;
    const shells: ResolvedRemote['shell'][] = powerShellHosts.has(key) ? ['powershell', 'posix'] : ['posix', 'powershell'];
    const outdated: (ResolvedRemote & { version?: string })[] = [];
    let fallback: ResolvedRemote | undefined;
    let windows = false;
    for (const shell of shells) {
      const command = shell === 'powershell' ? WINDOWS_REMOTE_BIN_DISCOVERY : REMOTE_BIN_DISCOVERY;
      const result = await this.collect(this.remoteCommandArgs(command), DISCOVERY_TIMEOUT_MS);
      const { code, stdout, stderr } = result;
      if (code === null || code === 255 || code < 0 || (code !== 0 && SSH_CONNECTION_FAILURES.has(classifySshFailure(stderr, code)))) {
        throw sshFailure(result);
      }
      if (shell === 'powershell') {
        if (!windowsDiscovery(stdout)) {
          powerShellHosts.delete(key);
          continue;
        }
        windows = true;
        powerShellHosts.add(key);
        if (powerShellHosts.size > MAX_POWERSHELL_HOSTS) {
          const oldest = powerShellHosts.keys().next().value;
          if (oldest !== undefined) powerShellHosts.delete(oldest);
        }
      } else {
        windows = windowsShell(stdout) || (code !== 0 && windowsSyntaxError(stderr));
      }

      for (const candidate of parseProbedBins(stdout)) {
        const remote: ResolvedRemote = { bin: candidate.bin, shell, target: windows ? 'windows' : 'posix' };
        let error: HostConnectError;
        try {
          if (checkBootstrapOutput(candidate.stdout, remote.bin, remote.target)) return { remote, probed: true };
          const failure = classifyExecutorFailure(candidate.stdout, candidate.code ?? null);
          if (failure === 'executor_not_found') continue;
          error = new HostConnectError(failure, '', readVersionLine(candidate.stdout));
        } catch (caught) {
          if (!(caught instanceof HostConnectError)) throw caught;
          error = caught;
        }
        if (error.failure === 'executor_outdated') {
          outdated.push({ ...remote, version: error.remoteVersion });
        } else {
          fallback ??= remote;
        }
      }
      if (shell === 'powershell' || !windows) break;
    }
    if (outdated.length > 0) {
      for (const candidate of outdated) {
        candidate.version ??= await this.readRemoteVersion(candidate);
      }
      throw outdatedCandidatesError(outdated);
    }
    if (fallback) return { remote: fallback, probed: false };
    throw new HostConnectError(
      windows ? 'executor_not_found_windows' : 'executor_not_found',
      windows
        ? 'kimi was not found on this Windows host (checked %USERPROFILE%\\.kimi-code\\bin\\kimi.exe, PATH, and common install paths); set remote_bin to a kimi.exe path'
        : `kimi was not found on this host (checked ${DEFAULT_REMOTE_BIN}, command -v kimi, and common install paths); set remote_bin to a kimi binary path`,
    );
  }

  private async readRemoteVersion(remote: ResolvedRemote): Promise<string | undefined> {
    if (this.disposed) return undefined;
    const command = remoteKimiCommand(remote.bin, '--version', remote.shell);
    const result = await this.collect(this.remoteCommandArgs(command), VERSION_TIMEOUT_MS);
    return readVersionLine(result.stdout);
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
      const active = await this.withRemote((remote) => this.openSession(remote));
      if (this.disposed) {
        active.session.close(new Error('host bridge disposed'));
        active.child.kill();
        throw new HostConnectError('unknown', 'host bridge disposed');
      }
      this.sessionValue = active;
      this.cancelReconnect();
      this.update('ready');
      return active.session;
    } catch (error) {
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

  private openSession(remote: ResolvedRemote): Promise<ActiveHostSession> {
    if (this.disposed) return Promise.reject(new HostConnectError('unknown', 'host bridge disposed'));
    return new Promise<ActiveHostSession>((resolve, reject) => {
      const child = spawn(
        this.sshProgram,
        this.remoteCommandArgs(bootstrapCommand(remote, 'server ensure-daemon')),
        { stdio: ['pipe', 'pipe', 'pipe'], env: this.env, windowsHide: true },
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
        preMarkerStdout = bootstrap.toString('utf8', 0, lineEnd + 1);
        try {
          if (!checkBootstrapOutput(preMarkerStdout, remote.bin, remote.target)) return;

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
            checkBootstrapOutput(preMarkerStdout, remote.bin, remote.target);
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
          reject(sshFailure({ code, stdout: preMarkerStdout, stderr }, remote));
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

  private remoteCommandArgs(command: string): string[] {
    return [
      '-T',
      ...SSH_OPTIONS,
      ...sshMultiplexArgs({ platform: this.platform }),
      ...identityArgs(this.entry),
      this.entry.host,
      command,
    ];
  }

  private collect(args: readonly string[], timeoutMs: number): Promise<SshResult> {
    if (this.disposed) return Promise.reject(new HostConnectError('unknown', 'host bridge disposed'));
    return new Promise((resolve) => {
      const child = spawn(this.sshProgram, args, { stdio: ['ignore', 'pipe', 'pipe'], env: this.env, windowsHide: true });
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
