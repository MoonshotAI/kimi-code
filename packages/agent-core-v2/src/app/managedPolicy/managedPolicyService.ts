import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';

import { join, normalize, relative } from 'pathe';
import { parse as parseToml } from 'smol-toml';
import { z } from 'zod';

import { Disposable } from '#/_base/di/lifecycle';
import { LifecycleScope } from '#/app/scopes';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { Emitter, type Event } from '#/_base/event';
import { TimeoutTimer } from '#/_base/utils/timer';
import { resolvePath } from '#/_base/utils/paths';
import { ILogService } from '#/_base/log/log';
import { Error2 } from '#/errors';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigRegistry, type ResolvedConfig } from '#/app/config/config';
import { deepMerge, describeUnknownError, isPlainObject } from '#/app/config/configPure';
import { cloneRecord, describeTomlSyntaxError, transformTomlData } from '#/app/config/toml';
import { PERMISSION_SECTION } from '#/agent/permissionRules/configSection';
import { PermissionRuleSchema } from '#/agent/permissionRules/permissionRuleSchema';
import { DEFAULT_PERMISSION_MODE_SECTION } from '#/agent/permissionMode/configSection';
import type { PermissionMode } from '#/agent/permissionPolicy/types';
import type { PermissionRule } from '#/agent/permissionRules/permissionRules';
import { HOOKS_SECTION } from '#/features/externalHooks/configSection';
import { type HookDefConfig, HooksConfigSchema } from '#/features/externalHooks/hookConfig';
import { watch } from '#/human/utils/watch';
import {
  isMcpServerConfig,
  McpServerConfigEntrySchema,
  type McpServerConfigEntry,
} from '#/mcpCore/config-override';

import { ManagedPolicyErrors } from './errors';
import { loadManagedPlugins } from './managedPlugins';
import {
  EMPTY_MANAGED_POLICY,
  MANAGED_INSTRUCTIONS_HEADER,
  MANAGED_INSTRUCTIONS_MAX_BYTES,
  IManagedPolicyOptions,
  IManagedPolicyService,
  type ManagedPluginDescriptor,
  type ManagedPolicy,
  type ManagedPolicyDiagnostic,
} from './managedPolicy';
import { parseManagedPolicy } from './policySchema';
import { IManagedPolicyTrustChecker } from './trust';

const RELOAD_DEBOUNCE_MS = 150;

const McpFileSchema = z.object({
  mcpServers: z.record(z.string(), McpServerConfigEntrySchema).optional(),
});

interface ManagedSnapshot
  extends Omit<IManagedPolicyService, '_serviceBrand' | 'ready' | 'onDidReload' | 'rootDir' | 'reload'> {
  readonly active: boolean;
}

const EMPTY_SNAPSHOT: ManagedSnapshot = {
  active: false,
  managedConfig: {},
  managedRawSnake: {},
  managedRules: [],
  policy: EMPTY_MANAGED_POLICY,
  managedHooks: [],
  instructions: '',
  mcpServers: {},
  managedPlugins: [],
  loadedFiles: [],
  skippedFiles: [],
  pinnedKeys: [],
  diagnostics: [],
};

export function resolveManagedRoot(platform: NodeJS.Platform): string {
  if (platform === 'darwin') return '/Library/Application Support/Kimi/Code';
  if (platform === 'win32') return normalize(join('C:\\Program Files', 'Kimi', 'Code'));
  return '/etc/kimi/code';
}

class DefaultManagedPolicyOptions implements IManagedPolicyOptions {
  declare readonly _serviceBrand: undefined;
}

function invalidManagedFile(path: string, reason: string, cause?: unknown): Error2 {
  return new Error2(
    ManagedPolicyErrors.codes.MANAGED_POLICY_INVALID,
    `Invalid managed policy file ${path}: ${reason}`,
    { cause, details: { path } },
  );
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as NodeJS.ErrnoException).code === 'ENOENT'
  );
}

function listFilesIfPresent(dir: string, extension: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch (error) {
    if (isMissing(error)) return [];
    throw invalidManagedFile(dir, describeUnknownError(error), error);
  }
  return entries
    .filter((name) => name.endsWith(extension))
    .toSorted()
    .map((name) => join(dir, name));
}

function collectPinnedKeys(value: unknown, prefix = ''): string[] {
  if (!isPlainObject(value)) return prefix.length > 0 ? [prefix] : [];
  const keys = Object.keys(value);
  if (keys.length === 0) return prefix.length > 0 ? [prefix] : [];
  return keys.flatMap((key) =>
    collectPinnedKeys(value[key], prefix.length === 0 ? key : `${prefix}.${key}`),
  );
}

function asUnknownArray(value: unknown): readonly unknown[] | undefined {
  return Array.isArray(value) ? (value as readonly unknown[]) : undefined;
}

function mergeManagedToml(base: ResolvedConfig, patch: ResolvedConfig): ResolvedConfig {
  const merged = deepMerge(base, patch);
  const baseHooks = asUnknownArray(base[HOOKS_SECTION]);
  const patchHooks = asUnknownArray(patch[HOOKS_SECTION]);
  if (baseHooks !== undefined && patchHooks !== undefined) {
    merged[HOOKS_SECTION] = [...baseHooks, ...patchHooks];
  }
  const basePermission = base[PERMISSION_SECTION];
  const patchPermission = patch[PERMISSION_SECTION];
  if (!isPlainObject(basePermission) || !isPlainObject(patchPermission)) return merged;
  const baseRules = asUnknownArray(basePermission['rules']);
  const patchRules = asUnknownArray(patchPermission['rules']);
  if (baseRules === undefined || patchRules === undefined) return merged;
  const mergedPermission = merged[PERMISSION_SECTION];
  merged[PERMISSION_SECTION] = {
    ...(isPlainObject(mergedPermission) ? mergedPermission : {}),
    rules: [...baseRules, ...patchRules],
  };
  return merged;
}

export class ManagedPolicyService extends Disposable implements IManagedPolicyService {
  declare readonly _serviceBrand: undefined;

  private readonly _onDidReload = this._register(new Emitter<void>());
  readonly onDidReload: Event<void> = this._onDidReload.event;
  readonly ready: Promise<void>;
  readonly rootDir: string;

  private snapshot: ManagedSnapshot = EMPTY_SNAPSHOT;
  private readonly reloadTimer = this._register(new TimeoutTimer());

  constructor(
    @IBootstrapService bootstrap: IBootstrapService,
    @IConfigRegistry private readonly registry: IConfigRegistry,
    @IManagedPolicyTrustChecker private readonly trust: IManagedPolicyTrustChecker,
    @ILogService private readonly log: ILogService,
    @IManagedPolicyOptions options: IManagedPolicyOptions,
  ) {
    super();
    this.rootDir = options.rootDir ?? resolveManagedRoot(bootstrap.platform);
    this.applySnapshot(this.loadSnapshot());
    this.ready = Promise.resolve();
    if (!existsSync(this.rootDir)) return;
    const handle = watch(this.rootDir, { recursive: true, depth: 8 });
    this._register(handle);
    this._register(
      handle.onDidChange(() => {
        this.reloadTimer.cancelAndSet(() => {
          void this.reload().catch(() => undefined);
        }, RELOAD_DEBOUNCE_MS);
      }),
    );
  }

  get active(): boolean {
    return this.snapshot.active;
  }

  get managedConfig(): ResolvedConfig {
    return this.snapshot.managedConfig;
  }

  get managedRawSnake(): ResolvedConfig {
    return this.snapshot.managedRawSnake;
  }

  get managedRules(): readonly PermissionRule[] {
    return this.snapshot.managedRules;
  }

  get policy(): ManagedPolicy {
    return this.snapshot.policy;
  }

  get managedHooks(): readonly HookDefConfig[] {
    return this.snapshot.managedHooks;
  }

  get instructions(): string {
    return this.snapshot.instructions;
  }

  get mcpPath(): string | undefined {
    return this.snapshot.mcpPath;
  }

  get mcpServers(): Readonly<Record<string, McpServerConfigEntry>> {
    return this.snapshot.mcpServers;
  }

  get pluginsDir(): string | undefined {
    return this.snapshot.pluginsDir;
  }

  get managedPlugins(): readonly ManagedPluginDescriptor[] {
    return this.snapshot.managedPlugins;
  }

  get loadedFiles(): readonly string[] {
    return this.snapshot.loadedFiles;
  }

  get skippedFiles(): readonly string[] {
    return this.snapshot.skippedFiles;
  }

  get pinnedKeys(): readonly string[] {
    return this.snapshot.pinnedKeys;
  }

  get diagnostics(): readonly ManagedPolicyDiagnostic[] {
    return this.snapshot.diagnostics;
  }

  async reload(): Promise<void> {
    try {
      this.applySnapshot(this.loadSnapshot());
    } catch (error) {
      this.log.error('managed policy reload failed; keeping last valid snapshot', {
        error: describeUnknownError(error),
      });
      throw error;
    }
    this._onDidReload.fire();
  }

  private applySnapshot(snapshot: ManagedSnapshot): void {
    this.snapshot = snapshot;
    for (const diagnostic of snapshot.diagnostics) {
      this.log.warn(diagnostic.message, { path: diagnostic.path });
    }
  }

  private loadSnapshot(): ManagedSnapshot {
    let rootExists = false;
    try {
      rootExists = lstatSync(this.rootDir, { throwIfNoEntry: false }) !== undefined;
    } catch (error) {
      throw invalidManagedFile(this.rootDir, describeUnknownError(error), error);
    }
    if (!rootExists) return EMPTY_SNAPSHOT;

    const rootViolations = this.trust.checkPaths([this.rootDir]);
    const rootReason = rootViolations.get(this.rootDir);
    const diagnostics: ManagedPolicyDiagnostic[] = [];
    if (rootReason !== undefined) {
      diagnostics.push({
        severity: 'warning',
        path: this.rootDir,
        message: `Skipping untrusted managed directory ${this.rootDir}: ${rootReason}`,
      });
      return { ...EMPTY_SNAPSHOT, skippedFiles: [this.rootDir], diagnostics };
    }

    const fragmentFiles = this.trustedDirFiles('config.d', '.toml', diagnostics);
    const ruleFiles = this.trustedDirFiles('rules', '.md', diagnostics);
    const mainConfig = join(this.rootDir, 'config.toml');
    const policyFile = join(this.rootDir, 'policy.toml');
    const mainInstructions = join(this.rootDir, 'AGENTS.md');
    const mcpFile = join(this.rootDir, 'mcp.json');
    const candidates = [mainConfig, ...fragmentFiles, policyFile, mainInstructions, ...ruleFiles, mcpFile]
      .filter((path) => existsSync(path));

    const violations = this.trust.checkPaths(candidates);
    const trustedFiles: string[] = [];
    const skippedFiles: string[] = [];
    for (const path of candidates) {
      const reason = violations.get(path);
      if (reason === undefined) {
        trustedFiles.push(path);
        continue;
      }
      skippedFiles.push(path);
      diagnostics.push({
        severity: 'warning',
        path,
        message: `Skipping untrusted managed file ${path}: ${reason}`,
      });
    }

    const trusted = new Set(trustedFiles);
    const loadedFiles: string[] = [];
    let mergedToml: ResolvedConfig = {};
    for (const path of [mainConfig, ...fragmentFiles]) {
      if (!trusted.has(path)) continue;
      const data = this.readToml(path);
      mergedToml = mergeManagedToml(mergedToml, data);
      loadedFiles.push(path);
    }

    const transformed = transformTomlData(mergedToml, this.registry);
    const managedHooks = this.validateDomain(HOOKS_SECTION, transformed[HOOKS_SECTION], mainConfig, () =>
      HooksConfigSchema.parse(transformed[HOOKS_SECTION] ?? []),
    ) as readonly HookDefConfig[];
    delete transformed[HOOKS_SECTION];

    const permission = transformed[PERMISSION_SECTION];
    let managedRules: readonly PermissionRule[] = [];
    if (isPlainObject(permission) && Array.isArray(permission['rules'])) {
      managedRules = permission['rules'].map((rule) => {
        const parsed = this.validateDomain(
          PERMISSION_SECTION,
          rule,
          mainConfig,
          () => PermissionRuleSchema.parse(rule),
        );
        return { ...parsed, scope: 'managed' as const };
      });
      const rest = { ...permission };
      delete rest['rules'];
      transformed[PERMISSION_SECTION] = rest;
    }

    const managedConfig: ResolvedConfig = {};
    for (const [domain, value] of Object.entries(transformed)) {
      managedConfig[domain] = this.validateDomain(domain, value, mainConfig, () =>
        this.registry.validate(domain, value),
      );
    }

    let policy: ManagedPolicy = EMPTY_MANAGED_POLICY;
    if (trusted.has(policyFile)) {
      const data = this.readToml(policyFile);
      try {
        const parsed = parseManagedPolicy(data);
        policy = parsed.policy;
        if (parsed.unknownKeys.length > 0) {
          diagnostics.push({
            severity: 'warning',
            path: policyFile,
            message: `Ignoring unknown keys in managed policy file ${policyFile}: ${parsed.unknownKeys.join(', ')}`,
          });
        }
      } catch (error) {
        throw invalidManagedFile(policyFile, describeUnknownError(error), error);
      }
      loadedFiles.push(policyFile);
    }

    const pinnedMode = managedConfig[DEFAULT_PERMISSION_MODE_SECTION];
    const allowedModes = policy.permission.allowedModes;
    if (
      typeof pinnedMode === 'string' &&
      allowedModes !== undefined &&
      !allowedModes.includes(pinnedMode as PermissionMode)
    ) {
      diagnostics.push({
        severity: 'warning',
        path: policyFile,
        message: `Managed default_permission_mode "${pinnedMode}" conflicts with policy.toml allowed_modes [${allowedModes.join(', ')}]; using "${allowedModes[0] ?? 'manual'}".`,
      });
    }

    let mcpPath: string | undefined;
    let mcpServers: Readonly<Record<string, McpServerConfigEntry>> = {};
    if (trusted.has(mcpFile)) {
      const text = this.readText(mcpFile);
      try {
        const data: unknown = text.trim().length === 0 ? {} : JSON.parse(text);
        if (!isPlainObject(data)) throw new Error('expected a JSON object');
        const parsed = McpFileSchema.parse(data);
        mcpServers = Object.fromEntries(
          Object.entries(parsed.mcpServers ?? {}).map(([name, entry]) => [
            name,
            isMcpServerConfig(entry) && entry.transport === 'stdio' && entry.cwd !== undefined
              ? { ...entry, cwd: resolvePath(this.rootDir, entry.cwd) }
              : entry,
          ]),
        );
      } catch (error) {
        throw invalidManagedFile(mcpFile, describeUnknownError(error), error);
      }
      mcpPath = mcpFile;
      loadedFiles.push(mcpFile);
    }

    const managedPluginsResult = loadManagedPlugins({
      rootDir: this.rootDir,
      policy: policy.plugins,
      trust: this.trust,
      diagnostics,
    });
    loadedFiles.push(...managedPluginsResult.loadedFiles);
    skippedFiles.push(...managedPluginsResult.skippedFiles);

    const instructionParts: string[] = [];
    for (const path of [mainInstructions, ...ruleFiles]) {
      if (!trusted.has(path)) continue;
      const text = this.readText(path).trim();
      loadedFiles.push(path);
      if (text.length === 0) continue;
      const label = relative(this.rootDir, path).replaceAll('\\', '/');
      instructionParts.push(`## ${label}\n\n${text}`);
    }
    for (const plugin of [...managedPluginsResult.plugins].toSorted((a, b) =>
      a.id.localeCompare(b.id),
    )) {
      if (plugin.systemPrompt === undefined) continue;
      instructionParts.push(`## plugins/${plugin.id}\n\n${plugin.systemPrompt}`);
    }
    const instructions =
      instructionParts.length === 0
        ? ''
        : `${MANAGED_INSTRUCTIONS_HEADER}\n\n${instructionParts.join('\n\n')}`;
    const instructionBytes = Buffer.byteLength(instructions, 'utf8');
    if (instructionBytes > MANAGED_INSTRUCTIONS_MAX_BYTES) {
      throw invalidManagedFile(
        mainInstructions,
        `managed instructions total ${instructionBytes} bytes exceeds the ${MANAGED_INSTRUCTIONS_MAX_BYTES} byte limit`,
      );
    }

    return {
      active: loadedFiles.length > 0 || diagnostics.length > 0,
      managedConfig,
      managedRawSnake: cloneRecord(mergedToml),
      managedRules,
      policy,
      managedHooks,
      instructions,
      mcpPath,
      mcpServers,
      pluginsDir: managedPluginsResult.pluginsDir,
      managedPlugins: managedPluginsResult.plugins,
      loadedFiles,
      skippedFiles,
      pinnedKeys: collectPinnedKeys(managedConfig),
      diagnostics,
    };
  }

  private trustedDirFiles(
    name: string,
    extension: string,
    diagnostics: ManagedPolicyDiagnostic[],
  ): string[] {
    const dir = join(this.rootDir, name);
    if (!existsSync(dir)) return [];
    const reason = this.trust.checkPaths([dir]).get(dir);
    if (reason !== undefined) {
      diagnostics.push({
        severity: 'warning',
        path: dir,
        message: `Skipping untrusted managed directory ${dir}: ${reason}`,
      });
      return [];
    }
    return listFilesIfPresent(dir, extension);
  }

  private readText(path: string): string {
    try {
      return readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
    } catch (error) {
      throw invalidManagedFile(path, describeUnknownError(error), error);
    }
  }

  private readToml(path: string): ResolvedConfig {
    const text = this.readText(path);
    try {
      const data: unknown = text.trim().length === 0 ? {} : parseToml(text);
      if (!isPlainObject(data)) throw new Error('expected a TOML table');
      return data;
    } catch (error) {
      throw invalidManagedFile(path, describeTomlSyntaxError(error), error);
    }
  }

  private validateDomain<T>(
    domain: string,
    value: unknown,
    path: string,
    validate: () => T,
  ): T {
    try {
      return validate();
    } catch (error) {
      throw invalidManagedFile(path, `section '${domain}': ${describeUnknownError(error)}`, error);
    }
  }
}

registerScopedService(
  LifecycleScope.App,
  IManagedPolicyOptions,
  DefaultManagedPolicyOptions,
  ScopeActivation.OnScopeCreated,
  'managedPolicy',
);

registerScopedService(
  LifecycleScope.App,
  IManagedPolicyService,
  ManagedPolicyService,
  ScopeActivation.OnScopeCreated,
  'managedPolicy',
);
