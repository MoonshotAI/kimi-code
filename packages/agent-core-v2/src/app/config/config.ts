import type { IDisposable } from '#/_base/di/lifecycle';
import type { Event } from '#/_base/event';
import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

import { isPlainObject } from './configPure';

export interface ConfigSchema<T> {
  parse(value: unknown): T;
}

export type ConfigMerge<T> = (base: T | undefined, patch: unknown) => T | undefined;

export type EnvBinding =
  | string
  | {
      readonly env: string;
      readonly deprecatedEnv?: string;
      readonly parse?: (raw: string) => unknown;
      readonly default?: unknown;
    };

export interface ConfigKeyDeprecation {
  readonly key: string;
  readonly replacement: string;
  readonly message?: string;
}

export type ConfigCollectDiagnostics = (
  rawSection: unknown,
  getEnv: (name: string) => string | undefined,
) => readonly ConfigDiagnostic[];

export type EnvBindings<T> = EnvBinding | { [K in keyof T]?: EnvBinding | EnvBindings<T[K]> };

export type AnyEnvBindings = EnvBinding | { readonly [key: string]: EnvBinding | AnyEnvBindings };

export function envBindings<T>(_schema: ConfigSchema<T>, bindings: EnvBindings<T>): EnvBindings<T> {
  return bindings;
}

export type ConfigStripEnv<T> = (
  value: T,
  raw?: unknown,
  getEnv?: (name: string) => string | undefined,
) => T | undefined;

function isEnvBinding(value: unknown): value is EnvBinding {
  return typeof value === 'string' || (isPlainObject(value) && 'env' in value);
}

export function stripEnvBoundFields<T>(bindings: EnvBindings<T>): ConfigStripEnv<T> {
  return (value, raw, getEnv) => {
    if (getEnv === undefined || value === null || typeof value !== 'object') return value;
    if (!isPlainObject(bindings) || isEnvBinding(bindings)) return value;
    const base = isPlainObject(raw) ? raw : {};
    let out: Record<string, unknown> | undefined;
    for (const [field, binding] of Object.entries(bindings)) {
      if (binding === undefined || !isEnvBinding(binding)) continue;
      if (!resolvesFromEnv(binding, getEnv)) continue;
      out ??= { ...(value as Record<string, unknown>) };
      if (base[field] !== undefined) {
        out[field] = base[field];
      } else {
        delete out[field];
      }
    }
    if (out === undefined) return value;
    if (Object.keys(out).length > 0) return out as T;
    return (Object.keys(base).length > 0 ? base : undefined) as T | undefined;
  };
}

function resolvesFromEnv(binding: EnvBinding, getEnv: (name: string) => string | undefined): boolean {
  const parse = typeof binding === 'string' ? undefined : binding.parse;
  const names =
    typeof binding === 'string'
      ? [binding]
      : binding.deprecatedEnv === undefined
        ? [binding.env]
        : [binding.env, binding.deprecatedEnv];
  return names.some((name) => {
    const raw = getEnv(name);
    return raw !== undefined && (parse === undefined || parse(raw) !== undefined);
  });
}

export type ConfigFromToml = (rawSnake: unknown) => unknown;

export type ConfigToToml = (value: unknown, rawSnake: unknown) => unknown;

export interface ConfigSection<T = unknown> {
  readonly domain: string;
  readonly schema?: ConfigSchema<T>;
  readonly defaultValue?: T;
  readonly merge: ConfigMerge<T>;
  readonly scope: ConfigScope;
  readonly env?: AnyEnvBindings;
  readonly stripEnv?: ConfigStripEnv<T>;
  readonly fromToml?: ConfigFromToml;
  readonly toToml?: ConfigToToml;
  readonly deprecations?: readonly ConfigKeyDeprecation[];
  readonly collectDiagnostics?: ConfigCollectDiagnostics;
}

export interface RegisterSectionOptions<T> {
  readonly defaultValue?: T;
  readonly merge?: ConfigMerge<T>;
  readonly scope?: ConfigScope;
  readonly env?: EnvBindings<T>;
  readonly stripEnv?: ConfigStripEnv<T>;
  readonly fromToml?: ConfigFromToml;
  readonly toToml?: ConfigToToml;
  readonly deprecations?: readonly ConfigKeyDeprecation[];
  readonly collectDiagnostics?: ConfigCollectDiagnostics;
}

export interface ConfigEffectiveOverlay {
  apply(
    effective: Record<string, unknown>,
    getEnv: (name: string) => string | undefined,
    validate: (domain: string, value: unknown) => unknown,
  ): readonly string[];
  strip?(
    domain: string,
    value: unknown,
    rawSnake: Record<string, unknown>,
    getEnv?: (name: string) => string | undefined,
  ): unknown;
}

export interface IConfigRegistry {
  readonly _serviceBrand: undefined;

  readonly onDidRegisterSection: Event<ConfigSectionRegisteredEvent>;
  readonly onDidUnregisterSection: Event<ConfigSectionRegisteredEvent>;
  readonly onDidRegisterOverlay: Event<ConfigOverlayRegisteredEvent>;
  registerSection<T>(domain: string, schema: ConfigSchema<T>, options?: RegisterSectionOptions<T>): void;
  unregisterSection(domain: string): void;
  getSection(domain: string): ConfigSection | undefined;
  listSections(): readonly ConfigSection[];
  registerEffectiveOverlay(overlay: ConfigEffectiveOverlay): void;
  listEffectiveOverlays(): readonly ConfigEffectiveOverlay[];
  validate<T>(domain: string, value: unknown): T;
  merge<T>(domain: string, base: T | undefined, patch: unknown): T | undefined;
  defaultValue<T>(domain: string): T | undefined;
}

export interface ConfigSectionRegisteredEvent {
  readonly domain: string;
}

export interface ConfigOverlayRegisteredEvent {
  readonly overlay: ConfigEffectiveOverlay;
}

export const IConfigRegistry: ServiceIdentifier<IConfigRegistry> =
  createDecorator<IConfigRegistry>('configRegistry');

export type ConfigChangeSource = 'load' | 'reload' | 'set';

export interface ConfigChangedEvent {
  readonly domain: string;
  readonly source: ConfigChangeSource;
  readonly value: unknown;
  readonly previousValue: unknown;
}

export interface ConfigSectionChangedEvent {
  readonly domain: string;
  readonly source: ConfigChangeSource;
  readonly value: unknown;
  readonly previousValue: unknown;
}

export interface ConfigDiagnostic {
  readonly domain?: string;
  readonly severity: 'warning' | 'error';
  readonly message: string;
}

export type ResolvedConfig = Record<string, unknown>;

export enum ConfigScope {
  Core = 'core',
  Session = 'session',
  Project = 'project',
}

export enum ConfigTarget {
  User = 'user',
  Memory = 'memory',
}

export interface ConfigInspectValue<T = unknown> {
  readonly value: T | undefined;
  readonly defaultValue: T | undefined;
  readonly envValue: T | undefined;
  readonly userValue: T | undefined;
  readonly memoryValue: T | undefined;
  readonly managedValue?: T;
}

export interface ConfigReplaceSectionsOptions {
  readonly preserveUnknown?: boolean;
  readonly exactKeys?: Readonly<Record<string, readonly string[]>>;
  readonly expectedValues?: Readonly<Record<string, unknown>>;
}

export interface ConfigSectionFallback<T = unknown> {
  provide(local: T | undefined): T | undefined;
  toUserValue(merged: T): T | undefined;
  onDidPersist(value: T | undefined): void;
}

export interface IConfigService {
  readonly _serviceBrand: undefined;

  readonly ready: Promise<void>;
  readonly onDidChangeConfiguration: Event<ConfigChangedEvent>;
  readonly onDidSectionChange: Event<ConfigSectionChangedEvent>;
  readonly onDidChangeDiagnostics: Event<readonly ConfigDiagnostic[]>;
  registerSectionFallback<T>(
    domain: string,
    fallback: ConfigSectionFallback<T>,
  ): IDisposable & { refresh(): void };
  get<T = unknown>(domain: string): T;
  inspect<T = unknown>(domain: string): ConfigInspectValue<T>;
  assertValid(domain: string): void;
  getAll(): ResolvedConfig;
  set(domain: string, patch: unknown, target?: ConfigTarget): Promise<void>;
  replace(domain: string, value: unknown, target?: ConfigTarget): Promise<void>;
  replaceSections(
    sections: Readonly<Record<string, unknown>>,
    target?: ConfigTarget,
    options?: ConfigReplaceSectionsOptions,
  ): Promise<void>;
  reload(): Promise<void>;
  diagnostics(): readonly ConfigDiagnostic[];
}

export const IConfigService: ServiceIdentifier<IConfigService> =
  createDecorator<IConfigService>('configService');
