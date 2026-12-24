import { homedir } from 'node:os';
import { join } from 'node:path';

import type { KimiAccountRequestOptions } from './account-types';
import { describeManagedOAuthFailure } from './business-membership';
import type { ManagedEndpointError } from './request';
import { KIMI_CODE_FLOW_CONFIG } from './constants';
import { assertKimiHostIdentity, createKimiDefaultHeaders, type KimiHostIdentity } from './identity';
import {
  KIMI_CODE_OAUTH_KEY,
  KIMI_CODE_PROVIDER_NAME,
  resolveKimiCodeOAuthKey,
} from './oauth-config';
import { OAuthManager, type OAuthManagerOptions } from './oauth-manager';
import { FileTokenStorage, type TokenStorage } from './storage';
import type { OAuthFlowConfig } from './types';

export interface KimiAccountOptions {
  readonly identity?: KimiHostIdentity | undefined;
  readonly homeDir?: string | undefined;
  readonly credentialsDir?: string | undefined;
  readonly storage?: TokenStorage | undefined;
  readonly flowConfig?: OAuthFlowConfig | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly now?: OAuthManagerOptions['now'];
  readonly sleep?: OAuthManagerOptions['sleep'];
  readonly deviceCodeTimeoutMs?: number | undefined;
  readonly refreshThreshold?: OAuthManagerOptions['refreshThreshold'];
  readonly onRefresh?: OAuthManagerOptions['onRefresh'];
}

export interface AccountCredential {
  readonly name: string;
  readonly manager: OAuthManager;
  readonly oauthKey: string;
  readonly oauthHost: string;
}

export class AccountCredentials {
  readonly homeDir: string;
  private readonly identity: KimiHostIdentity | undefined;
  private readonly storage: TokenStorage;
  private readonly flowConfig: OAuthFlowConfig;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly managerOptions: Pick<
    OAuthManagerOptions,
    'now' | 'sleep' | 'deviceCodeTimeoutMs' | 'refreshThreshold' | 'onRefresh'
  >;
  private readonly managers = new Map<string, OAuthManager>();
  private readonly mutationQueues = new Map<OAuthManager, Promise<unknown>>();
  private _identityHeaders: Record<string, string> | undefined;

  constructor(options: KimiAccountOptions) {
    this.identity =
      options.identity === undefined ? undefined : assertKimiHostIdentity(options.identity);
    this.homeDir = options.homeDir ?? defaultKimiHome();
    const credentialsDir = options.credentialsDir ?? join(this.homeDir, 'credentials');
    this.storage = options.storage ?? new FileTokenStorage(credentialsDir);
    this.flowConfig = options.flowConfig ?? KIMI_CODE_FLOW_CONFIG;
    this.fetchImpl = options.fetchImpl;
    this.managerOptions = {
      now: options.now,
      sleep: options.sleep,
      deviceCodeTimeoutMs: options.deviceCodeTimeoutMs,
      refreshThreshold: options.refreshThreshold,
      onRefresh: options.onRefresh,
    };
  }

  resolve(providerName?: string, options: KimiAccountRequestOptions = {}): AccountCredential {
    const name = providerName ?? KIMI_CODE_PROVIDER_NAME;
    const oauthHost = options.oauthRef?.oauthHost ?? options.oauthHost ?? this.flowConfig.oauthHost;
    const oauthKey = options.oauthRef?.key ?? resolveKimiCodeOAuthKey({ oauthHost, baseUrl: options.baseUrl });
    return { name, manager: this.managerFor(name, oauthKey, oauthHost), oauthKey, oauthHost };
  }

  mutate<T>(
    providerName: string | undefined,
    options: KimiAccountRequestOptions,
    fn: (credential: AccountCredential) => Promise<T>,
  ): Promise<T> {
    const credential = this.resolve(providerName, options);
    const { manager } = credential;
    const prior = this.mutationQueues.get(manager);
    const run = (prior === undefined ? fn(credential) : prior.catch(() => undefined).then(() => fn(credential)))
      .finally(() => {
        if (this.mutationQueues.get(manager) === run) this.mutationQueues.delete(manager);
      });
    this.mutationQueues.set(manager, run);
    return run;
  }

  async request<T>(
    providerName: string | undefined,
    options: KimiAccountRequestOptions,
    run: (accessToken: string) => Promise<T>,
  ): Promise<T | ManagedEndpointError> {
    try {
      const { manager } = this.resolve(providerName, options);
      return await run(await manager.ensureFresh());
    } catch (error) {
      return { kind: 'error', ...describeManagedOAuthFailure(error) };
    }
  }

  requestInit(language?: string): {
    readonly language?: string;
    readonly fetchImpl?: typeof fetch;
    readonly headers?: Readonly<Record<string, string>>;
  } {
    const headers = this.identityHeaders();
    return {
      ...(language !== undefined ? { language } : {}),
      ...(this.fetchImpl !== undefined ? { fetchImpl: this.fetchImpl } : {}),
      ...(headers !== undefined ? { headers } : {}),
    };
  }

  private managerFor(
    providerName: string,
    oauthKey: string,
    oauthHost: string,
  ): OAuthManager {
    const storageName = resolveKimiTokenStorageName({ providerName, oauthKey });
    const managerKey = `${storageName}\0${normalizeOAuthHost(oauthHost)}`;
    let manager = this.managers.get(managerKey);
    if (manager !== undefined) return manager;

    const identity = this.identity;
    manager = new OAuthManager({
      config: {
        ...this.flowConfig,
        oauthHost,
        name: storageName,
      },
      storage: this.storage,
      configDir: this.homeDir,
      deviceHeaders:
        identity === undefined
          ? undefined
          : () =>
              createKimiDefaultHeaders({
                homeDir: this.homeDir,
                ...identity,
              }),
      ...this.managerOptions,
    });
    this.managers.set(managerKey, manager);
    return manager;
  }

  private identityHeaders(): Record<string, string> | undefined {
    if (this.identity === undefined) return undefined;
    this._identityHeaders ??= createKimiDefaultHeaders({
      homeDir: this.homeDir,
      ...this.identity,
    });
    return this._identityHeaders;
  }
}

export function resolveKimiTokenStorageName(input: {
  readonly providerName?: string | undefined;
  readonly oauthKey?: string | undefined;
}): string {
  const key = input.oauthKey ?? KIMI_CODE_OAUTH_KEY;
  if (key === 'kimi-code' || key === KIMI_CODE_OAUTH_KEY) return 'kimi-code';

  const prefix = 'oauth/';
  if (key.startsWith(prefix) && key.slice(prefix.length).length > 0) {
    return key.slice(prefix.length);
  }

  if (!key.includes('/') && !key.startsWith('.')) return key;
  throw new Error(`Invalid Kimi OAuth token key: "${key}".`);
}

function defaultKimiHome(): string {
  const override = process.env['KIMI_CODE_HOME'];
  if (override !== undefined && override.length > 0) return override;
  return join(homedir(), '.kimi-code');
}

function normalizeOAuthHost(oauthHost: string): string {
  return oauthHost.trim().replace(/\/+$/, '');
}
