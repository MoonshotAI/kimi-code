import { lt, valid } from 'semver';
import { z } from 'zod';

export const CLIENT_UPGRADE_POLICY_CONFIG_NAME = 'client_upgrade_policy';

export interface ClientUpgradeChannelPolicy {
  readonly cliMinVersion: string | null;
  readonly desktopMinVersion: string | null;
}

export interface ClientUpgradePolicy extends ClientUpgradeChannelPolicy {
  readonly channels: Readonly<Record<string, ClientUpgradeChannelPolicy>>;
}

function minimumVersion(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  return valid(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseChannelPolicy(raw: unknown): ClientUpgradeChannelPolicy {
  const record = isRecord(raw) ? raw : {};
  return {
    cliMinVersion: minimumVersion(record['cli_min_version'] ?? record['cliMinVersion']),
    desktopMinVersion: minimumVersion(record['desktop_min_version'] ?? record['desktopMinVersion']),
  };
}

export function parseClientUpgradePolicy(raw: unknown): ClientUpgradePolicy {
  const record = isRecord(raw) ? raw : {};
  const rawChannels = isRecord(record['channels']) ? record['channels'] : {};
  const channels: Record<string, ClientUpgradeChannelPolicy> = {};
  for (const [channel, value] of Object.entries(rawChannels)) {
    if (!isRecord(value)) continue;
    channels[channel] = parseChannelPolicy(value);
  }
  return {
    ...parseChannelPolicy(record),
    channels,
  };
}

export const clientUpgradePolicySchema = z
  .unknown()
  .transform((raw): ClientUpgradePolicy => parseClientUpgradePolicy(raw));

export function resolveUpgradeMinimumVersion(
  policy: ClientUpgradePolicy,
  client: 'cli' | 'desktop',
  channel: string,
): string | null {
  const key = client === 'cli' ? 'cliMinVersion' : 'desktopMinVersion';
  if (channel === 'latest' || channel === 'canary') {
    return policy[key];
  }
  return policy.channels[channel]?.[key] ?? null;
}

export function isUpgradeRequired(
  currentVersion: string,
  minimumVersion: string | null | undefined,
): boolean {
  if (minimumVersion === null || minimumVersion === undefined) return false;
  const current = valid(currentVersion);
  const minimum = valid(minimumVersion);
  return current !== null && minimum !== null && lt(current, minimum);
}
