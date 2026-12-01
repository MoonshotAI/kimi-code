import { homedir } from 'node:os';

import { setLog, type LogArgs, type LogImpl } from '@moonshot-ai/core/utils/log';
import type { KimiHostIdentity } from '@moonshot-ai/kimi-code-oauth';
import { join } from 'pathe';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import {
  createAppScope,
  getScopedServiceDescriptors,
  registerScopedService,
  ScopeActivation,
  type Scope,
  type ScopeSeed,
} from '#/_base/di/scope';
import { onUnexpectedError } from '#/_base/errors/unexpectedError';
import { ILogService, type ILogger } from '#/_base/log/log';
import { ILogOptions, logSeed, resolveLoggingConfig } from '#/_base/log/logConfig';
import { AppLogService } from '#/_base/log/logService';
import type { ExperimentalProfile, ExperimentalSurface } from '#/app/flag/flagRegistry';
import { LifecycleScope } from '#/app/scopes';
import { FileSkillDiscovery } from '#/features/skill/catalog/fileSkillDiscovery';
import { ISkillDiscovery } from '#/features/skill/catalog/skillDiscovery';
import { FileStorageService } from '#/persistence/backends/node-fs/fileStorageService';
import { IFileSystemStorageService } from '#/persistence/interface/storage';

import { resolveKimiHome } from './home';

export type HostUiCapability = 'update_panel';

export interface PluginNodeRunner {
  readonly command: string;
  readonly args: readonly string[];
}

export interface HostArgs {
  readonly agentFiles?: readonly string[];
  readonly skillDirs?: readonly string[];
  readonly requestHeaders: Readonly<Record<string, string>>;
  readonly displayName?: string;
  readonly replyStyleGuide?: string;
  readonly nonInteractive?: boolean;
  readonly uiCapabilities?: readonly HostUiCapability[];
  readonly pluginNodeRunner?: PluginNodeRunner;
  readonly surface?: ExperimentalSurface;
  readonly experimentalProfile?: ExperimentalProfile;
}

export interface HostArgsInput {
  readonly agentFiles?: readonly string[];
  readonly skillDirs?: readonly string[];
  readonly requestHeaders?: Readonly<Record<string, string>>;
  readonly displayName?: string;
  readonly replyStyleGuide?: string;
  readonly nonInteractive?: boolean;
  readonly uiCapabilities?: readonly HostUiCapability[];
  readonly pluginNodeRunner?: PluginNodeRunner;
  readonly surface?: ExperimentalSurface;
  readonly experimentalProfile?: ExperimentalProfile;
}

const DESKTOP_HOST_PLATFORM = 'kimi_code_desktop';
const DESKTOP_HOST_PLATFORM_PREFIX = 'desktop-';

function isDesktopHostIdentity(identity: KimiHostIdentity | undefined): boolean {
  if (identity === undefined) return false;
  return (
    identity.platform === DESKTOP_HOST_PLATFORM ||
    identity.platform.startsWith(DESKTOP_HOST_PLATFORM_PREFIX)
  );
}

export function resolveExperimentalSurface(
  identity?: KimiHostIdentity,
  explicit?: ExperimentalSurface,
): ExperimentalSurface {
  if (explicit !== undefined) return explicit;
  if (isDesktopHostIdentity(identity)) return 'desktop';
  if (identity?.userAgentSuffix === 'web') return 'web';
  return 'tui';
}

export function resolveExperimentalProfile(
  identity?: KimiHostIdentity,
  surface?: ExperimentalSurface,
  explicit?: ExperimentalProfile,
): ExperimentalProfile {
  if (explicit !== undefined) return explicit;
  if (isDesktopHostIdentity(identity) || surface === 'desktop') return 'desktop';
  return 'cli';
}

export function resolveHostArgs(
  input: HostArgsInput | undefined,
  identity?: KimiHostIdentity,
): HostArgs {
  const surface = resolveExperimentalSurface(identity, input?.surface);
  return {
    agentFiles: input?.agentFiles,
    skillDirs: input?.skillDirs,
    requestHeaders: input?.requestHeaders ?? {},
    displayName: input?.displayName,
    replyStyleGuide: input?.replyStyleGuide,
    nonInteractive: input?.nonInteractive,
    uiCapabilities: input?.uiCapabilities,
    pluginNodeRunner: input?.pluginNodeRunner,
    surface,
    experimentalProfile: resolveExperimentalProfile(
      identity,
      surface,
      input?.experimentalProfile,
    ),
  };
}

export interface IBootstrapOptions {
  readonly homeDir: string;
  readonly configPath: string;
  readonly osHomeDir: string;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly clientIdentity: KimiHostIdentity;
  readonly args: HostArgs;
}

export const IBootstrapOptions: ServiceIdentifier<IBootstrapOptions> =
  createDecorator<IBootstrapOptions>('bootstrapOptions');

export type PersistenceScopeName =
  | 'config'
  | 'sessions'
  | 'blobs'
  | 'store'
  | 'logs'
  | 'cache'
  | 'credentials';

export interface IBootstrapService {
  readonly _serviceBrand: undefined;

  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly cwd: string;
  readonly osHomeDir: string;
  readonly homeDir: string;
  readonly configPath: string;
  readonly clientIdentity: KimiHostIdentity;
  readonly args: HostArgs;
  readonly sessionsDir: string;
  readonly blobsDir: string;
  readonly storeDir: string;
  readonly cacheDir: string;
  readonly logsDir: string;
  getEnv(name: string): string | undefined;
  scope(name: PersistenceScopeName): string;
  readonly configKey: string;
}

export const IBootstrapService: ServiceIdentifier<IBootstrapService> =
  createDecorator<IBootstrapService>('bootstrapService');

export interface BootstrapInput {
  readonly homeDir?: string;
  readonly configPath?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly osHomeDir?: string;
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  readonly cwd?: string;
  readonly clientIdentity: KimiHostIdentity;
  readonly args?: HostArgsInput;
}

export function resolveBootstrapOptions(input: BootstrapInput): IBootstrapOptions {
  const env = input.env ?? process.env;
  const osHomeDir = input.osHomeDir ?? homedir();
  const homeDir = resolveKimiHome(input.homeDir, env, osHomeDir);
  const configPath = input.configPath ?? join(homeDir, 'config.toml');
  return {
    homeDir,
    configPath,
    osHomeDir,
    platform: input.platform ?? process.platform,
    arch: input.arch ?? process.arch,
    cwd: input.cwd ?? process.cwd(),
    env,
    clientIdentity: input.clientIdentity,
    args: resolveHostArgs(input.args, input.clientIdentity),
  };
}

export function bootstrapSeed(input: BootstrapInput): ScopeSeed {
  return [[IBootstrapOptions as ServiceIdentifier<unknown>, resolveBootstrapOptions(input)]];
}

export interface BootstrapResult {
  readonly app: Scope;
}

export function bootstrap(input: BootstrapInput, extraSeeds: ScopeSeed = []): BootstrapResult {
  const options = resolveBootstrapOptions(input);
  ensureAppLogServiceRegistered();
  const app = createAppScope({
    seeds: [
      ...bootstrapSeed(input),
      ...storageSeed(options),
      ...skillSeed(),
      ...defaultLogSeed(options, extraSeeds),
      ...extraSeeds,
    ],
  });
  let logger: ILogger;
  try {
    logger = app.accessor.get(ILogService);
  } catch (error) {
    app.dispose();
    throw error;
  }
  const previous = setLog(coreLogImpl(logger));
  app.ledger.register(() => {
    setLog(previous);
  }, 'core-log');
  return { app };
}

function ensureAppLogServiceRegistered(): void {
  const registered = getScopedServiceDescriptors(LifecycleScope.App).some(
    (entry) => entry.id === (ILogService as ServiceIdentifier<unknown>),
  );
  if (registered) return;
  registerScopedService(
    LifecycleScope.App,
    ILogService,
    AppLogService,
    ScopeActivation.OnScopeCreated,
    'log',
  );
}

function defaultLogSeed(options: IBootstrapOptions, extraSeeds: ScopeSeed): ScopeSeed {
  const provided = extraSeeds.some(([id]) => id === (ILogOptions as ServiceIdentifier<unknown>));
  if (provided) return [];
  return logSeed(resolveLoggingConfig({ homeDir: options.homeDir, env: options.env }));
}

function coreLogImpl(logger: ILogger): LogImpl {
  const forward = (level: 'debug' | 'info' | 'warn' | 'error', args: LogArgs): void => {
    try {
      if (args.length === 1) logger[level](args[0]);
      else logger[level](args[1], args[0]);
    } catch (error) {
      onUnexpectedError(error);
    }
  };
  return {
    debug: (...args) => {
      forward('debug', args);
    },
    info: (...args) => {
      forward('info', args);
    },
    warn: (...args) => {
      forward('warn', args);
    },
    error: (...args) => {
      forward('error', args);
    },
  };
}

function storageSeed(options: IBootstrapOptions): ScopeSeed {
  const file = (): SyncDescriptor<IFileSystemStorageService> =>
    new SyncDescriptor(FileStorageService, [options.homeDir, 0o700, 0o600]);
  return [[IFileSystemStorageService as ServiceIdentifier<unknown>, file()]];
}

function skillSeed(): ScopeSeed {
  return [
    [ISkillDiscovery as ServiceIdentifier<unknown>, new SyncDescriptor(FileSkillDiscovery, [])],
  ];
}

export { ensureKimiHome, resolveConfigPath, resolveKimiHome } from './home';
