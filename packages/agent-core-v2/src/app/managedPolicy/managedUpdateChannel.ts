import { lstatSync, readdirSync, readFileSync } from 'node:fs';

import { join, normalize } from 'pathe';
import { parse as parseToml } from 'smol-toml';

import { isPlainObject } from '#/app/config/configPure';
import { describeTomlSyntaxError } from '#/app/config/toml';

import { createPlatformTrustChecker, type ManagedPathTrustChecker } from './trustCheck';

export const MANAGED_UPDATE_CHANNELS = ['stable', 'canary', 'enterprise'] as const;

export type ManagedUpdateChannel = (typeof MANAGED_UPDATE_CHANNELS)[number];

export interface ManagedUpdateChannelResult {
  readonly channel: ManagedUpdateChannel | null;
  readonly warnings: readonly string[];
}

export interface ReadManagedUpdateChannelOptions {
  readonly platform?: NodeJS.Platform;
  readonly getEnv?: (name: string) => string | undefined;
  readonly rootDir?: string;
  readonly trust?: ManagedPathTrustChecker;
}

export function resolveManagedRoot(
  platform: NodeJS.Platform,
  getEnv: (name: string) => string | undefined,
): string {
  if (platform === 'darwin') return '/Library/Application Support/Kimi/Code';
  if (platform === 'win32') {
    return normalize(join(getEnv('ProgramData') ?? 'C:\\ProgramData', 'Kimi', 'Code'));
  }
  return '/etc/kimi/code';
}

function isManagedUpdateChannel(value: unknown): value is ManagedUpdateChannel {
  return typeof value === 'string' && (MANAGED_UPDATE_CHANNELS as readonly string[]).includes(value);
}

function describeUnknownError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function readManagedUpdateChannel(
  options: ReadManagedUpdateChannelOptions = {},
): ManagedUpdateChannelResult {
  const platform = options.platform ?? process.platform;
  const getEnv = options.getEnv ?? ((name: string) => process.env[name]);
  const rootDir = options.rootDir ?? resolveManagedRoot(platform, getEnv);
  const warnings: string[] = [];

  let rootExists = false;
  try {
    rootExists = lstatSync(rootDir, { throwIfNoEntry: false }) !== undefined;
  } catch (error) {
    return { channel: null, warnings: [`Skipping managed update channel: ${describeUnknownError(error)}`] };
  }
  if (!rootExists) return { channel: null, warnings };

  const trust = options.trust ?? createPlatformTrustChecker(platform);
  const rootReason = trust.checkPaths([rootDir]).get(rootDir);
  if (rootReason !== undefined) {
    return { channel: null, warnings: [`Skipping untrusted managed directory ${rootDir}: ${rootReason}`] };
  }

  const fragmentDir = join(rootDir, 'config.d');
  let fragmentFiles: string[] = [];
  if (lstatSync(fragmentDir, { throwIfNoEntry: false }) !== undefined) {
    const dirReason = trust.checkPaths([fragmentDir]).get(fragmentDir);
    if (dirReason !== undefined) {
      warnings.push(`Skipping untrusted managed directory ${fragmentDir}: ${dirReason}`);
    } else {
      try {
        fragmentFiles = readdirSync(fragmentDir)
          .filter((name) => name.endsWith('.toml'))
          .toSorted()
          .map((name) => join(fragmentDir, name));
      } catch (error) {
        warnings.push(`Skipping managed config fragments ${fragmentDir}: ${describeUnknownError(error)}`);
      }
    }
  }

  const mainConfig = join(rootDir, 'config.toml');
  const candidates = [mainConfig, ...fragmentFiles].filter(
    (path) => lstatSync(path, { throwIfNoEntry: false }) !== undefined,
  );
  const violations = trust.checkPaths(candidates);

  let channel: ManagedUpdateChannel | null = null;
  for (const path of candidates) {
    const reason = violations.get(path);
    if (reason !== undefined) {
      warnings.push(`Skipping untrusted managed file ${path}: ${reason}`);
      continue;
    }
    let data: unknown;
    try {
      const text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
      data = text.trim().length === 0 ? {} : parseToml(text);
      if (!isPlainObject(data)) throw new Error('expected a TOML table');
    } catch (error) {
      warnings.push(`Skipping invalid managed config ${path}: ${describeTomlSyntaxError(error)}`);
      continue;
    }
    const raw = data['update_channel'];
    if (raw === undefined) continue;
    if (!isManagedUpdateChannel(raw)) {
      warnings.push(
        `Ignoring invalid update_channel in ${path}: expected "stable", "canary" or "enterprise", got ${JSON.stringify(raw)}`,
      );
      continue;
    }
    channel = raw;
  }

  return { channel, warnings };
}
