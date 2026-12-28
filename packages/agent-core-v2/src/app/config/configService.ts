import { readFileSync } from 'node:fs';

import { join, normalize } from 'pathe';
import { parse as parseToml } from 'smol-toml';

import { type CollectionView } from '#/_base/di/collection';
import { Disposable, type IDisposable } from '#/_base/di/lifecycle';
import { Emitter, type Event } from '#/_base/event';
import { withoutByteOrderMark } from '#/_base/text/encoding';
import { TimeoutTimer } from '#/_base/utils/timer';
import { BugIndicatingError, Error2, ErrorCodes, onUnexpectedError } from '#/errors';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IManagedPolicyService } from '#/app/managedPolicy/managedPolicy';
import { ILogService } from '#/_base/log/log';
import { IAtomicTomlDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { setWatchEnabled, watchCandidates } from '#human/utils/watch';
import { WATCH_SECTION, type WatchConfig } from '#/app/watch/configSection';

import {
  type AnyEnvBindings,
  type ConfigChangedEvent,
  type ConfigDiagnostic,
  type ConfigSectionChangedEvent,
  type ConfigEffectiveOverlay,
  type ConfigSectionFallback,
  type ConfigInspectValue,
  type ConfigMerge,
  type ConfigOverlayRegisteredEvent,
  type ConfigReplaceSectionsOptions,
  type ConfigSchema,
  type ConfigSection,
  type ConfigSectionRegisteredEvent,
  type ConfigChangeSource,
  type EnvBinding,
  type RegisterSectionOptions,
  type ResolvedConfig,
  ConfigScope,
  ConfigTarget,
  IConfigRegistry,
  IConfigService,
} from './config';
import { deepEqual, deepMerge, describeUnknownError, isPlainObject } from './configPure';
import {
  ConfigSectionContribution,
  getConfigSectionContributions,
} from './configSectionContributions';
import { getConfigOverlayContributions } from './configOverlayContributions';
import { collectKeyDeprecations } from './deprecations';
import {
  applySectionToToml,
  camelToSnake,
  cloneRecord,
  describeInvalidSection,
  describeTomlSyntaxError,
  TomlError,
  transformTomlData,
} from './toml';
import { planConfigWriteback } from './tomlWriteback';

const CONFIG_SCOPE = '';
const WATCH_DEBOUNCE_MS = 150;

type GetEnv = (name: string) => string | undefined;

type OnDeprecatedEnv = (oldName: string, newName: string) => void;

function isEnvBinding(value: unknown): value is EnvBinding {
  return typeof value === 'string' || (isPlainObject(value) && 'env' in value);
}

function mergeExactEntries(
  current: unknown,
  submitted: Record<string, unknown>,
  exact: readonly string[],
): Record<string, unknown> {
  const merged = isPlainObject(current) ? { ...current } : {};
  for (const key of exact) {
    delete merged[key];
    if (Object.hasOwn(submitted, key)) merged[key] = submitted[key];
  }
  return merged;
}

function parseBoundRaw(binding: EnvBinding, raw: string): unknown {
  return typeof binding === 'string' ? raw : binding.parse ? binding.parse(raw) : raw;
}

function resolveBinding(
  binding: EnvBinding,
  getEnv: GetEnv,
  existing: unknown,
  onDeprecatedEnv?: OnDeprecatedEnv,
): unknown {
  if (typeof binding !== 'string') {
    const raw = getEnv(binding.env);
    if (raw !== undefined) {
      const parsed = parseBoundRaw(binding, raw);
      if (parsed !== undefined) return parsed;
    }
    if (binding.deprecatedEnv !== undefined) {
      const deprecatedRaw = getEnv(binding.deprecatedEnv);
      if (deprecatedRaw !== undefined) {
        const parsed = parseBoundRaw(binding, deprecatedRaw);
        if (parsed !== undefined) {
          onDeprecatedEnv?.(binding.deprecatedEnv, binding.env);
          return parsed;
        }
      }
    }
  } else {
    const raw = getEnv(binding);
    if (raw !== undefined) return raw;
  }
  if (typeof binding === 'object' && binding.default !== undefined && existing === undefined) {
    return binding.default;
  }
  return existing;
}

function applyEnvBindings(
  target: Record<string, unknown>,
  bindings: AnyEnvBindings,
  getEnv: GetEnv,
  onDeprecatedEnv?: OnDeprecatedEnv,
): void {
  for (const [key, binding] of Object.entries(bindings)) {
    if (isEnvBinding(binding)) {
      const resolved = resolveBinding(binding, getEnv, target[key], onDeprecatedEnv);
      if (resolved !== undefined) target[key] = resolved;
    } else if (binding !== undefined) {
      const child: Record<string, unknown> = isPlainObject(target[key])
        ? { ...target[key] }
        : {};
      target[key] = child;
      applyEnvBindings(child, binding as AnyEnvBindings, getEnv, onDeprecatedEnv);
      if (Object.keys(child).length === 0) {
        delete target[key];
      }
    }
  }
}

export function applySectionEnv(
  base: unknown,
  env: AnyEnvBindings,
  getEnv: GetEnv,
  onDeprecatedEnv?: OnDeprecatedEnv,
): unknown {
  if (isEnvBinding(env)) {
    return resolveBinding(env, getEnv, base, onDeprecatedEnv);
  }
  const target: Record<string, unknown> = isPlainObject(base) ? { ...base } : {};
  applyEnvBindings(target, env, getEnv, onDeprecatedEnv);
  return target;
}

function collectEnvNames(bindings: AnyEnvBindings, into: string[]): void {
  if (isEnvBinding(bindings)) {
    if (typeof bindings === 'string') {
      into.push(bindings);
      return;
    }
    into.push(bindings.env);
    if (bindings.deprecatedEnv !== undefined) into.push(bindings.deprecatedEnv);
    return;
  }
  for (const child of Object.values(bindings)) {
    if (child !== undefined) collectEnvNames(child, into);
  }
}

function sameEnvValues(
  a: readonly (string | undefined)[],
  b: readonly (string | undefined)[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

interface EnvSectionResolution {
  readonly base: unknown;
  readonly envValues: readonly (string | undefined)[];
  readonly value: unknown;
}

function isSameSection(
  existing: ConfigSection,
  schema: ConfigSchema<unknown>,
  options: RegisterSectionOptions<unknown>,
): boolean {
  return (
    existing.schema === schema &&
    existing.merge === (options.merge ?? deepMerge) &&
    existing.scope === (options.scope ?? ConfigScope.Core) &&
    existing.env === (options.env as ConfigSection['env']) &&
    existing.stripEnv === (options.stripEnv as ConfigSection['stripEnv']) &&
    existing.fromToml === options.fromToml &&
    existing.toToml === options.toToml &&
    deepEqual(existing.defaultValue, options.defaultValue) &&
    deepEqual(existing.deprecations, options.deprecations) &&
    existing.collectDiagnostics === options.collectDiagnostics
  );
}

export class ConfigRegistry extends Disposable implements IConfigRegistry {
  declare readonly _serviceBrand: undefined;
  private readonly sections = new Map<string, ConfigSection>();
  private readonly overlays: ConfigEffectiveOverlay[] = [];
  private readonly _onDidRegisterSection = this._register(
    new Emitter<ConfigSectionRegisteredEvent>(),
  );
  readonly onDidRegisterSection: Event<ConfigSectionRegisteredEvent> =
    this._onDidRegisterSection.event;
  private readonly _onDidUnregisterSection = this._register(
    new Emitter<ConfigSectionRegisteredEvent>(),
  );
  readonly onDidUnregisterSection: Event<ConfigSectionRegisteredEvent> =
    this._onDidUnregisterSection.event;
  private readonly _onDidRegisterOverlay = this._register(
    new Emitter<ConfigOverlayRegisteredEvent>(),
  );
  readonly onDidRegisterOverlay: Event<ConfigOverlayRegisteredEvent> =
    this._onDidRegisterOverlay.event;
  private readonly foldDomains = new Set<string>();

  constructor(
    @ConfigSectionContribution view?: CollectionView<ConfigSectionContribution>,
  ) {
    super();
    for (const c of getConfigSectionContributions()) {
      this.registerSection(c.domain, c.schema, c.options);
    }
    for (const overlay of getConfigOverlayContributions()) {
      this.registerEffectiveOverlay(overlay);
    }
    if (view === undefined) return;
    for (const item of view.items) {
      this.addContribution(item);
    }
    this._register(
      view.onDidChange((change) => {
        for (const contribution of change.removed) {
          this.removeContribution(contribution);
        }
        for (const contribution of change.added) {
          this.addContribution(contribution);
        }
      }),
    );
  }

  private addContribution(contribution: ConfigSectionContribution): void {
    const before = this.sections.get(contribution.domain);
    try {
      this.registerSection(contribution.domain, contribution.schema, contribution.options);
    } catch (error) {
      onUnexpectedError(error);
      return;
    }
    if (before === undefined && this.sections.get(contribution.domain) !== undefined) {
      this.foldDomains.add(contribution.domain);
    }
  }

  private removeContribution(contribution: ConfigSectionContribution): void {
    if (!this.foldDomains.delete(contribution.domain)) return;
    this.unregisterSection(contribution.domain);
  }

  registerSection<T>(
    domain: string,
    schema: ConfigSchema<T>,
    options: RegisterSectionOptions<T> = {},
  ): void {
    const existing = this.sections.get(domain);
    if (existing !== undefined) {
      if (
        isSameSection(
          existing,
          schema as ConfigSchema<unknown>,
          options as RegisterSectionOptions<unknown>,
        )
      ) {
        return;
      }
      throw new BugIndicatingError(`ConfigRegistry: section '${domain}' is already registered`);
    }
    this.sections.set(domain, {
      domain,
      schema: schema as ConfigSchema<unknown>,
      defaultValue: options.defaultValue,
      merge: (options.merge ?? deepMerge) as ConfigMerge<unknown>,
      scope: options.scope ?? ConfigScope.Core,
      env: options.env as ConfigSection['env'],
      stripEnv: options.stripEnv as ConfigSection['stripEnv'],
      fromToml: options.fromToml,
      toToml: options.toToml,
      deprecations: options.deprecations,
      collectDiagnostics: options.collectDiagnostics,
    });
    this._onDidRegisterSection.fire({ domain });
  }

  unregisterSection(domain: string): void {
    if (!this.sections.delete(domain)) return;
    this._onDidUnregisterSection.fire({ domain });
  }

  getSection(domain: string): ConfigSection | undefined {
    return this.sections.get(domain);
  }

  listSections(): readonly ConfigSection[] {
    return [...this.sections.values()];
  }

  registerEffectiveOverlay(overlay: ConfigEffectiveOverlay): void {
    this.overlays.push(overlay);
    this._onDidRegisterOverlay.fire({ overlay });
  }

  listEffectiveOverlays(): readonly ConfigEffectiveOverlay[] {
    return [...this.overlays];
  }

  validate<T>(domain: string, value: unknown): T {
    const schema = this.sections.get(domain)?.schema;
    return (schema === undefined ? value : schema.parse(value)) as T;
  }

  merge<T>(domain: string, base: T | undefined, patch: unknown): T | undefined {
    const merge = this.sections.get(domain)?.merge ?? deepMerge;
    return merge(base, patch) as T | undefined;
  }

  defaultValue<T>(domain: string): T | undefined {
    return this.sections.get(domain)?.defaultValue as T | undefined;
  }
}

export class ConfigService extends Disposable implements IConfigService {
  declare readonly _serviceBrand: undefined;
  private readonly _onDidChangeConfiguration = this._register(new Emitter<ConfigChangedEvent>());
  readonly onDidChangeConfiguration: Event<ConfigChangedEvent> = this._onDidChangeConfiguration.event;
  private readonly _onDidSectionChange = this._register(new Emitter<ConfigSectionChangedEvent>());
  readonly onDidSectionChange: Event<ConfigSectionChangedEvent> = this._onDidSectionChange.event;
  private readonly _onDidChangeDiagnostics = this._register(
    new Emitter<readonly ConfigDiagnostic[]>(),
  );
  readonly onDidChangeDiagnostics: Event<readonly ConfigDiagnostic[]> =
    this._onDidChangeDiagnostics.event;
  readonly ready: Promise<void>;

  private stateChain: Promise<unknown> = Promise.resolve();
  private readonly watchDebounce = this._register(new TimeoutTimer());

  private rawSnake: ResolvedConfig = {};
  private raw: ResolvedConfig = {};
  private validated: ResolvedConfig = {};
  private effective: ResolvedConfig = {};
  private memory: ResolvedConfig = {};
  private delivered: ResolvedConfig = {};
  private readonly sectionFallbacks = new Map<string, ConfigSectionFallback>();
  private readonly diagnosticsList: ConfigDiagnostic[] = [];
  private lastDiagnosticsSnapshot = '[]';
  private readonly configKey: string;
  private readError?: unknown;
  private readonly envNamesBySection = new WeakMap<ConfigSection, readonly string[]>();
  private readonly envSectionResolutions = new WeakMap<ConfigSection, EnvSectionResolution>();

  constructor(
    @IConfigRegistry private readonly registry: IConfigRegistry,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @ILogService private readonly log: ILogService,
    @IAtomicTomlDocumentStore private readonly documentStore: IAtomicTomlDocumentStore,
    @IManagedPolicyService private readonly managedPolicy: IManagedPolicyService,
  ) {
    super();
    this.configKey = this.bootstrap.configKey;
    this._register(this.registry.onDidRegisterSection((e) => this.revalidateDomain(e.domain)));
    this._register(this.registry.onDidUnregisterSection((e) => this.devalidateDomain(e.domain)));
    this._register(this.registry.onDidRegisterOverlay(() => this.reapplyOverlays()));
    if (this.managedPolicy?.onDidReload !== undefined) {
      this._register(this.managedPolicy.onDidReload(() => this.reapplyManaged()));
    }
    const { configKey } = this;
    const { homeDir } = this.bootstrap;
    this.seedInitialLoad();
    this.applyWatchEnabled();
    this.ready = this.load('load');
    const configFile = join(homeDir, configKey);
    const handle = watchCandidates(homeDir, [configFile]);
    this._register(handle);
    this._register(
      handle.onDidChange((change) => {
        if (normalize(change.path) !== normalize(configFile)) return;
        this.watchDebounce.cancelAndSet(() => {
          void this.reload();
        }, WATCH_DEBOUNCE_MS);
      }),
    );
  }

  registerSectionFallback<T>(
    domain: string,
    fallback: ConfigSectionFallback<T>,
  ): IDisposable & { refresh(): void } {
    if (this.sectionFallbacks.has(domain)) {
      throw new BugIndicatingError(`A fallback is already registered for '${domain}'`);
    }
    const refresh = () => {
      if (!deepEqual(this.delivered[domain], this.get(domain))) this.commit('reload', [domain]);
    };
    this.sectionFallbacks.set(domain, fallback);
    refresh();
    return {
      refresh,
      dispose: () => {
        if (this.sectionFallbacks.get(domain) !== fallback) return;
        this.sectionFallbacks.delete(domain);
        refresh();
      },
    };
  }

  get<T = unknown>(domain: string): T {
    const managed = this.managedPolicy?.managedConfig;
    const hasMemory = Object.prototype.hasOwnProperty.call(this.memory, domain);
    if (managed !== undefined && Object.prototype.hasOwnProperty.call(managed, domain)) {
      const base = hasMemory ? this.memory[domain] : this.freshEffective(domain)[domain];
      return this.registry.merge<T>(domain, base as T, managed[domain]) as T;
    }
    if (hasMemory) {
      return this.memory[domain] as T;
    }
    return this.freshEffective(domain)[domain] as T;
  }

  inspect<T = unknown>(domain: string): ConfigInspectValue<T> {
    const memoryValue = this.memory[domain] as T | undefined;
    const section = this.registry.getSection(domain);
    let envValue: T | undefined;
    if (section?.env !== undefined) {
      try {
        envValue = applySectionEnv(undefined, section.env, (name) =>
          this.bootstrap.getEnv(name),
        ) as T;
      } catch {
        envValue = undefined;
      }
    }
    const managedValue = this.managedPolicy?.managedConfig?.[domain] as T | undefined;
    return {
      value: this.get<T>(domain),
      defaultValue: this.registry.defaultValue<T>(domain),
      envValue,
      userValue: this.raw[domain] as T | undefined,
      memoryValue,
      managedValue,
    };
  }

  assertValid(domain: string): void {
    if (this.readError !== undefined) {
      throw new Error2(
        ErrorCodes.CONFIG_INVALID,
        `Cannot use config section '${domain}' because ${this.bootstrap.configPath} could not be read`,
        { cause: this.readError },
      );
    }
    const value = this.raw[domain];
    if (value === undefined) return;
    try {
      this.registry.validate(domain, value);
    } catch (error) {
      throw new Error2(
        ErrorCodes.CONFIG_INVALID,
        `Invalid config section '${domain}': ${describeUnknownError(error)}`,
        { cause: error },
      );
    }
  }

  getAll(): ResolvedConfig {
    return this.withManagedLayer({ ...this.freshEffective(), ...this.memory });
  }

  private withManagedLayer(base: ResolvedConfig): ResolvedConfig {
    const managed = this.managedPolicy?.managedConfig;
    if (managed === undefined) return base;
    let next = base;
    for (const [domain, patch] of Object.entries(managed)) {
      if (next === base) next = { ...base };
      next[domain] = this.registry.merge(domain, next[domain], patch);
    }
    return next;
  }

  private reapplyManaged(): void {
    const domains = new Set([
      ...Object.keys(this.effective),
      ...Object.keys(this.memory),
      ...Object.keys(this.delivered),
      ...Object.keys(this.managedPolicy?.managedConfig ?? {}),
    ]);
    this.commit('reload', [...domains]);
    this.emitDiagnosticsIfChanged();
  }

  private freshEffective(domain?: string): ResolvedConfig {
    const effective: ResolvedConfig = { ...this.validated };
    this.applySectionEnvBindings(effective, false);
    this.applyEnvOverlay(effective, false);
    for (const [key, fallback] of this.sectionFallbacks) {
      if (domain !== undefined && domain !== key) continue;
      const value = fallback.provide(effective[key]);
      if (value !== undefined) effective[key] = value;
    }
    return effective;
  }

  diagnostics(): readonly ConfigDiagnostic[] {
    const managed = this.managedPolicy?.diagnostics ?? [];
    return [
      ...this.diagnosticsList,
      ...managed.map((item) => ({ severity: item.severity, message: item.message })),
    ];
  }

  private pushDiagnostic(diagnostic: ConfigDiagnostic): void {
    const duplicate = this.diagnosticsList.some(
      (existing) =>
        existing.domain === diagnostic.domain &&
        existing.severity === diagnostic.severity &&
        existing.message === diagnostic.message,
    );
    if (!duplicate) this.diagnosticsList.push(diagnostic);
  }

  private emitDiagnosticsIfChanged(): void {
    const diagnostics = this.diagnostics();
    const snapshot = JSON.stringify(diagnostics);
    if (snapshot === this.lastDiagnosticsSnapshot) return;
    this.lastDiagnosticsSnapshot = snapshot;
    this._onDidChangeDiagnostics.fire(diagnostics);
  }

  async set(
    domain: string,
    patch: unknown,
    target: ConfigTarget = ConfigTarget.User,
  ): Promise<void> {
    await this.ready;
    if (target === ConfigTarget.Memory) {
      const next = this.registry.merge(domain, this.memory[domain], patch);
      const validated = next === undefined ? undefined : this.registry.validate(domain, next);
      if (validated === undefined) {
        delete this.memory[domain];
      } else {
        this.memory[domain] = validated;
      }
      this.commit('set', [domain]);
      return;
    }
    await this.enqueueStateTransition(async () => {
      this.assertPersistable();
      await this.persist(domain, (stagedRaw, stagedRawSnake) => {
        const fallback = this.sectionFallbacks.get(domain);
        const provided = fallback?.provide(stagedRaw[domain]);
        const next = this.registry.merge(domain, provided ?? stagedRaw[domain], patch);
        let validated = next === undefined ? undefined : this.registry.validate(domain, next);
        if (fallback && provided !== undefined && validated !== undefined) {
          validated = fallback.toUserValue(validated);
        }
        const stripped = this.stripEnv(domain, validated, stagedRaw, stagedRawSnake);
        if (stripped === undefined) {
          delete stagedRaw[domain];
        } else {
          this.registry.validate(domain, stripped);
          stagedRaw[domain] = stripped;
        }
      });
      this.rebuildEffective('set', [domain]);
    });
  }

  async replace(
    domain: string,
    value: unknown,
    target: ConfigTarget = ConfigTarget.User,
  ): Promise<void> {
    await this.ready;
    const effectiveValue = value === null ? undefined : value;
    if (target === ConfigTarget.Memory) {
      if (effectiveValue === undefined) {
        delete this.memory[domain];
      } else {
        this.memory[domain] = this.registry.validate(domain, effectiveValue);
      }
      this.commit('set', [domain]);
      return;
    }
    await this.enqueueStateTransition(async () => {
      this.assertPersistable();
      await this.persist(domain, (stagedRaw, stagedRawSnake) => {
        const stripped = this.stripEnv(domain, effectiveValue, stagedRaw, stagedRawSnake);
        if (stripped === undefined) {
          delete stagedRaw[domain];
        } else {
          stagedRaw[domain] = this.registry.validate(domain, stripped);
        }
      });
      this.rebuildEffective('set', [domain]);
    });
  }

  async replaceSections(
    sections: Readonly<Record<string, unknown>>,
    target: ConfigTarget = ConfigTarget.User,
    options: ConfigReplaceSectionsOptions = {},
  ): Promise<void> {
    await this.ready;
    const domains = Object.keys(sections);
    if (domains.length === 0) return;
    if (target === ConfigTarget.Memory) {
      this.assertExpectedValues(this.memory, options.expectedValues);
      const staged: ResolvedConfig = { ...this.memory };
      for (const domain of domains) {
        const submitted = sections[domain];
        if (submitted === undefined || submitted === null) {
          delete staged[domain];
          continue;
        }
        const exact = options.exactKeys?.[domain];
        const value =
          exact === undefined || !isPlainObject(submitted)
            ? submitted
            : mergeExactEntries(staged[domain], submitted, exact);
        staged[domain] = this.registry.validate(domain, value);
      }
      this.memory = staged;
      this.commit('set', domains);
      return;
    }
    await this.enqueueStateTransition(async () => {
      this.assertPersistable();
      await this.persistDomains(
        domains,
        (stagedRaw, stagedRawSnake) => {
          for (const domain of domains) {
            const submitted = sections[domain] === null ? undefined : sections[domain];
            const exact = options.exactKeys?.[domain];
            const value =
              exact === undefined || !isPlainObject(submitted)
                ? submitted
                : mergeExactEntries(stagedRaw[domain], submitted, exact);
            const stripped = this.stripEnv(domain, value, stagedRaw, stagedRawSnake);
            if (stripped === undefined) {
              delete stagedRaw[domain];
            } else {
              stagedRaw[domain] = this.registry.validate(domain, stripped);
            }
          }
        },
        options.preserveUnknown !== false,
        options.exactKeys,
        options.expectedValues,
      );
      this.rebuildEffective('set', domains);
    });
  }

  private assertExpectedValues(
    current: ResolvedConfig,
    expectedValues: Readonly<Record<string, unknown>> | undefined,
  ): void {
    if (expectedValues === undefined) return;
    const changed: string[] = [];
    for (const [domain, rawExpected] of Object.entries(expectedValues)) {
      const expected = rawExpected === null ? undefined : rawExpected;
      const currentValue = current[domain];
      const normalizedCurrent =
        currentValue === undefined && isPlainObject(expected)
          ? this.registry.validate(domain, {})
          : currentValue === undefined
            ? undefined
            : this.registry.validate(domain, currentValue);
      const normalizedExpected =
        expected === undefined ? undefined : this.registry.validate(domain, expected);
      if (!deepEqual(normalizedCurrent, normalizedExpected)) changed.push(domain);
    }
    if (changed.length === 0) return;
    throw new Error2(
      ErrorCodes.CONFIG_INVALID,
      'Configuration changed while this update was being prepared; retry the operation.',
      { details: { domains: changed } },
    );
  }

  private stripEnv(
    domain: string,
    value: unknown,
    raw: ResolvedConfig,
    rawSnake: ResolvedConfig,
  ): unknown {
    let result = value;
    const getEnv = (name: string): string | undefined => this.bootstrap.getEnv(name);
    const section = this.registry.getSection(domain);
    if (section?.stripEnv !== undefined) {
      result = section.stripEnv(result, raw[domain], getEnv);
    }
    if (result === undefined) return result;
    for (const overlay of this.registry.listEffectiveOverlays()) {
      if (overlay.strip === undefined) continue;
      result = overlay.strip(domain, result, rawSnake, getEnv);
      if (result === undefined) return result;
    }
    return result;
  }

  async reload(): Promise<void> {
    await this.ready;
    await this.enqueueStateTransition(() => this.load('reload'));
  }

  private enqueueStateTransition<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.stateChain.then(() => fn());
    this.stateChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private seedInitialLoad(): void {
    let fileData: ResolvedConfig;
    try {
      const text = withoutByteOrderMark(readFileSync(this.bootstrap.configPath, 'utf8'));
      const data: unknown = text.trim().length === 0 ? {} : parseToml(text);
      if (!isPlainObject(data)) return;
      fileData = data;
    } catch {
      return;
    }
    this.rawSnake = cloneRecord(fileData);
    this.raw = transformTomlData(fileData, this.registry);
    this.validated = this.buildValidated(this.raw);
    const next = { ...this.validated };
    this.applySectionEnvBindings(next, true);
    this.applyEnvOverlay(next);
    this.effective = next;
  }

  private collectRawDiagnostics(rawSnake: ResolvedConfig): void {
    for (const diagnostic of collectKeyDeprecations(rawSnake, this.registry.listSections())) {
      this.pushDiagnostic(diagnostic);
    }
    for (const section of this.registry.listSections()) {
      if (section.collectDiagnostics === undefined) continue;
      const rawSection = rawSnake[camelToSnake(section.domain)];
      for (const diagnostic of section.collectDiagnostics(rawSection, (name) =>
        this.bootstrap.getEnv(name),
      )) {
        this.pushDiagnostic(diagnostic);
      }
    }
  }

  private describeReadError(error: unknown): string {
    const cause = error instanceof Error ? error.cause : undefined;
    return cause instanceof TomlError
      ? `Failed to parse ${this.bootstrap.configPath}: ${describeTomlSyntaxError(cause)}`
      : describeUnknownError(error);
  }

  private async load(source: ConfigChangeSource): Promise<void> {
    let fileData: ResolvedConfig = {};
    try {
      const data = await this.documentStore.get<ResolvedConfig>(CONFIG_SCOPE, this.configKey);
      fileData = data !== undefined && isPlainObject(data) ? data : {};
      this.readError = undefined;
      this.diagnosticsList.length = 0;
    } catch (error) {
      this.diagnosticsList.length = 0;
      this.readError = error;
      this.pushDiagnostic({ severity: 'error', message: this.describeReadError(error) });
      this.log.warn('config load failed', { error: describeUnknownError(error) });
      if (source !== 'load') {
        this.emitDiagnosticsIfChanged();
        return;
      }
    }
    const nextRawSnake = cloneRecord(fileData);
    this.collectRawDiagnostics(nextRawSnake);
    if (source !== 'load' && JSON.stringify(nextRawSnake) === JSON.stringify(this.rawSnake)) {
      const scratch = this.buildValidated(this.raw, this.validated);
      this.applySectionEnvBindings(scratch, true);
      this.applyEnvOverlay(scratch);
      this.emitDiagnosticsIfChanged();
      return;
    }
    this.rawSnake = nextRawSnake;
    this.raw = transformTomlData(fileData, this.registry);
    this.rebuildEffective(source);
  }

  private rebuildEffective(
    source: ConfigChangeSource = 'reload',
    domains?: readonly string[],
  ): void {
    const previous = this.effective;
    this.validated = this.buildValidated(this.raw, this.validated);
    const next = { ...this.validated };
    this.applySectionEnvBindings(next, true);
    this.applyEnvOverlay(next);
    this.effective = next;
    this.applyWatchEnabled();

    const candidates = new Set(
      domains ?? [...Object.keys(previous), ...Object.keys(next)],
    );
    for (const domain of new Set([...Object.keys(previous), ...Object.keys(next)])) {
      if (!deepEqual(previous[domain], next[domain])) candidates.add(domain);
    }
    this.commit(source, [...candidates]);
    this.emitDiagnosticsIfChanged();
  }

  private applyWatchEnabled(): void {
    setWatchEnabled(this.get<WatchConfig | undefined>(WATCH_SECTION)?.enabled ?? true);
  }

  private deliveredValue(domain: string): unknown {
    return this.get(domain);
  }

  private commit(source: ConfigChangeSource, domains: readonly string[]): void {
    for (const domain of domains) {
      const previousValue = this.delivered[domain];
      const value = this.deliveredValue(domain);
      this._onDidChangeConfiguration.fire({ domain, source, value, previousValue });
      if (!deepEqual(value, previousValue)) {
        this._onDidSectionChange.fire({ domain, source, value, previousValue });
      }
      this.delivered[domain] = value;
    }
  }

  private buildValidated(raw: ResolvedConfig, previous: ResolvedConfig = {}): ResolvedConfig {
    const validated: ResolvedConfig = {};
    for (const [domain, value] of Object.entries(raw)) {
      try {
        validated[domain] = this.registry.validate(domain, value);
      } catch (error) {
        if (Object.prototype.hasOwnProperty.call(previous, domain)) {
          validated[domain] = previous[domain];
        }
        this.pushDiagnostic({
          domain,
          severity: 'warning',
          message: describeInvalidSection(domain, this.rawSnake[camelToSnake(domain)], error),
        });
      }
    }
    for (const section of this.registry.listSections()) {
      if (validated[section.domain] === undefined && section.defaultValue !== undefined) {
        validated[section.domain] = section.defaultValue;
      }
    }
    return validated;
  }

  private sectionEnvNames(section: ConfigSection): readonly string[] {
    const cached = this.envNamesBySection.get(section);
    if (cached !== undefined) return cached;
    const names: string[] = [];
    if (section.env !== undefined) collectEnvNames(section.env, names);
    this.envNamesBySection.set(section, names);
    return names;
  }

  private applySectionEnvBindings(effective: ResolvedConfig, reportErrors: boolean): void {
    const getEnv = (name: string): string | undefined => this.bootstrap.getEnv(name);
    for (const section of this.registry.listSections()) {
      if (section.env === undefined) continue;
      const base = effective[section.domain];
      const envValues = this.sectionEnvNames(section).map(getEnv);
      const resolved = this.envSectionResolutions.get(section);
      if (
        !reportErrors &&
        resolved !== undefined &&
        resolved.base === base &&
        sameEnvValues(resolved.envValues, envValues)
      ) {
        effective[section.domain] = resolved.value;
        continue;
      }
      try {
        const onDeprecatedEnv: OnDeprecatedEnv | undefined = reportErrors
          ? (oldName, newName) => {
              this.pushDiagnostic({
                domain: section.domain,
                severity: 'warning',
                message: `Environment variable ${oldName} is deprecated; use ${newName} instead.`,
              });
            }
          : undefined;
        const next = applySectionEnv(base, section.env, getEnv, onDeprecatedEnv);
        const value = this.registry.validate(section.domain, next);
        effective[section.domain] = value;
        this.envSectionResolutions.set(section, { base, envValues, value });
      } catch (error) {
        this.envSectionResolutions.delete(section);
        if (reportErrors) {
          this.pushDiagnostic({
            domain: section.domain,
            severity: 'warning',
            message: `Ignoring env overlay for '${section.domain}': ${describeUnknownError(error)}`,
          });
        }
      }
    }
  }

  private applyEnvOverlay(effective: ResolvedConfig, reportErrors = true): void {
    const getEnv = (name: string): string | undefined => this.bootstrap.getEnv(name);
    const validate = (domain: string, value: unknown): unknown =>
      this.registry.validate(domain, value);
    for (const overlay of this.registry.listEffectiveOverlays()) {
      try {
        overlay.apply(effective, getEnv, validate);
      } catch (error) {
        if (reportErrors) {
          this.pushDiagnostic({
            severity: 'warning',
            message: `Ignoring config environment overlay: ${describeUnknownError(error)}`,
          });
        }
      }
    }
  }

  private reapplyOverlays(): void {
    const before = this.effective;
    this.validated = this.buildValidated(this.raw);
    const next = { ...this.validated };
    this.applySectionEnvBindings(next, true);
    this.applyEnvOverlay(next);
    this.effective = next;
    this.commit('reload', [...new Set([...Object.keys(before), ...Object.keys(next)])]);
    this.emitDiagnosticsIfChanged();
  }

  private revalidateDomain(domain: string): void {
    const section = this.registry.getSection(domain);
    if (section === undefined) return;

    if (section.fromToml !== undefined) {
      const rawSnakeValue = this.rawSnake[camelToSnake(domain)];
      if (rawSnakeValue !== undefined) {
        this.raw[domain] = section.fromToml(rawSnakeValue);
      }
    }

    if (this.raw[domain] !== undefined) {
      try {
        const validatedValue = this.registry.validate(domain, this.raw[domain]);
        this.validated[domain] = validatedValue;
        this.effective[domain] = validatedValue;
      } catch {
        return;
      }
    } else if (section.defaultValue !== undefined && this.effective[domain] === undefined) {
      this.validated[domain] = section.defaultValue;
      this.effective[domain] = section.defaultValue;
    } else {
      return;
    }

    this.applyEnvOverlay(this.effective);
    if (section.env !== undefined) {
      const getEnv = (name: string): string | undefined => this.bootstrap.getEnv(name);
      try {
        const onDeprecatedEnv: OnDeprecatedEnv = (oldName, newName) => {
          this.pushDiagnostic({
            domain,
            severity: 'warning',
            message: `Environment variable ${oldName} is deprecated; use ${newName} instead.`,
          });
        };
        const next = applySectionEnv(this.effective[domain], section.env, getEnv, onDeprecatedEnv);
        this.effective[domain] = this.registry.validate(domain, next);
      } catch (error) {
        this.pushDiagnostic({
          domain,
          severity: 'warning',
          message: `Ignoring env overlay for '${domain}': ${describeUnknownError(error)}`,
        });
      }
    }
    this.commit('reload', [domain]);
    this.emitDiagnosticsIfChanged();
  }

  private devalidateDomain(domain: string): void {
    if (this.registry.getSection(domain) !== undefined) return;

    const snakeKey = camelToSnake(domain);
    const rawSnakeValue = this.rawSnake[snakeKey];
    if (rawSnakeValue === undefined) {
      delete this.raw[domain];
      delete this.validated[domain];
      delete this.effective[domain];
    } else {
      const raw = transformTomlData({ [snakeKey]: rawSnakeValue }, this.registry)[domain];
      this.raw[domain] = raw;
      this.validated[domain] = raw;
      this.effective[domain] = raw;
    }

    this.applyEnvOverlay(this.effective);
    this.commit('reload', [domain]);
  }

  private assertPersistable(): void {
    if (this.readError === undefined) return;
    throw new Error2(
      ErrorCodes.CONFIG_PERSIST_BLOCKED,
      `Refusing to persist config: ${this.bootstrap.configPath} could not be read; fix the file and reload before writing.`,
    );
  }

  private async persist(
    domain: string,
    rebase: (stagedRaw: ResolvedConfig, stagedRawSnake: ResolvedConfig) => void,
  ): Promise<void> {
    await this.persistDomains([domain], rebase);
  }

  private async persistDomains(
    domains: readonly string[],
    rebase: (stagedRaw: ResolvedConfig, stagedRawSnake: ResolvedConfig) => void,
    preserveUnknown = true,
    exactKeys?: Readonly<Record<string, readonly string[]>>,
    expectedValues?: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    this.assertPersistable();
    let onDisk: ResolvedConfig = {};
    try {
      const data = await this.documentStore.get<ResolvedConfig>(CONFIG_SCOPE, this.configKey);
      onDisk = data !== undefined && isPlainObject(data) ? data : {};
    } catch (error) {
      this.pushDiagnostic({ severity: 'error', message: this.describeReadError(error) });
      this.emitDiagnosticsIfChanged();
      this.log.warn('config persist aborted: re-read failed', {
        error: describeUnknownError(error),
      });
      this.readError = error;
      throw new Error2(
        ErrorCodes.CONFIG_PERSIST_BLOCKED,
        `Refusing to persist config: ${this.bootstrap.configPath} could not be read; fix the file and reload before writing.`,
        { cause: error },
      );
    }
    let onDiskText: string | undefined;
    try {
      onDiskText = await this.documentStore.getText(CONFIG_SCOPE, this.configKey);
    } catch {
      onDiskText = undefined;
    }
    const stagedRawSnake = cloneRecord(onDisk);
    const stagedRaw = transformTomlData(onDisk, this.registry);
    this.assertExpectedValues(stagedRaw, expectedValues);
    const previousSnake: ResolvedConfig = {};
    for (const domain of domains) {
      const snakeKey = camelToSnake(domain);
      previousSnake[snakeKey] = stagedRawSnake[snakeKey];
    }
    rebase(stagedRaw, stagedRawSnake);
    if (!preserveUnknown) {
      for (const domain of domains) {
        const snakeDomain = camelToSnake(domain);
        const keys = exactKeys?.[domain];
        const rawDomain = stagedRawSnake[snakeDomain];
        if (keys !== undefined && isPlainObject(rawDomain)) {
          for (const key of keys) delete rawDomain[key];
        } else {
          delete stagedRawSnake[snakeDomain];
        }
      }
    }
    for (const domain of domains) {
      applySectionToToml(stagedRawSnake, domain, stagedRaw[domain], this.registry);
    }
    const plannedText =
      onDiskText === undefined
        ? undefined
        : planConfigWriteback(
            onDiskText,
            domains.map((domain) => {
              const snakeKey = camelToSnake(domain);
              return {
                snakeKey,
                previousValue: previousSnake[snakeKey],
                nextValue: stagedRawSnake[snakeKey],
              };
            }),
            stagedRawSnake,
          );
    if (plannedText === undefined) {
      this.log.warn('config local writeback unavailable; falling back to full-file serialization', {
        domains: [...domains],
        reason: onDiskText === undefined ? 'missing_on_disk_text' : 'plan_or_verify_failed',
        hadComments: onDiskText?.includes('#') ?? false,
      });
      await this.documentStore.set(CONFIG_SCOPE, this.configKey, stagedRawSnake);
    } else if (plannedText !== onDiskText) {
      await this.documentStore.setText(CONFIG_SCOPE, this.configKey, plannedText);
    }
    this.rawSnake = stagedRawSnake;
    this.raw = stagedRaw;
    for (const domain of domains) this.sectionFallbacks.get(domain)?.onDidPersist(stagedRaw[domain]);
    this.diagnosticsList.length = 0;
    this.collectRawDiagnostics(stagedRawSnake);
  }
}
