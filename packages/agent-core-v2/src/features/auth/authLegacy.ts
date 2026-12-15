import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

export type ManagedProviderStatus =
  | 'authenticated'
  | 'expired'
  | 'revoked'
  | 'unauthenticated';

export interface ManagedProviderSummary {
  name: string;
  status: ManagedProviderStatus;
}

export interface AuthSummary {
  models_ready: boolean;
  providers_count: number;
  managed_provider: ManagedProviderSummary | null;
}

export interface IAuthLegacyService {
  readonly _serviceBrand: undefined;

  get(): Promise<AuthSummary>;
}

export const IAuthLegacyService: ServiceIdentifier<IAuthLegacyService> =
  createDecorator<IAuthLegacyService>('authLegacyService');
