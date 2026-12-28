import type { ClientConfigRequestResult } from '@moonshot-ai/kimi-code-account';
import type { z } from 'zod';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { IDisposable } from '#/_base/di/lifecycle';

export interface KimiCodeClientConfigOptions<T> {
  readonly name: string;
  /** Parses the `config` field of the `client_configs` response. */
  readonly schema: z.ZodType<T>;
  /** Checked after config is ready; when it returns false nothing is fetched or served. */
  readonly enabled?: () => boolean;
  /** When `'business'`, fetches only while the active Kimi Code workspace is a business workspace. */
  readonly workspace?: 'business';
}

export interface KimiCodeClientConfig<T> extends IDisposable {
  /**
   * Waits for the startup fetch, then returns the value held for the current Kimi Code identity
   * and refreshes it in the background.
   */
  get(): Promise<T | undefined>;
}

export interface IKimiCodeClientConfigService {
  readonly _serviceBrand: undefined;

  /** Fetches once without caching. A missing OAuth token permits an anonymous request. */
  fetch(names: readonly string[]): Promise<ClientConfigRequestResult>;

  /**
   * Starts keeping one `client_configs` entry fetched with the signed-in Kimi Code OAuth identity,
   * on the CLI and Desktop hosts. A Kimi Code login or logout, or a change of the configured
   * identity, drops the held value. Dispose the returned handle to stop.
   */
  track<T>(options: KimiCodeClientConfigOptions<T>): KimiCodeClientConfig<T>;
}

export const IKimiCodeClientConfigService: ServiceIdentifier<IKimiCodeClientConfigService> =
  createDecorator<IKimiCodeClientConfigService>('kimiCodeClientConfigService');
