import { net } from 'electron';

import { serverRequestTarget } from '../server/region';

export type ConfiguredUpdateChannel = 'stable' | 'canary' | 'enterprise';

const CONFIG_FETCH_TIMEOUT_MS = 3_000;

export function parseConfiguredUpdateChannel(body: unknown): ConfiguredUpdateChannel | null {
  if (typeof body !== 'object' || body === null) return null;
  const data = (body as { data?: unknown }).data;
  if (typeof data !== 'object' || data === null) return null;
  const value = (data as { update_channel?: unknown }).update_channel;
  return value === 'stable' || value === 'canary' || value === 'enterprise' ? value : null;
}

export async function fetchConfiguredUpdateChannel(
  timeoutMs = CONFIG_FETCH_TIMEOUT_MS,
): Promise<ConfiguredUpdateChannel | null> {
  const target = serverRequestTarget();
  if (target === null) throw new Error('KAP server is unavailable');
  const headers: Record<string, string> = {};
  if (target.authorization !== undefined) {
    headers['Authorization'] = target.authorization;
  }
  const response = await net.fetch(`${target.baseUrl}/api/v1/config`, {
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`config request returned HTTP ${response.status}`);
  return parseConfiguredUpdateChannel(await response.json());
}
