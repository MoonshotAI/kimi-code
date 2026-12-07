import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

import { app } from 'electron';
import { writeAtomicJsonSync } from './atomic-json';
import { releaseChannelName } from '../release/release-channel';
import {
  isRuntimeEnvironmentKey,
  normalizePortableHomeSyntax,
  RUNTIME_ENVIRONMENT_KEYS,
  type RuntimeEnvironmentKey,
  type RuntimeEnvironmentOverrides,
  type RuntimeEnvironmentState,
  type RuntimeEnvironmentValidationCode,
} from '../../shared/runtime-environment';

const ORIGINAL_ENV_KEY = 'KIMI_DESKTOP_ORIGINAL_ENV';

type OriginalEnvSnapshot = Record<RuntimeEnvironmentKey, string | null>;

export interface PersistedRuntimeEnvironment {
  enabled: boolean;
  overrides: RuntimeEnvironmentOverrides;
}

export class RuntimeEnvironmentValidationError extends Error {
  readonly code: RuntimeEnvironmentValidationCode;
  readonly field?: string;

  constructor(options: {
    code: RuntimeEnvironmentValidationCode;
    message: string;
    field?: string;
  }) {
    super(options.message);
    this.name = 'RuntimeEnvironmentValidationError';
    this.code = options.code;
    if (options.field !== undefined) this.field = options.field;
  }
}

export function runtimeEnvironmentCustomizationEnabled(version: string, isPackaged: boolean): boolean {
  return releaseChannelName(version, isPackaged) !== 'stable';
}

export function savedRuntimeEnvironmentFilePath(userDataDir: string = app.getPath('userData')): string {
  return join(userDataDir, 'runtime-environment-saved.json');
}

export function legacyRuntimeEnvironmentFilePath(userDataDir: string = app.getPath('userData')): string {
  return join(userDataDir, 'runtime-environment.json');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeEndpoint(value: string, field: RuntimeEnvironmentKey): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new RuntimeEnvironmentValidationError({
      code: 'invalid-url',
      message: `Invalid URL for ${field}`,
      field,
    });
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username !== '' || parsed.password !== '') {
    throw new RuntimeEnvironmentValidationError({
      code: 'invalid-url',
      message: `Invalid URL for ${field}`,
      field,
    });
  }
  return value;
}

function normalizePortableHome(value: string): string {
  if (value.includes('\0')) {
    throw new RuntimeEnvironmentValidationError({
      code: 'invalid-home',
      message: 'Invalid path for KIMI_CODE_HOME',
      field: 'KIMI_CODE_HOME',
    });
  }
  const portable = normalizePortableHomeSyntax(value);
  if (portable !== null) {
    return portable;
  }
  if (!isAbsolute(value)) {
    throw new RuntimeEnvironmentValidationError({
      code: 'invalid-home',
      message: 'Invalid path for KIMI_CODE_HOME',
      field: 'KIMI_CODE_HOME',
    });
  }
  return value;
}

export function expandRuntimeHome(stored: string, homeDir: string = homedir()): string {
  if (stored === '~') return resolve(homeDir);
  if (stored.startsWith('~/') || stored.startsWith('~\\')) {
    return resolve(homeDir, stored.slice(2));
  }
  return resolve(stored);
}

export function resolveRuntimeEnvironmentOverrides(
  overrides: RuntimeEnvironmentOverrides,
  homeDir: string = homedir(),
): RuntimeEnvironmentOverrides {
  const resolved: RuntimeEnvironmentOverrides = {};
  for (const key of RUNTIME_ENVIRONMENT_KEYS) {
    const value = overrides[key];
    if (value === undefined) continue;
    resolved[key] = key === 'KIMI_CODE_HOME' ? expandRuntimeHome(value, homeDir) : value;
  }
  return resolved;
}

export function normalizeOverridesObject(
  value: unknown,
  requireNonEmpty: boolean,
): RuntimeEnvironmentOverrides {
  if (!isPlainObject(value)) {
    throw new RuntimeEnvironmentValidationError({
      code: 'invalid-shape',
      message: 'Runtime environment configuration must be a JSON object',
    });
  }
  const overrides: RuntimeEnvironmentOverrides = {};
  for (const [key, rawItem] of Object.entries(value)) {
    if (!isRuntimeEnvironmentKey(key)) {
      throw new RuntimeEnvironmentValidationError({
        code: 'unknown-key',
        message: `Unknown key "${key}"`,
        field: key,
      });
    }
    if (rawItem === undefined || rawItem === null) continue;
    if (typeof rawItem !== 'string') {
      throw new RuntimeEnvironmentValidationError({
        code: key === 'KIMI_CODE_HOME' ? 'invalid-home' : 'invalid-url',
        message: `Expected string value for ${key}`,
        field: key,
      });
    }
    const trimmed = rawItem.trim();
    if (trimmed === '') continue;
    overrides[key] =
      key === 'KIMI_CODE_HOME' ? normalizePortableHome(trimmed) : normalizeEndpoint(trimmed, key);
  }
  if (requireNonEmpty && Object.keys(overrides).length === 0) {
    throw new RuntimeEnvironmentValidationError({
      code: 'empty-overrides',
      message: 'Configure at least one environment variable',
    });
  }
  return overrides;
}

export function parsePersistedRuntimeEnvironment(value: unknown): PersistedRuntimeEnvironment {
  if (!isPlainObject(value)) {
    throw new RuntimeEnvironmentValidationError({
      code: 'invalid-shape',
      message: 'Runtime environment configuration must be a JSON object',
    });
  }
  const entries = Object.entries(value);
  if (entries.length === 0) {
    return { enabled: false, overrides: {} };
  }
  if ('enabled' in value || 'overrides' in value) {
    for (const [key] of entries) {
      if (key !== 'enabled' && key !== 'overrides') {
        throw new RuntimeEnvironmentValidationError({
          code: 'unknown-key',
          message: `Unknown key "${key}"`,
          field: key,
        });
      }
    }
    const enabled = value['enabled'] === undefined ? true : value['enabled'];
    if (typeof enabled !== 'boolean') {
      throw new RuntimeEnvironmentValidationError({
        code: 'invalid-shape',
        message: '"enabled" must be a boolean',
      });
    }
    const overrides =
      value['overrides'] === undefined ? {} : normalizeOverridesObject(value['overrides'], enabled);
    if (enabled && Object.keys(overrides).length === 0) {
      throw new RuntimeEnvironmentValidationError({
        code: 'empty-overrides',
        message: 'Configure at least one environment variable',
      });
    }
    return { enabled, overrides };
  }
  const overrides = normalizeOverridesObject(value, false);
  return {
    enabled: Object.keys(overrides).length > 0,
    overrides,
  };
}

export function parseRuntimeEnvironmentInput(enabled: boolean, rawJson: string): PersistedRuntimeEnvironment {
  const cleaned = rawJson.replace(/^\uFEFF/, '').trim();
  if (cleaned === '') {
    if (enabled) {
      throw new RuntimeEnvironmentValidationError({
        code: 'empty-overrides',
        message: 'Configure at least one environment variable',
      });
    }
    return { enabled: false, overrides: {} };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (error) {
    throw new RuntimeEnvironmentValidationError({
      code: 'invalid-json',
      message: error instanceof Error ? error.message : 'Invalid JSON',
    });
  }
  if (
    isPlainObject(parsed) &&
    'overrides' in parsed &&
    Object.keys(parsed).every((key) => key === 'enabled' || key === 'overrides')
  ) {
    return {
      enabled,
      overrides: normalizeOverridesObject(parsed['overrides'], enabled),
    };
  }
  return {
    enabled,
    overrides: normalizeOverridesObject(parsed, enabled),
  };
}

export function areRuntimeEnvironmentOverridesEqual(
  left: RuntimeEnvironmentOverrides,
  right: RuntimeEnvironmentOverrides,
): boolean {
  return RUNTIME_ENVIRONMENT_KEYS.every((key) => left[key] === right[key]);
}

export function readRuntimeEnvironment(userDataDir: string = app.getPath('userData')): PersistedRuntimeEnvironment {
  const savedFile = savedRuntimeEnvironmentFilePath(userDataDir);
  try {
    const raw = readFileSync(savedFile, 'utf8').replace(/^\uFEFF/, '');
    return parsePersistedRuntimeEnvironment(JSON.parse(raw));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      if (error instanceof SyntaxError) {
        throw new RuntimeEnvironmentValidationError({
          code: 'invalid-json',
          message: error.message,
        });
      }
      throw error;
    }
  }

  const legacyFile = legacyRuntimeEnvironmentFilePath(userDataDir);
  let legacyRaw: string;
  try {
    legacyRaw = readFileSync(legacyFile, 'utf8').replace(/^\uFEFF/, '');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { enabled: false, overrides: {} };
    }
    throw error;
  }
  try {
    return parsePersistedRuntimeEnvironment(JSON.parse(legacyRaw));
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new RuntimeEnvironmentValidationError({
        code: 'invalid-json',
        message: error.message,
      });
    }
    throw error;
  }
}

let appliedEnabled = false;
let appliedOverrides: RuntimeEnvironmentOverrides = {};
let bootLoadError: string | undefined;

export function writeRuntimeEnvironment(
  input: PersistedRuntimeEnvironment,
  userDataDir: string = app.getPath('userData'),
  homeDir: string = homedir(),
): PersistedRuntimeEnvironment {
  const normalized = parsePersistedRuntimeEnvironment(input);
  writeAtomicJsonSync(savedRuntimeEnvironmentFilePath(userDataDir), normalized);
  const activeResolved = normalized.enabled ? resolveRuntimeEnvironmentOverrides(normalized.overrides, homeDir) : {};
  writeAtomicJsonSync(legacyRuntimeEnvironmentFilePath(userDataDir), activeResolved);
  bootLoadError = undefined;
  return normalized;
}

export function syncLegacyRuntimeEnvironmentForBoot(
  userDataDir: string = app.getPath('userData'),
  homeDir: string = homedir(),
): void {
  if (!runtimeEnvironmentCustomizationEnabled(app.getVersion(), app.isPackaged)) return;
  try {
    const savedFile = savedRuntimeEnvironmentFilePath(userDataDir);
    if (!existsSync(savedFile)) return;
    const raw = readFileSync(savedFile, 'utf8').replace(/^\uFEFF/, '');
    const parsed = parsePersistedRuntimeEnvironment(JSON.parse(raw));
    const activeResolved = parsed.enabled ? resolveRuntimeEnvironmentOverrides(parsed.overrides, homeDir) : {};
    writeAtomicJsonSync(legacyRuntimeEnvironmentFilePath(userDataDir), activeResolved);
  } catch {}
}

function readStoredOriginalEnv(): OriginalEnvSnapshot | null {
  const raw = process.env[ORIGINAL_ENV_KEY];
  if (raw === undefined || raw === '') return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainObject(parsed)) return null;
    const snapshot = {} as OriginalEnvSnapshot;
    for (const key of RUNTIME_ENVIRONMENT_KEYS) {
      const item = parsed[key];
      if (item !== null && typeof item !== 'string') return null;
      snapshot[key] = item;
    }
    return snapshot;
  } catch {
    return null;
  }
}

function ensureOriginalEnvSnapshot(): OriginalEnvSnapshot {
  const existing = readStoredOriginalEnv();
  if (existing !== null) return existing;
  const snapshot = {} as OriginalEnvSnapshot;
  for (const key of RUNTIME_ENVIRONMENT_KEYS) {
    snapshot[key] = process.env[key] ?? null;
  }
  process.env[ORIGINAL_ENV_KEY] = JSON.stringify(snapshot);
  return snapshot;
}

function restoreEnvFromSnapshot(snapshot: OriginalEnvSnapshot): void {
  for (const key of RUNTIME_ENVIRONMENT_KEYS) {
    const original = snapshot[key];
    if (original === null) {
      delete process.env[key];
    } else {
      process.env[key] = original;
    }
  }
}

export function restoreRuntimeEnvironmentForRelaunch(): void {
  const snapshot = readStoredOriginalEnv();
  if (snapshot !== null) {
    restoreEnvFromSnapshot(snapshot);
  }
}

export function applyRuntimeEnvironmentOverrides(
  userDataDir: string = app.getPath('userData'),
  homeDir: string = homedir(),
): void {
  if (!runtimeEnvironmentCustomizationEnabled(app.getVersion(), app.isPackaged)) {
    appliedEnabled = false;
    appliedOverrides = {};
    bootLoadError = undefined;
    return;
  }
  const original = ensureOriginalEnvSnapshot();
  restoreEnvFromSnapshot(original);
  let persisted: PersistedRuntimeEnvironment;
  try {
    persisted = readRuntimeEnvironment(userDataDir);
  } catch (error) {
    appliedEnabled = false;
    appliedOverrides = {};
    bootLoadError = error instanceof Error ? error.message : String(error);
    return;
  }
  bootLoadError = undefined;
  const resolved = persisted.enabled ? resolveRuntimeEnvironmentOverrides(persisted.overrides, homeDir) : {};
  appliedEnabled = persisted.enabled;
  appliedOverrides = resolved;
  for (const key of RUNTIME_ENVIRONMENT_KEYS) {
    const value = resolved[key];
    if (value !== undefined) process.env[key] = value;
  }
  try {
    writeAtomicJsonSync(legacyRuntimeEnvironmentFilePath(userDataDir), resolved);
  } catch {}
}

export function logRuntimeEnvironmentBootIssue(logger: { error: (message: string) => void }): void {
  if (bootLoadError !== undefined) {
    logger.error(`[kimi-desktop] failed to load runtime environment config: ${bootLoadError}`);
  }
}

export function getRuntimeEnvironmentState(userDataDir: string = app.getPath('userData')): RuntimeEnvironmentState {
  const available = runtimeEnvironmentCustomizationEnabled(app.getVersion(), app.isPackaged);
  if (!available) {
    return {
      available: false,
      enabled: false,
      overrides: {},
      appliedEnabled: false,
      appliedOverrides: {},
    };
  }
  try {
    const persisted = readRuntimeEnvironment(userDataDir);
    return {
      available: true,
      enabled: persisted.enabled,
      overrides: persisted.overrides,
      appliedEnabled,
      appliedOverrides: { ...appliedOverrides },
      ...(bootLoadError !== undefined ? { loadError: bootLoadError } : {}),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    let rawJson: string | undefined;
    try {
      rawJson = readFileSync(savedRuntimeEnvironmentFilePath(userDataDir), 'utf8');
    } catch {
      try {
        rawJson = readFileSync(legacyRuntimeEnvironmentFilePath(userDataDir), 'utf8');
      } catch {}
    }
    return {
      available: true,
      enabled: appliedEnabled,
      overrides: {},
      appliedEnabled,
      appliedOverrides: { ...appliedOverrides },
      loadError: bootLoadError ?? message,
      ...(rawJson !== undefined ? { rawJson } : {}),
    };
  }
}
