import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import {
  createServerLogger,
  KIMI_AGENT_PROTOCOL_VERSION,
  startServer,
  type IAuthTokenService,
  type ServerLogger,
} from '@moonshot-ai/kap-server';
import { shutdownTelemetry, track } from '@moonshot-ai/kimi-telemetry';
import chalk from 'chalk';
import { type Command, Option } from 'commander';

import { drainStdio } from '#/cli/headless-exit';
import { signalExitCode } from '#/cli/run-prompt';
import { CLI_CLIENT_KIND, CLI_SHUTDOWN_TIMEOUT_MS, WEB_USER_AGENT_SUFFIX } from '#/constant/app';
import { getNativeWebAssetsDir } from '#/native/web-assets';
import { darkColors } from '#/tui/theme/colors';
import { openUrl as defaultOpenUrl } from '#/utils/open-url';
import { getDataDir } from '#/utils/paths';

import { initializeServerTelemetry } from '../../telemetry';
import { createKimiCodeHostIdentity } from '../../host-identity';
import { getHostPackageRoot, getVersion } from '../../version';
import {
  accessUrlLines,
  browserOpenOrigin,
  buildOpenableUrl,
  isLoopbackHost,
  splitTokenFragment,
} from './access-urls';
import { runKimiCommand, supportsBackgroundServer, type AttachedDaemon } from './ensure-daemon';
import { type NetworkAddress } from './networks';
import {
  attachBackgroundServer,
  DEFAULT_REMOTE_CONTROL_RUN_DEPS,
  formatIgnoredServerOptions,
  formatRemoteControlUpgraded,
  relaunchKimi,
  runRemoteControl,
  takeRemoteControlUpgradedFrom,
  type RemoteControlRunDeps,
  type RemoteControlServer,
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
  background?: boolean;
}

export interface StartForegroundHooks {
  onReady?: (origin: string) => void | Promise<void>;
}

export interface WebCommandDeps {
  startServerForeground?: (
    options: ParsedServerOptions,
    hooks?: StartForegroundHooks,
  ) => Promise<never>;
  attachDaemon?: () => Promise<AttachedDaemon>;
  startRemoteControlServer?: (options: ParsedServerOptions) => Promise<RemoteControlServer>;
  platform?: NodeJS.Platform;
  startRemoteControl?: RemoteControlRunDeps['startRemoteControl'];
  onTerminate?: RemoteControlRunDeps['onTerminate'];
  wait?: RemoteControlRunDeps['wait'];
  relaunch?: RemoteControlRunDeps['relaunch'];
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
    .option('--port <port>', `Bind port (default ${DEFAULT_SERVER_PORT})`)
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
      '--debug-endpoints',
      'Mount /api/v1/debug/* routes for test introspection. OFF by default; production callers leave this unset.',
      false,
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
  withServerOptions.option(
    '--background',
    'Run Remote Control on the background Kimi server, so Ctrl+C only turns remote access off and sessions keep running (macOS and Linux).',
    false,
  );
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
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
        process.exit(1);
      }
      process.exit(0);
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
    throw new Error('--json cannot be combined with --remote-control.');
  }
  if (jsonMode && parsed.dangerousBypassAuth) {
    throw new Error('--json cannot be combined with --dangerous-bypass-auth.');
  }
  if (jsonMode && parsed.socketPath !== undefined) {
    throw new Error('--json cannot be combined with --socket.');
  }
  if (jsonMode && parsed.debugEndpoints) {
    throw new Error('--json cannot be combined with --debug-endpoints.');
  }
  if (jsonMode && parsed.allowRemoteShutdown) {
    throw new Error('--json cannot be combined with --allow-remote-shutdown.');
  }
  if (opts.background === true && opts.remoteControl !== true) {
    throw new Error('--background requires --remote-control.');
  }
  if (opts.remoteControl === true) {
    if (parsed.dangerousBypassAuth) {
      throw new Error('--remote-control cannot be combined with --dangerous-bypass-auth.');
    }
    if (parsed.socketPath !== undefined) {
      throw new Error('--remote-control cannot be combined with --socket.');
    }
    const upgradedFrom = takeRemoteControlUpgradedFrom();
    if (upgradedFrom === getVersion()) {
      throw new Error(
        `Remote Control restarted after an upgrade but still runs Kimi Code ${upgradedFrom}; start it again with the upgraded kimi.`,
      );
    }
    const background = opts.background === true;
    if (background && !supportsBackgroundServer(deps.platform)) {
      throw new Error('--background is only available on macOS and Linux.');
    }
    if (!background && !isLoopbackHost(parsed.host)) {
      throw new Error('--remote-control requires a loopback host.');
    }
    const ignored = background ? foregroundOnlyOptions(opts) : [];
    if (ignored.length > 0) deps.stdout.write(formatIgnoredServerOptions(ignored));
    if (upgradedFrom !== undefined) deps.stdout.write(formatRemoteControlUpgraded(upgradedFrom));
    await runRemoteControl(
      { open: opts.open === true && upgradedFrom === undefined },
      {
        attachServer: () => attachRemoteControlServer(parsed, { ...deps, background }),
        startRemoteControl:
          deps.startRemoteControl ?? DEFAULT_REMOTE_CONTROL_RUN_DEPS.startRemoteControl,
        onTerminate: deps.onTerminate ?? DEFAULT_REMOTE_CONTROL_RUN_DEPS.onTerminate,
        wait: deps.wait ?? DEFAULT_REMOTE_CONTROL_RUN_DEPS.wait,
        relaunch: deps.relaunch ?? (() => relaunchKimi(process.argv.slice(2))),
        openUrl: (url) => deps.openUrl(url),
        stdout: deps.stdout,
        stderr: deps.stderr,
      },
    );
    return;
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
  await run(runOptions, {
    onReady: (origin) => {
      if (parsed.socketPath !== undefined) return;
      if (jsonMode) {
        deps.stdout.write(formatJsonBootLine(origin, ephemeralToken!));
        return;
      }
      const token = parsed.dangerousBypassAuth ? undefined : deps.resolveToken?.();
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
  });
}

function foregroundOnlyOptions(opts: WebCliOptions): string[] {
  const passed: [flag: string, set: boolean][] = [
    ['--port', opts.port !== undefined],
    ['--host', opts.host !== undefined],
    ['--allowed-host', opts.allowedHost !== undefined],
    ['--log-level', opts.logLevel !== undefined],
    ['--web-title', opts.webTitle !== undefined],
    ['--debug-endpoints', opts.debugEndpoints === true],
    ['--allow-remote-shutdown', opts.allowRemoteShutdown === true],
  ];
  return passed.filter(([, set]) => set).map(([flag]) => flag);
}

function formatReadyLine(
  origin: string,
  token: string | undefined,
  dangerousBypassAuth = false,
): string {
  const notice = dangerousBypassAuth
    ? `${formatDangerNoticeLines().join('\n')}\n`
    : '';
  return `${notice}Kimi server: ${buildOpenableUrl(origin, token)}\n`;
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
  return runServerInProcess(options, hooks);
}

async function runServerInProcess(
  options: ParsedServerOptions,
  hooks: StartForegroundHooks,
): Promise<never> {
  let running: RoutedServer | undefined;
  let stopping = false;

  async function shutdown(reason: string): Promise<void> {
    if (stopping) return;
    stopping = true;
    running?.logger.info({ reason }, 'server shutting down');
    let failure: string | undefined;
    try {
      await running?.close();
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      running?.logger.error({ err }, 'server shutdown error');
      failure = `Kimi web: server shutdown failed: ${err.message}\n`;
    }
    await shutdownTelemetry({ timeoutMs: CLI_SHUTDOWN_TIMEOUT_MS });
    if (failure !== undefined) {
      process.stderr.write(failure);
      await drainStdio([process.stderr]);
    }
    process.exit(failure === undefined ? 0 : 1);
  }

  running = await startServerInProcess(options);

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
    await hooks.onReady?.(running.address);
  } catch (error) {
    await running.close();
    await shutdownTelemetry({ timeoutMs: CLI_SHUTDOWN_TIMEOUT_MS }).catch(() => {});
    throw error;
  }

  return new Promise<never>(() => {});
}

async function startServerInProcess(options: ParsedServerOptions): Promise<RoutedServer> {
  const version = getVersion();
  initializeServerTelemetry({ version });
  const logger = createServerLogger({
    level: options.logLevel,
    stream: options.logToStderr === true ? process.stderr : undefined,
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
    runHostCommand: runKimiCommand,
    telemetry: true,
    webAssetsDir,
  });
  logger.info('serving the REST/WS API and the bundled web UI');
  track('server_started', { daemon: false });
  return {
    address:
      options.socketPath === undefined ? `http://${v2.host}:${v2.port}` : `unix:${options.socketPath}`,
    logger,
    close: () => v2.close(),
  };
}

export function attachRemoteControlServer(
  options: ParsedServerOptions,
  deps: Pick<WebCommandDeps, 'attachDaemon' | 'startRemoteControlServer'> & { readonly background?: boolean } = {},
): Promise<RemoteControlServer> {
  return deps.background === true
    ? attachBackgroundServer(deps.attachDaemon)
    : (deps.startRemoteControlServer ?? startRemoteControlServerInProcess)(options);
}

async function startRemoteControlServerInProcess(
  options: ParsedServerOptions,
): Promise<RemoteControlServer> {
  const running = await startServerInProcess(options);
  return {
    localOrigin: running.address,
    localServerToken: () => tryResolveServerToken(getDataDir()) ?? '',
    localUrl: buildOpenableUrl(running.address, tryResolveServerToken(getDataDir())),
    background: false,
    closed: new Promise<never>(() => {}),
    close: async () => {
      await running.close();
      await shutdownTelemetry({ timeoutMs: CLI_SHUTDOWN_TIMEOUT_MS }).catch(() => {});
    },
  };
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
