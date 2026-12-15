import { basename, join, relative } from 'pathe';

import type { KimiHostIdentity } from '@moonshot-ai/kimi-code-account';
import type { ClientKind } from '#/app/clientKind/clientKind';

import {
  IBootstrapOptions,
  IBootstrapService,
  type HostArgs,
  type PersistenceScopeName,
} from './bootstrap';

export class BootstrapService implements IBootstrapService {
  declare readonly _serviceBrand: undefined;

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
  readonly configKey: string;
  readonly clientKind: ClientKind | undefined;

  private readonly env: NodeJS.ProcessEnv;
  private readonly scopes: Readonly<Record<PersistenceScopeName, string>>;

  constructor(@IBootstrapOptions options: IBootstrapOptions) {
    this.platform = options.platform;
    this.arch = options.arch;
    this.cwd = options.cwd;
    this.osHomeDir = options.osHomeDir;
    this.env = options.env;
    this.homeDir = options.homeDir;
    this.configPath = options.configPath;
    this.clientIdentity = options.clientIdentity;
    this.args = options.args;
    this.clientKind = options.args.clientKind;
    this.sessionsDir = join(options.homeDir, 'sessions');
    this.blobsDir = join(options.homeDir, 'blobs');
    this.storeDir = join(options.homeDir, 'store');
    this.cacheDir = join(options.homeDir, 'cache');
    this.logsDir = join(options.homeDir, 'logs');
    this.configKey = basename(options.configPath);
    this.scopes = {
      config: '',
      sessions: relative(options.homeDir, join(options.homeDir, 'sessions')),
      blobs: relative(options.homeDir, this.blobsDir),
      store: relative(options.homeDir, this.storeDir),
      logs: relative(options.homeDir, this.logsDir),
      cache: relative(options.homeDir, this.cacheDir),
      credentials: 'credentials',
    };
  }

  getEnv(name: string): string | undefined {
    return this.env[name];
  }

  scope(name: PersistenceScopeName): string {
    return this.scopes[name];
  }
}
