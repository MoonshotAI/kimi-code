import type { DeviceRoutingControls, KimiWebApi } from '@moonshot-ai/app-core/api';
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

export function getDeviceApi(deviceId: string | undefined): KimiWebApi {
  const api = getClientApi() as KimiWebApi & Partial<DeviceRoutingControls>;
  if (api.deviceApi !== undefined) return api.deviceApi(deviceId);
  if (deviceId === undefined) return api;
  throw new Error(`Device "${deviceId}" is unavailable without device routing`);
}
