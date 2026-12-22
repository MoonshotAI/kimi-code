import type { HostRoutingControls, KimiWebApi } from '@moonshot-ai/app-core/api';
import { resetObservationScopes } from './observationScope';

let currentApi: KimiWebApi | null = null;

export function initClientApi(api: KimiWebApi): void {
  currentApi = api;
}

export function resetClientApi(): void {
  resetObservationScopes();
  currentApi = null;
}

export function getClientApi(): KimiWebApi {
  if (currentApi === null) {
    throw new Error('[@moonshot-ai/app-client] client api not initialized — call initClientApi() at app bootstrap');
  }
  return currentApi;
}

export function getDeviceApi(hostId: string | undefined): KimiWebApi {
  const api = getClientApi() as KimiWebApi & Partial<HostRoutingControls>;
  if (api.deviceApi !== undefined) return api.deviceApi(hostId);
  if (hostId === undefined) return api;
  throw new Error(`SSH host "${hostId}" is unavailable without host routing`);
}
