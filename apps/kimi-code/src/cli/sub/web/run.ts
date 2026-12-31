import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, type WriteStream } from 'node:fs';
import { join } from 'node:path';

import type { IAuthTokenService, ServerLogger } from '@moonshot-ai/kap-server';
import { KIMI_AGENT_PROTOCOL_VERSION } from '@moonshot-ai/kap-server/protocol-version';
import { shutdownTelemetry, track } from '@moonshot-ai/kimi-telemetry';
import chalk from 'chalk';
import { type Command, Option } from 'commander';

import { drainStdio } from '#/cli/headless-exit';
import { signalExitCode } from '#/cli/run-prompt';
import { CLI_CLIENT_KIND, CLI_MSH_PLATFORM, CLI_SHUTDOWN_TIMEOUT_MS, CLI_USER_AGENT_PRODUCT, WEB_USER_AGENT_SUFFIX } from '#/constant/app';
import { getNativeWebAssetsDir } from '#/native/web-assets';
import { darkColors } from '#/tui/theme/colors';
import { openUrl as defaultOpenUrl } from '#/utils/open-url';
import { getDataDir } from '#/utils/paths';
import { persistedKimiOAuthRef } from '#/utils/region';
import { generateRemoteControlQr } from '#/utils/remote-control-qr';

import { initializeServerTelemetry } from '../../telemetry';
import { createKimiCodeHostIdentity } from '../../host-identity';
import { getHostPackageRoot, getVersion } from '../../version';
import {
  accessUrlLines,
  allowedHostUrls,
  browserOpenOrigin,
  buildOpenableUrl,
  isLoopbackHost,
  splitTokenFragment,
  withDebugModeLock,
} from './access-urls';
import { type NetworkAddress } from './networks';
import { closeDaemonLog, loadWindowsIpcKey, logWindowsDaemonError, openWindowsDaemonLog } from './windows-daemon';
import {
  formatRemoteControlOutput,
  formatRemoteControlStatus,
  startRemoteControl,
  type RemoteControlHandle,
  type RemoteControlOptions,
  type RemoteControlStatus,
} from './remote-control';
import {
  DEFAULT_FOREGROUND_LOG_LEVEL,
  DEFAULT_LAN_HOST,
  DEFAULT_SERVER_HOST,
  DEFAULT_SERVER_PORT,
  parseServerOptions,
  tryResolveServerToken,
  VALID_LOG_LEVELS,
  type ParsedServerOptions,
  type ServerCliOptions,
} from './shared';

const WEB_ASSETS_DIR = 'web-dist';

interface RoutedServer {
  readonly address: string;
  readonly logger: ServerLogger;
  close(): Promise<void>;
}

export interface WebCliOptions extends ServerCliOptions {
  open?: boolean;
  json?: boolean;
  remoteControl?: boolean;
}

export interface ForegroundControls {
  requestShutdown(reason: string): void;
}

export interface StartForegroundHooks {
  onReady?: (origin: string, controls?: ForegroundControls) => void | Promise<void>;
  onShutdown?: (reason: string) => void | Promise<void>;
}

export interface WebCommandDeps {
  startServerForeground?: (
    options: ParsedServerOptions,
    hooks?: StartForegroundHooks,
  ) => Promise<never>;
  startRemoteControl?: (options: RemoteControlOptions) => Promise<RemoteControlHandle>;
  openUrl(url: string): void;
  resolveToken?: () => string | undefined;
  networkAddresses?: NetworkAddress[];
  stdout: Pick<NodeJS.WriteStream, 'write'>;
  stderr: Pick<NodeJS.WriteStream, 'write'>;
}

export function buildWebUrl(origin: string, token: string): string {
  return buildOpenableUrl(origin, token);
}

export function buildWebCommand(
  cmd: Command,
  opts: { forceRemoteControl?: boolean; defaultOpen?: boolean } = {},
): Command {
  const forceRemoteControl = opts.forceRemoteControl === true;
  const defaultOpen = opts.defaultOpen ?? true;
  const withServerOptions = cmd
    .option(
      '--port <port>',
      `Bind port (default ${DEFAULT_SERVER_PORT})`,
      String(DEFAULT_SERVER_PORT),
    )
    .option(
      '--host [host]',
      `Bind host. Omit to bind ${DEFAULT_SERVER_HOST} (this machine only); pass --host to bind ${DEFAULT_LAN_HOST} (all interfaces), or --host <host> for a specific host. The bearer token is printed at startup.`,
    )
    .option(
      '--allowed-host <host...>',
      'Extra Host header value to allow through the DNS-rebinding check. Repeat or comma-separate; a leading dot matches a domain suffix (e.g. .example.com).',
    )
    .option(
      '--insecure-no-tls',
      'Allow a non-loopback bind without a TLS-terminating reverse proxy. Defaults to true; only relevant for non-loopback binds.',
      true,
    )
    .option(
      '--allow-remote-shutdown',
      'On a non-loopback bind, keep POST /api/v1/shutdown enabled (default: route is disabled → 404).',
      false,
    )
    .option(
      '--dangerous-bypass-auth',
      'Disable bearer-token auth on every REST and WebSocket route, and advertise it via /api/v1/meta so the web UI connects without a token. Only use on a trusted network or behind your own authenticating proxy.',
      false,
    )
    .option(
      '--log-level <level>',
      `Server log level: ${VALID_LOG_LEVELS.join('|')}. Omit to keep logs off.`,
    )
    .option(
      '--web-title <title>',
      'Set a custom browser tab title for this web UI instance (default: "<workspace dir> | Kimi Code").',
    );
  withServerOptions.addOption(new Option('--socket <path>').hideHelp());
  withServerOptions.addOption(new Option('--managed-by <owner>').hideHelp());
  if (!forceRemoteControl) {
    withServerOptions.addOption(
      new Option(
        '--rc, --remote-control',
        'Expose the web UI through Kimi Remote Control.',
      ).default(false),
    );
  }
  if (defaultOpen) {
    withServerOptions.option('--no-open', 'Do not open the web UI in the default browser.', true);
  } else {
    withServerOptions.option('--open', 'Open the web UI in the default browser.', false);
    withServerOptions.addOption(new Option('--no-open').hideHelp());
  }
  if (!forceRemoteControl) {
    withServerOptions.option(
      '--json',
      'Start with an in-memory ephemeral bearer token (implies --no-open) and emit a single ready JSON line on stdout.',
      false,
    );
  }
  return withServerOptions.action(async (opts: WebCliOptions) => {
      try {
        await handleWebCommand(
          forceRemoteControl ? { ...opts, remoteControl: true } : opts,
        );
      } catch (error) {
        const line = `${error instanceof Error ? error.message : String(error)}\n`;
        if (process.platform === 'win32' && opts.managedBy === 'ensure-daemon') logWindowsDaemonError(getDataDir(), line);
        process.stderr.write(line);
        process.exit(1);
      }
    });
}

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

interface JsonBootOptions {
  host?: string;
  allowedHosts?: readonly string[];
}

export function formatJsonBootLine(
  origin: string,
  token: string,
  opts: JsonBootOptions = {},
): string {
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
  const port = portSuffix === '' ? (url.protocol === 'https:' ? 443 : 80) : Number(portSuffix.slice(1));
  const allowedUrls = allowedHostUrls(opts.host ?? rawHost, port, opts.allowedHosts, [], token);
  return `${JSON.stringify({
    origin: normalizedOrigin,
    ws_url: wsUrl,
    token,
    kimi_agent_protocol_version: KIMI_AGENT_PROTOCOL_VERSION,
    ...(allowedUrls.length > 0 ? { allowed_urls: allowedUrls } : {}),
  })}\n`;
}

export async function handleWebCommand(
  opts: WebCliOptions,
  deps: WebCommandDeps = DEFAULT_WEB_COMMAND_DEPS,
): Promise<void> {
  const parsed = parseServerOptions(opts);
  const jsonMode = opts.json === true;
  if (jsonMode && opts.remoteControl === true) {
    throw new Error('--json cannot be combined with --remote-control.');
  }
  if (jsonMode && parsed.dangerousBypassAuth) {
    throw new Error('--json cannot be combined with --dangerous-bypass-auth.');
  }
  if (jsonMode && parsed.socketPath !== undefined) {
    throw new Error('--json cannot be combined with --socket.');
  }
  if (jsonMode && parsed.allowRemoteShutdown) {
    throw new Error('--json cannot be combined with --allow-remote-shutdown.');
  }
  if (opts.remoteControl === true && parsed.dangerousBypassAuth) {
    throw new Error('--remote-control cannot be combined with --dangerous-bypass-auth.');
  }
  if (opts.remoteControl === true && !isLoopbackHost(parsed.host)) {
    throw new Error('--remote-control requires a loopback host.');
  }
  const ephemeralToken = jsonMode ? randomBytes(32).toString('base64url') : undefined;
  const runOptions: ParsedServerOptions = jsonMode
    ? {
        ...parsed,
        authTokenService: createEphemeralAuthTokenService(ephemeralToken!),
        skipInstanceRegistry: true,
        logToStderr: true,
      }
    : parsed;
  const run = deps.startServerForeground ?? startServerForeground;
  let remoteControl: RemoteControlHandle | undefined;
  await run(runOptions, {
    onReady: async (origin, controls) => {
      if (parsed.socketPath !== undefined) return;
      if (jsonMode) {
        deps.stdout.write(
          formatJsonBootLine(origin, ephemeralToken!, {
            host: parsed.host,
            allowedHosts: parsed.allowedHosts,
          }),
        );
        return;
      }
      const token = parsed.dangerousBypassAuth ? undefined : deps.resolveToken?.();
      if (opts.remoteControl === true) {
        if (token === undefined) throw new Error('Unable to read the local server token.');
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
              `Remote Control lock release failed: ${error instanceof Error ? error.message : String(error)}\n`,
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
            allowedUrls: allowedHostUrls(
              parsed.host,
              Number(origin.slice(origin.lastIndexOf(':') + 1)),
              parsed.allowedHosts,
              [],
              token,
            ),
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
              allowedHosts: parsed.allowedHosts,
            })
          : formatReadyLine(
              origin,
              token,
              parsed.dangerousBypassAuth,
              allowedHostUrls(
                parsed.host,
                Number(origin.slice(origin.lastIndexOf(':') + 1)),
                parsed.allowedHosts,
                [],
                token,
              ),
            ),
      );
      if (opts.open === true) {
        const openOrigin = browserOpenOrigin(origin);
        const url = token !== undefined ? buildWebUrl(openOrigin, token) : openOrigin;
        deps.openUrl(process.env['KIMI_CODE_DEBUG'] === '1' ? withDebugModeLock(url) : url);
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
  allowedUrls: readonly string[] = [],
): string {
  const notice = dangerousBypassAuth
    ? `${formatDangerNoticeLines().join('\n')}\n`
    : '';
  const allowedLines = allowedUrls.map((url) => `Allowed:     ${url}\n`).join('');
  return `${notice}Kimi server: ${buildOpenableUrl(origin, token)}\n${allowedLines}`;
}

function formatDangerNoticeLines(): string[] {
  const danger = (text: string): string => chalk.hex(darkColors.error)(text);
  const dangerBold = (text: string): string => chalk.bold.hex(darkColors.error)(text);
  return [
    `  ${dangerBold('⚠ DANGER: authentication is DISABLED (--dangerous-bypass-auth).')}`,
    `  ${danger('Anyone who can reach this port gets full access. Only continue if you understand the risk.')}`,
    `  ${danger('If you are unsure, stop this process now with ')}${dangerBold('Ctrl+C')}${danger('.')}`,
  ];
}

export async function startServerForeground(
  options: ParsedServerOptions,
  hooks: StartForegroundHooks = {},
): Promise<never> {
  if (process.platform !== 'win32' || options.managedBy !== 'ensure-daemon' || options.logToStderr) {
    return runServerInProcess(options, hooks);
  }
  const log = openWindowsDaemonLog(getDataDir());
  try {
    return await runServerInProcess(options, hooks, log);
  } finally {
    await closeDaemonLog(log);
  }
}

async function runServerInProcess(
  options: ParsedServerOptions,
  hooks: StartForegroundHooks,
  daemonLog?: WriteStream,
): Promise<never> {
  const version = getVersion();
  initializeServerTelemetry({ version });

  let running: RoutedServer | undefined;
  let stopping = false;

  async function shutdown(reason: string): Promise<void> {
    if (stopping) return;
    stopping = true;
    running?.logger.info({ reason }, 'server shutting down');
    const failures: string[] = [];
    const cleanupSteps = [
      ['foreground shutdown hook', () => hooks.onShutdown?.(reason)],
      ['server shutdown', () => running?.close()],
    ] as const;
    for (const [stage, cleanup] of cleanupSteps) {
      try {
        await cleanup();
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        running?.logger.error({ err }, `${stage} error`);
        failures.push(`Kimi web: ${stage} failed: ${err.message}\n`);
      }
    }
    await shutdownTelemetry({ timeoutMs: CLI_SHUTDOWN_TIMEOUT_MS });
    if (daemonLog) await closeDaemonLog(daemonLog);
    if (failures.length > 0) {
      process.stderr.write(failures.join(''));
      await drainStdio([process.stderr]);
    }
    process.exit(failures.length === 0 ? 0 : 1);
  }

  const { createServerLogger, startServer } = await import('@moonshot-ai/kap-server');
  const logger = createServerLogger({
    level: options.logLevel,
    stream: options.logToStderr === true ? process.stderr : daemonLog,
  });
  const webAssetsDir = serverWebAssetsDir();
  if (webAssetsDir === undefined) {
    logger.info(
      'dev mode: web assets not built; starting the API server without the web UI',
    );
  }
  const v2 = await startServer({
    host: options.host,
    port: options.port,
    serverVersion: version,
    clientKind: CLI_CLIENT_KIND,
    hostIdentity: {
      ...createKimiCodeHostIdentity(version),
      userAgentSuffix: WEB_USER_AGENT_SUFFIX,
    },
    logLevel: options.logLevel,
    logger,
    insecureNoTls: options.insecureNoTls,
    allowRemoteShutdown: options.allowRemoteShutdown,
    allowedHosts: options.allowedHosts,
    authTokenService: options.authTokenService,
    skipInstanceRegistry: options.skipInstanceRegistry,
    disableAuth: options.dangerousBypassAuth,
    webTitle: options.webTitle,
    socketPath: options.socketPath,
    ipcPsk: options.socketPath !== undefined && process.platform === 'win32' ? await loadWindowsIpcKey(getDataDir()) : undefined,
    managedBy: options.managedBy,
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

  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => {
      if (stopping) {
        process.exit(signalExitCode(signal));
      }
      void shutdown(signal);
    });
  }

  running.logger.info({ address: running.address }, 'server ready');

  try {
    await hooks.onReady?.(running.address, {
      requestShutdown: (reason) => void shutdown(reason),
    });
  } catch (error) {
    try {
      await hooks.onShutdown?.('startup_failed');
    } finally {
      await running.close();
      await shutdownTelemetry({ timeoutMs: CLI_SHUTDOWN_TIMEOUT_MS }).catch(() => {});
    }
    throw error;
  }

  return new Promise<never>(() => {});
}

export function serverWebAssetsDir(
  env: NodeJS.ProcessEnv = process.env,
  nativeWebAssetsDir: string | null = getNativeWebAssetsDir(),
): string | undefined {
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
  token?: string;
  networkAddresses?: NetworkAddress[];
  dangerousBypassAuth?: boolean;
  allowedHosts?: readonly string[];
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
  const urlWithDimToken = (href: string): string => {
    const [base, frag] = splitTokenFragment(href);
    return frag === '' ? url(base) : url(base) + dim(frag);
  };

  const port = Number(origin.slice(origin.lastIndexOf(':') + 1));
  const logo = ['▐█▛█▛█▌', '▐█████▌'] as const;
  const lines: string[] = [
    '',
    `  ${primary(logo[0])}  ${title('Kimi server ready')}  ${dim(getVersion())}`,
    `  ${primary(logo[1])}  ${dim('Local web UI is available from this machine.')}`,
    '',
  ];

  if (opts.dangerousBypassAuth === true) {
    lines.push(...formatDangerNoticeLines(), '');
  }

  for (const { label: text, url: href } of accessUrlLines(
    host,
    port,
    opts.token,
    opts.networkAddresses,
    opts.allowedHosts,
  )) {
    lines.push(`  ${label(text)}${urlWithDimToken(href)}`);
  }
  if (isLoopbackHost(host)) {
    lines.push(`  ${label('Network:  ')}${muted('off')}${dim('  use --host to enable')}`);
  }
  if (opts.token !== undefined) {
    lines.push('');
    lines.push(`  ${label('Token:    ')}${opts.token}`);
    lines.push('');
  }

  lines.push(`  ${label('Logs:     ')}${muted('off')}${dim('  use --log-level info to enable')}`);
  lines.push(`  ${label('Stop:     ')}${muted('Ctrl+C')}`);
  lines.push('');
  return lines.join('\n');
}

const DEFAULT_WEB_COMMAND_DEPS: WebCommandDeps = {
  startServerForeground,
  openUrl: defaultOpenUrl,
  resolveToken: () => {
    return tryResolveServerToken(getDataDir());
  },
  stdout: process.stdout,
  stderr: process.stderr,
};
