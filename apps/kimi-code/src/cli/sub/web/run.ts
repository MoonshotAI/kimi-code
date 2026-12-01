/**
 * `kimi web` — run the local server in the foreground and open the web UI.
 *
 * The server always runs in the current process, attached to the terminal,
 * and shuts down cleanly on SIGINT/SIGTERM. `--no-open` skips the browser.
 * Multiple instances can share the home directory: each registers itself in
 * the instance registry and takes the next free port (see kap-server's
 * `startServer`).
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import {
  KIMI_AGENT_PROTOCOL_VERSION,
  type IAuthTokenService,
  type ServerLogger,
} from '@moonshot-ai/kap-server';
import { shutdownTelemetry, track } from '@moonshot-ai/kimi-telemetry';
import chalk from 'chalk';

import { resolvePluginNodeRunner } from '#/cli/plugin-node-runner';
import {
  CLI_SHUTDOWN_TIMEOUT_MS,
  CLI_USER_AGENT_PRODUCT,
  WEB_USER_AGENT_SUFFIX,
  CLI_MSH_PLATFORM,
} from '#/constant/app';
import { t } from '#/i18n';
import { getNativeWebAssetsDir } from '#/native/web-assets';
import { darkColors } from '#/tui/theme/colors';
import { openUrl as defaultOpenUrl } from '#/utils/open-url';
import { getDataDir } from '#/utils/paths';
import { generateRemoteControlQr } from '#/utils/remote-control-qr';

import { createKimiCodeHostIdentity } from '../../host-identity';
import { getHostPackageRoot, getVersion } from '../../version';
import {
  accessUrlLines,
  browserOpenOrigin,
  buildOpenableUrl,
  isLoopbackHost,
  splitTokenFragment,
} from './access-urls';
import { type NetworkAddress } from './networks';
import type {
  RemoteControlHandle,
  RemoteControlOptions,
  RemoteControlStatus,
} from './remote-control';
import {
  DEFAULT_FOREGROUND_LOG_LEVEL,
  parseServerOptions,
  tryResolveServerToken,
  type ParsedServerOptions,
  type ServerCliOptions,
} from './shared';

const WEB_ASSETS_DIR = 'dist-web';

/**
 * Minimal surface `runServerInProcess` needs from the server. kap-server's
 * `RunningServer` is adapted to it (it returns `{ host, port, close }`
 * instead of `{ address, logger, close }`).
 */
interface RoutedServer {
  readonly address: string;
  readonly logger: ServerLogger;
  close(): Promise<void>;
}

export interface WebCliOptions extends ServerCliOptions {
  open?: boolean;
  json?: boolean;
  remoteControl?: boolean;
  headless?: boolean;
}

export interface ForegroundControls {
  /** Ask the foreground runner to shut the server down and exit (like SIGINT). */
  requestShutdown(reason: string): void;
}

export interface ForegroundProcess {
  once(signal: NodeJS.Signals, listener: () => void): unknown;
  exit(code?: number): never | void;
}

export interface ForegroundIO {
  readonly process?: ForegroundProcess;
  readonly stderr?: Pick<NodeJS.WriteStream, 'write'>;
}

export interface StartForegroundHooks {
  /** Fires once the server is listening, before the foreground runner blocks. */
  onReady?: (origin: string, controls?: ForegroundControls) => void | Promise<void>;
  onShutdown?: (reason: string) => void | Promise<void>;
}

/** One teardown step of the foreground server, named for failure reporting. */
export interface ShutdownStep {
  readonly name: string;
  run(): void | Promise<void>;
}

/**
 * Run every teardown step, each isolated from the others, and return the names
 * of the ones that failed.
 *
 * Every step must be attempted: `close()` releasing the port/lock and flushing
 * telemetry is strictly more important than an earlier `onShutdown` hook
 * throwing, and the caller needs the failure list to pick an exit code. The
 * pre-fix code shared one `try` between `close()` and `shutdownTelemetry()`, so
 * a rejecting `close()` skipped the telemetry flush entirely.
 */
export async function runShutdownSteps(steps: readonly ShutdownStep[]): Promise<readonly string[]> {
  const failures: string[] = [];
  for (const step of steps) {
    try {
      await step.run();
    } catch {
      failures.push(step.name);
    }
  }
  return failures;
}

/** Teardown failures are reported to the caller and, for scripts, the exit code. */
export function shutdownExitCode(failures: readonly string[]): 0 | 1 {
  return failures.length === 0 ? 0 : 1;
}

export interface WebCommandDeps {
  /** Foreground runner; defaults to the real in-process runner when omitted. */
  startServerForeground?: (
    options: ParsedServerOptions,
    hooks?: StartForegroundHooks,
  ) => Promise<never>;
  startRemoteControl?: (options: RemoteControlOptions) => Promise<RemoteControlHandle>;
  openUrl(url: string): void;
  /**
   * Best-effort read of the server's persistent bearer token. When it returns
   * a token, the ready banner prints it and the opened Web UI URL carries it in
   * the `#token=` fragment (M5.5). Optional so callers/tests that don't supply
   * it simply print/open the plain origin.
   */
  resolveToken?: () => string | undefined;
  /**
   * Non-loopback interface addresses to display for a wildcard bind. Defaults
   * to the machine's own interfaces (`listNetworkAddresses()`); inject a fixed
   * list in tests for deterministic output.
   */
  networkAddresses?: NetworkAddress[];
  stdout: Pick<NodeJS.WriteStream, 'write'>;
  stderr: Pick<NodeJS.WriteStream, 'write'>;
}

/**
 * Build the Web UI URL, carrying the bearer token in the URL fragment.
 *
 * The token rides in `#token=<token>` — a client-side fragment that is never
 * sent to the server (so it never appears in server access logs) and is not
 * logged by proxies. The Web UI reads it from `location.hash` after load.
 */
export function buildWebUrl(origin: string, token: string): string {
  return buildOpenableUrl(origin, token);
}

export { buildWebCommand } from './command';

function createEphemeralAuthTokenService(secret: string): IAuthTokenService {
  const expected = Buffer.from(secret, 'utf8');
  return {
    _serviceBrand: undefined,
    getToken: () => secret,
    isValid: async (candidate: string) => {
      const actual = Buffer.from(candidate, 'utf8');
      return actual.length === expected.length && timingSafeEqual(actual, expected);
    },
  };
}

export function formatJsonBootLine(origin: string, token: string): string {
  const trimmed = origin.replace(/\/+$/, '');
  const schemeIdx = trimmed.indexOf('://');
  const scheme = schemeIdx >= 0 ? trimmed.slice(0, schemeIdx) : 'http';
  const hostPort = schemeIdx >= 0 ? trimmed.slice(schemeIdx + 3) : trimmed;
  const lastColon = hostPort.lastIndexOf(':');
  const rawHost = lastColon >= 0 ? hostPort.slice(0, lastColon) : hostPort;
  const portSuffix = lastColon >= 0 ? hostPort.slice(lastColon) : '';
  const canonicalHost =
    rawHost === '' || rawHost === '0.0.0.0'
      ? '127.0.0.1'
      : rawHost === '::'
        ? '[::1]'
        : rawHost.includes(':') && !rawHost.startsWith('[')
          ? `[${rawHost}]`
          : rawHost;
  const normalizedOrigin = `${scheme}://${canonicalHost}${portSuffix}`;
  const url = new URL(normalizedOrigin);
  const wsProtocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${wsProtocol}//${url.host}/api/v1/ws`;
  return `${JSON.stringify({
    origin: normalizedOrigin,
    ws_url: wsUrl,
    token,
    kimi_agent_protocol_version: KIMI_AGENT_PROTOCOL_VERSION,
  })}\n`;
}

export async function handleWebCommand(
  opts: WebCliOptions,
  deps: WebCommandDeps = DEFAULT_WEB_COMMAND_DEPS,
): Promise<void> {
  const parsed = parseServerOptions(opts);
  const jsonMode = opts.json === true;
  if (jsonMode && opts.remoteControl === true) {
    throw new Error(t('tui.statusMessages.jsonOptionConflict', { option: '--remote-control' }));
  }
  if (jsonMode && parsed.dangerousBypassAuth) {
    throw new Error(t('tui.statusMessages.jsonOptionConflict', { option: '--dangerous-bypass-auth' }));
  }
  if (jsonMode && parsed.socketPath !== undefined) {
    throw new Error(t('tui.statusMessages.jsonOptionConflict', { option: '--socket' }));
  }
  if (jsonMode && parsed.debugEndpoints) {
    throw new Error(t('tui.statusMessages.jsonOptionConflict', { option: '--debug-endpoints' }));
  }
  if (jsonMode && parsed.allowRemoteShutdown) {
    throw new Error(t('tui.statusMessages.jsonOptionConflict', { option: '--allow-remote-shutdown' }));
  }
  if (opts.remoteControl === true && parsed.dangerousBypassAuth) {
    throw new Error(t('tui.statusMessages.rcCannotCombineWithBypassAuth'));
  }
  if (opts.remoteControl === true && !isLoopbackHost(parsed.host)) {
    throw new Error(t('tui.statusMessages.rcRequiresLoopbackHost'));
  }
  const ephemeralToken = jsonMode ? randomBytes(32).toString('base64url') : undefined;
  const runOptions: ParsedServerOptions = jsonMode
    ? {
        ...parsed,
        authTokenService: createEphemeralAuthTokenService(ephemeralToken ?? ''),
        skipInstanceRegistry: true,
        logToStderr: true,
      }
    : { ...parsed, ...(opts.headless === true ? { headless: true } : {}) };
  const run = deps.startServerForeground ?? startServerForeground;
  let remoteControl: RemoteControlHandle | undefined;
  await run(runOptions, {
    onReady: async (origin, controls) => {
      if (parsed.socketPath !== undefined) return;
      if (jsonMode) {
        deps.stdout.write(formatJsonBootLine(origin, ephemeralToken ?? ''));
        return;
      }
      // Resolve the persistent token only once the server is up: a fresh
      // server writes `server.token` on first boot, so reading it beforehand
      // would miss first-time starts and the browser would hit the auth gate.
      // It is printed in the ready banner and rides in the opened Web UI
      // URL's `#token=` fragment (M5.5); falls back to the plain origin / no
      // token line when unavailable. When auth is bypassed, the token is
      // meaningless and is intentionally NOT shown or carried in the URL.
      const token = parsed.dangerousBypassAuth ? undefined : deps.resolveToken?.();
      if (opts.remoteControl === true) {
        if (token === undefined) throw new Error(t('tui.statusMessages.unableToReadServerToken'));
        // The remote-control client and the region store pull the SDK stack;
        // load them only when a remote-control session actually starts.
        const [
          { persistedKimiOAuthRef },
          { formatRemoteControlOutput, formatRemoteControlStatus, startRemoteControl },
        ] = await Promise.all([import('#/utils/region'), import('./remote-control')]);
        const dataDir = getDataDir();
        const persisted = persistedKimiOAuthRef();
        let outputReady = false;
        const pendingStatuses: string[] = [];
        const onStatus = (status: RemoteControlStatus): void => {
          const line = formatRemoteControlStatus(status);
          if (outputReady) deps.stdout.write(line);
          else pendingStatuses.push(line);
        };
        remoteControl = await (deps.startRemoteControl ?? startRemoteControl)({
          homeDir: dataDir,
          localOrigin: origin,
          localServerToken: token,
          clientVersion: `${CLI_USER_AGENT_PRODUCT}/${getVersion()}`,
          urlSource: CLI_MSH_PLATFORM,
          configuredOAuthKey: persisted?.key,
          configuredOAuthHost: persisted?.oauthHost,
          stderr: deps.stderr,
          onStatus,
        });
        void remoteControl.closed.then(
          (reason) => {
            if (reason === 'user_requested') {
              controls?.requestShutdown('remote_control_user_requested');
            }
          },
          (error) => {
            deps.stderr.write(
              `${t('cli.commandDescriptions.remoteControlLockReleaseFailed', {
                error: error instanceof Error ? error.message : String(error),
              })}\n`,
            );
            controls?.requestShutdown('remote_control_closed');
          },
        );
        const qrCode = await generateRemoteControlQr(remoteControl.url, dataDir);
        deps.stdout.write(
          formatRemoteControlOutput({
            url: remoteControl.url,
            localOrigin: origin,
            localServerToken: token,
            deviceName: remoteControl.deviceName,
            qrCode: qrCode.terminal,
            pngPath: qrCode.pngPath,
          }),
        );
        outputReady = true;
        for (const line of pendingStatuses) deps.stdout.write(line);
        if (opts.open === true) deps.openUrl(remoteControl.url);
        return;
      }
      deps.stdout.write(
        parsed.logLevel === DEFAULT_FOREGROUND_LOG_LEVEL
          ? formatReadyBanner(origin, parsed.host, {
              token,
              networkAddresses: deps.networkAddresses,
              dangerousBypassAuth: parsed.dangerousBypassAuth,
            })
          : formatReadyLine(origin, token, parsed.dangerousBypassAuth),
      );
      if (opts.open === true) {
        const openOrigin = browserOpenOrigin(origin);
        deps.openUrl(token !== undefined ? buildWebUrl(openOrigin, token) : openOrigin);
      }
    },
    onShutdown: async () => {
      await remoteControl?.close();
    },
  });
}

function formatReadyLine(
  origin: string,
  token: string | undefined,
  dangerousBypassAuth = false,
): string {
  const notice = dangerousBypassAuth ? `${formatDangerNoticeLines().join('\n')}\n` : '';
  return `${notice}${t('tui.statusMessages.serverReadyLinePrefix')}${buildOpenableUrl(origin, token)}\n`;
}

/**
 * Red, impossible-to-miss notice emitted when `--dangerous-bypass-auth`
 * disables the bearer-token gate. Shared by the full ready banner and the
 * compact one-line output so the warning always shows regardless of log level.
 */
function formatDangerNoticeLines(): string[] {
  const danger = (text: string): string => chalk.hex(darkColors.error)(text);
  const dangerBold = (text: string): string => chalk.bold.hex(darkColors.error)(text);
  const stopHint = t('tui.statusMessages.serverDangerStopHint');
  const [stopHintBefore = stopHint, stopHintAfter = ''] = stopHint.split('{{key}}');
  return [
    `  ${dangerBold(t('tui.statusMessages.serverDangerAuthDisabled'))}`,
    `  ${danger(t('tui.statusMessages.serverDangerAnyoneAccess'))}`,
    `  ${danger(stopHintBefore)}${dangerBold('Ctrl+C')}${danger(stopHintAfter)}`,
  ];
}

/**
 * `kimi web` — runs the local server in-process, attached to the current
 * terminal. Resolves only via `process.exit` (SIGINT/SIGTERM).
 */
export async function startServerForeground(
  options: ParsedServerOptions,
  hooks: StartForegroundHooks = {},
  io: ForegroundIO = {},
): Promise<never> {
  return runServerInProcess(options, hooks, io);
}

/**
 * Run the startup-failure teardown without ever replacing the original
 * failure: an `onShutdown` hook or a cleanup step that also throws has its
 * error attached to the thrown error instead of taking its place.
 */
export async function reportStartupFailure(
  error: unknown,
  onShutdown: () => void | Promise<void>,
  cleanup: () => Promise<void>,
): Promise<never> {
  try {
    await onShutdown();
  } catch (shutdownError) {
    attachStartupCleanupError(error, 'shutdownError', shutdownError);
  }
  try {
    await cleanup();
  } catch (cleanupError) {
    attachStartupCleanupError(error, 'cleanupError', cleanupError);
  }
  throw error;
}

function attachStartupCleanupError(error: unknown, key: string, value: unknown): void {
  if (typeof error !== 'object' || error === null) return;
  Object.defineProperty(error, key, {
    value,
    enumerable: false,
    configurable: true,
    writable: true,
  });
}

/**
 * Start the server in the current process and block until shutdown.
 * `onReady` fires once the server is listening.
 */
async function runServerInProcess(
  options: ParsedServerOptions,
  hooks: StartForegroundHooks,
  io: ForegroundIO,
): Promise<never> {
  const foregroundProcess = io.process ?? process;
  const stderr = io.stderr ?? process.stderr;
  const version = getVersion();
  // Registers the telemetry provider for `track` / `shutdownTelemetry`; the
  // client itself is not passed into kap-server.
  const { initializeServerTelemetry } = await import('../../telemetry');
  initializeServerTelemetry({ version });

  let running: RoutedServer | undefined;
  let stopping = false;

  async function shutdown(reason: string): Promise<void> {
    if (stopping) return;
    stopping = true;
    running?.logger.info({ reason }, 'server shutting down');
    const steps: ShutdownStep[] = [
      {
        name: 'onShutdown',
        run: async () => {
          await hooks.onShutdown?.(reason);
        },
      },
      {
        name: 'close',
        run: async () => {
          await running?.close();
        },
      },
      {
        name: 'telemetry',
        run: async () => {
          await shutdownTelemetry({ timeoutMs: CLI_SHUTDOWN_TIMEOUT_MS });
        },
      },
    ];
    const failures = await runShutdownSteps(steps);
    // The logger defaults to `silent`, so a teardown failure would otherwise be
    // invisible: report it on stderr (the same channel the action uses for
    // errors) and make the exit code carry it for scripts.
    for (const name of failures) {
      running?.logger.error({ reason, step: name }, 'server shutdown step failed');
      stderr.write(t('tui.statusMessages.serverShutdownStepFailed', { step: name }) + '\n');
    }
    foregroundProcess.exit(shutdownExitCode(failures));
  }

  // kap-server (the DI × Scope engine server) is the only server flavor. Its
  // `startServer` returns `{ host, port, close }` rather than `{ address,
  // logger, close }`, so adapt it to the `RoutedServer` surface the rest of
  // this runner consumes.
  const { createServerLogger, startServer } = await import('@moonshot-ai/kap-server');
  const logger = createServerLogger({
    level: options.logLevel,
    stream: options.logToStderr === true ? process.stderr : undefined,
  });
  const webAssetsDir = serverWebAssetsDir(
    process.env,
    getNativeWebAssetsDir(),
    options.headless === true,
  );
  if (webAssetsDir === undefined) {
    logger.info('dev mode: web assets not built; starting the API server without the web UI');
  }
  const v2 = await startServer({
    host: options.host,
    port: options.port,
    // Report the CLI's product version as `server_version` (/meta, web UI)
    // rather than kap-server's private package version.
    serverVersion: version,
    // The CLI's host identity: feeds the engine's bootstrap client identity
    // and the derived outbound headers (User-Agent + X-Msh-*), so web-UI
    // OAuth flows and model / WebSearch requests carry the CLI identity. The
    // `web` User-Agent suffix distinguishes web-UI traffic from direct CLI
    // runs upstream (same product token, same platform).
    hostIdentity: {
      ...createKimiCodeHostIdentity(version),
      userAgentSuffix: WEB_USER_AGENT_SUFFIX,
    },
    logLevel: options.logLevel,
    pluginNodeRunner: resolvePluginNodeRunner(),
    logger,
    debugEndpoints: options.debugEndpoints,
    insecureNoTls: options.insecureNoTls,
    allowRemoteShutdown: options.allowRemoteShutdown,
    allowedHosts: options.allowedHosts,
    authTokenService: options.authTokenService,
    skipInstanceRegistry: options.skipInstanceRegistry,
    disableAuth: options.dangerousBypassAuth,
    webTitle: options.webTitle,
    socketPath: options.socketPath,
    managedBy: options.managedBy,
    // Attach the engine's cloud telemetry appender (still gated by the config
    // `telemetry` toggle). Complements the CLI-side provider registered by
    // `initializeServerTelemetry` above, which only covers host-level events.
    telemetry: true,
    webAssetsDir,
  });
  logger.info('serving the REST/WS API and the bundled web UI');
  running = {
    address:
      options.socketPath === undefined ? `http://${v2.host}:${v2.port}` : `unix:${options.socketPath}`,
    logger,
    close: () => v2.close(),
  };

  track('server_started', { daemon: false });

  foregroundProcess.once('SIGINT', () => {
    void shutdown('SIGINT');
  });
  foregroundProcess.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  running.logger.info({ address: running.address }, 'server ready');

  try {
    await hooks.onReady?.(running.address, {
      requestShutdown: (reason) => void shutdown(reason),
    });
  } catch (error) {
    await reportStartupFailure(
      error,
      async () => {
        await hooks.onShutdown?.('startup_failed');
      },
      async () => {
        await running.close();
        await shutdownTelemetry({ timeoutMs: CLI_SHUTDOWN_TIMEOUT_MS }).catch(() => {});
      },
    );
  }

  return new Promise<never>(() => {
    // Keeps the event loop alive; the process ends via shutdown()/process.exit.
  });
}

/**
 * Resolve the web assets directory passed to kap-server. In dev mode
 * (`KIMI_CODE_DEV_SERVER=1`, set by the repo's `dev:server` script) a missing
 * `dist-web` build is tolerated: the server starts API-only
 * and the web UI is expected to come from a Vite dev server (the web UI source lives in the code-app repo).
 * Outside dev mode the directory is always returned and kap-server keeps
 * failing fast when the assets are missing.
 */
export function serverWebAssetsDir(
  env: NodeJS.ProcessEnv = process.env,
  nativeWebAssetsDir: string | null = getNativeWebAssetsDir(),
  headless = false,
): string | undefined {
  if (headless) return undefined;
  const dir = resolveServerWebAssetsDir(nativeWebAssetsDir);
  if (env['KIMI_CODE_DEV_SERVER'] === '1' && !existsSync(join(dir, 'index.html'))) {
    return undefined;
  }
  return dir;
}

export function resolveServerWebAssetsDir(
  nativeWebAssetsDir: string | null = getNativeWebAssetsDir(),
): string {
  return nativeWebAssetsDir ?? join(getHostPackageRoot(), WEB_ASSETS_DIR);
}

interface FormatReadyBannerOptions {
  /** Persistent bearer token to print; omitted when unresolvable. */
  token?: string;
  /** Non-loopback interface addresses to list for a wildcard bind. */
  networkAddresses?: NetworkAddress[];
  /** When true, render a red danger notice (auth is disabled). */
  dangerousBypassAuth?: boolean;
}

export function formatReadyBanner(
  origin: string,
  host: string,
  opts: FormatReadyBannerOptions = {},
): string {
  const primary = (text: string): string => chalk.hex(darkColors.primary)(text);
  const title = (text: string): string => chalk.bold.hex(darkColors.primary)(text);
  const dim = (text: string): string => chalk.hex(darkColors.textDim)(text);
  const muted = (text: string): string => chalk.hex(darkColors.textMuted)(text);
  const label = (text: string): string => chalk.bold.hex(darkColors.textDim)(text);
  const url = (text: string): string => chalk.hex(darkColors.accent)(text);
  // Render the `#token=…` fragment in a de-emphasized gray so the host/port
  // stands out while the full URL stays selectable for copying.
  const urlWithDimToken = (href: string): string => {
    const [base, frag] = splitTokenFragment(href);
    return frag === '' ? url(base) : url(base) + dim(frag);
  };

  const port = Number(origin.slice(origin.lastIndexOf(':') + 1));
  // Borderless header: the Kimi sprite (the little mascot with eyes) sits next
  // to the title, keeping the brand without the enclosing box.
  const logo = ['▐█▛█▛█▌', '▐█████▌'] as const;
  const lines: string[] = [
    '',
    `  ${primary(logo[0])}  ${title(t('tui.statusMessages.serverReadyBanner'))}  ${dim(getVersion())}`,
    `  ${primary(logo[1])}  ${dim(t('tui.statusMessages.serverReadyLocalUi'))}`,
    '',
  ];

  if (opts.dangerousBypassAuth === true) {
    // Red, impossible-to-miss notice: the bearer-token gate is off, so anyone
    // who can reach this port gets full session / filesystem / shell access.
    lines.push(...formatDangerNoticeLines(), '');
  }

  // Access links.
  for (const { label: text, url: href } of accessUrlLines(
    host,
    port,
    opts.token,
    opts.networkAddresses,
  )) {
    lines.push(`  ${label(text)}${urlWithDimToken(href)}`);
  }
  // On a loopback bind there is no network URL; show how to enable one.
  if (isLoopbackHost(host)) {
    const network = label(t('tui.statusMessages.serverAccessNetwork'));
    const off = muted(t('tui.statusMessages.serverFeatureOff'));
    const hint = dim(t('tui.statusMessages.serverNetworkOffHint'));
    lines.push(`  ${network}${off}${hint}`);
  }
  if (opts.token !== undefined) {
    // Set the token off with surrounding whitespace rather than color, so it is
    // easy to spot without being highlighted.
    lines.push('');
    lines.push(`  ${label(t('tui.statusMessages.serverTokenLabel'))}${opts.token}`);
    lines.push('');
  }

  // Auxiliary controls last.
  const logs = label(t('tui.statusMessages.serverLogsLabel'));
  const logsOff = muted(t('tui.statusMessages.serverFeatureOff'));
  const logsHint = dim(t('tui.statusMessages.serverLogsOffHint'));
  lines.push(`  ${logs}${logsOff}${logsHint}`);
  // The server always runs in the foreground attached to this terminal.
  lines.push(`  ${label(t('tui.statusMessages.serverStopLabel'))}${muted('Ctrl+C')}`);
  lines.push('');
  return lines.join('\n');
}

const DEFAULT_WEB_COMMAND_DEPS: WebCommandDeps = {
  startServerForeground,
  openUrl: defaultOpenUrl,
  resolveToken: () => {
    // Read the persistent `<homeDir>/server.token` written on first boot
    // (M5.1). Best-effort: a missing/older server yields undefined and the
    // caller opens the plain origin.
    return tryResolveServerToken(getDataDir());
  },
  stdout: process.stdout,
  stderr: process.stderr,
};
