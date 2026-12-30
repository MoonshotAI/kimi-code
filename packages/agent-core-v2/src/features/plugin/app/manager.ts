import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, watch, type FSWatcher } from 'node:fs';
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { gt, valid } from 'semver';

import { parseBooleanEnv } from '#/_base/utils/env';
import { ManagedPolicyErrors } from '#/app/managedPolicy/errors';
import {
  blockedErrorMessage,
  isPluginAllowedByPolicy,
  type ManagedPluginDescriptor,
  type ManagedPluginsPolicy,
} from '#/app/managedPolicy/managedPolicy';
import type { HookDefConfig } from '#/features/externalHooks/hookConfig';
import type { HookDef } from '#/features/externalHooks/internal/types';
import { discoverFileSkills } from '#/features/skill/catalog/fileSkillDiscovery';
import type { SkillDiscoveryResult } from '#/features/skill/catalog/skillDiscovery';
import type { SkillRoot } from '#/features/skill/catalog/types';
import { BugIndicatingError, Error2, ErrorCodes, PluginErrors } from '#/errors';
import type { McpServerConfig } from '#/mcpCore/config-schema';
import { parseAgentFileText } from '#/project/projectAgentProfileLoader/internal/agentFile';

import {
  assertValidZipBuffer,
  downloadZip,
  extractZip,
  hasZipMagicBytes,
  looksLikeHtmlPayload,
  packPluginDirectoryToZip,
} from './archive';
import { PluginAvailabilityStore } from './availability';
import { loadPluginCommand } from './commands';
import { UI_PLUGINS_FLAG_ENV } from './flag';
import {
  checkoutGitSource,
  deriveSshFallbackRepoUrl,
  resolveRemoteGitBranchSha,
} from './git-resolver';
import { resolveGithubCommitSha, resolveGithubSource } from './github-resolver';
import { parseManifest, type ParsedManifestResult } from './manifest';
import type { PluginClient } from './marketplace';
import { PluginPackageCache } from './packageCache';
import {
  ensurePluginBackendRunnerScriptSync,
  KIMI_PLUGIN_BACKEND_ENTRY_ENV,
  KIMI_PLUGIN_BACKEND_MODULE_ENV,
  KIMI_PLUGIN_BACKEND_RUNNER_STANDALONE_ENV,
  resolvePluginBackendRunnerScriptPath,
} from './pluginBackendRunnerScript';
import {
  isBareGitRepoCandidateUrl,
  resolveInstallSource,
  type ResolvedSource,
} from './source';
import { readInstalled, writeInstalled, type InstalledRecord } from './store';
import { discoverSubdirectoryPlugins } from './subpath';
import {
  type ExportedPluginPackage,
  type PluginAgentRoot,
  type PluginBackendConfig,
  type PluginBackendInfo,
  type PluginBackendRuntimeEntry,
  normalizePluginId,
  type EnabledPluginSessionStart,
  type EnabledPluginSystemPrompt,
  type PluginCapabilities,
  type PluginCapabilityState,
  type PluginCommandDef,
  type PluginGitMetadata,
  type PluginGithubMetadata,
  type PluginInfo,
  type PluginInterface,
  type PluginLocaleEntry,
  type PluginManifest,
  type PluginMcpServerEntry,
  type PluginMcpServerInfo,
  type PluginOrigin,
  type PluginSkillInfo,
  type PluginStaticAgentInfo,
  type PluginRecord,
  type PluginSource,
  type PluginSummary,
  type PluginUpdateStatus,
  type PluginUpdateTarget,
  type ReloadSummary,
} from './types';
import {
  isPluginApiVersionSupported,
  type PluginTrustLevel,
  type PluginUiManifest,
} from './uiContract';
import { resolvePluginDataDirPath } from './uiGovernance';

export interface PluginManagerOptions {
  readonly kimiHomeDir: string;
  readonly client?: PluginClient;
  readonly platform?: NodeJS.Platform;
  readonly availability?: PluginAvailabilityStore;
  readonly discoverSkills?: (roots: readonly SkillRoot[]) => Promise<SkillDiscoveryResult>;
  readonly managedPlugins?: () => readonly ManagedPluginDescriptor[];
  readonly pluginsPolicy?: () => ManagedPluginsPolicy;
  readonly bundledNodePath?: () => string | undefined;
  readonly isLocalProcessTrusted?: (
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    trustLevel: PluginTrustLevel,
  ) => boolean;
  readonly isUiPluginsEnabled?: () => boolean;
  readonly onAutoReloadPlugin?: (pluginId: string) => Promise<void>;
  readonly watchDebounceMs?: number;
  readonly watchFs?: typeof watch;
}

export interface PluginInstallOptions {
  readonly requireHealthy?: boolean;
  readonly updateTarget?: PluginUpdateTarget;
  readonly expectedSha256?: string;
  readonly expectedPluginId?: string;
  readonly origin?: PluginOrigin;
  readonly catalogId?: string;
  readonly marketplaceSource?: string;
  readonly migrateFrom?: string;
  readonly requiredSkill?: string;
  readonly fetchImpl?: typeof fetch;
  readonly onConflict?: 'replace' | 'reject' | 'reject-custom';
}

export interface PluginInspectionOptions {
  readonly expectedSha256?: string;
  readonly expectedPluginId?: string;
  readonly expectedVersion?: string;
  readonly locale?: string;
  readonly fetchImpl?: typeof fetch;
}

interface ManagedPluginCopy {
  readonly root: string;
  readonly previousRoot?: string;
}

interface RequiredPluginSkill {
  readonly pluginId: string;
  readonly name: string;
}

export interface PluginInstallReloadResult {
  readonly record: PluginRecord;
  readonly summary: ReloadSummary;
}

type PluginInspection = Pick<
  PluginRecord,
  'id' | 'capabilities' | 'manifest' | 'interfaceLocales' | 'skills' | 'staticAgents'
>;

const INSPECTION_CACHE_LIMIT = 20;
export const UI_PLUGIN_WATCH_DEBOUNCE_MS = 350;
const WATCHED_UI_ASSET_EXT_RE = /\.(?:[mc]?js|css|html|json|svg|png|webp|jpe?g|gif)$/i;

interface ActivePluginUiWatcher {
  readonly pluginId: string;
  readonly rootDir: string;
  readonly watchers: FSWatcher[];
  readonly watchedDirs: Set<string>;
  usesRecursiveWatch: boolean;
  lastDigest: string | undefined;
  debounceTimer: ReturnType<typeof setTimeout> | undefined;
  reloading: boolean;
  pendingRecheck: boolean;
  closed: boolean;
}

export class PluginManager {
  private readonly kimiHomeDir: string;
  private readonly client: PluginClient;
  private readonly platform: NodeJS.Platform;
  private readonly availability: PluginAvailabilityStore;
  private readonly discoverSkills: (roots: readonly SkillRoot[]) => Promise<SkillDiscoveryResult>;
  private readonly managedPlugins: () => readonly ManagedPluginDescriptor[];
  private readonly pluginsPolicy: () => ManagedPluginsPolicy;
  private readonly bundledNodePath: () => string | undefined;
  private readonly isLocalProcessTrusted: (
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    trustLevel: PluginTrustLevel,
  ) => boolean;
  private readonly isUiPluginsEnabled: () => boolean;
  private readonly onAutoReloadPlugin: ((pluginId: string) => Promise<void>) | undefined;
  private readonly watchDebounceMs: number;
  private readonly watchFs: typeof watch;
  private readonly packages: PluginPackageCache;
  private readonly inspections = new Map<string, PluginInspection>();
  private readonly inspectionLoads = new Map<string, Promise<PluginInspection>>();
  private readonly uiWatchers = new Map<string, ActivePluginUiWatcher>();
  private readonly pendingWatchFlushes = new Set<Promise<void>>();
  private disposed = false;
  private userRecords = new Map<string, PluginRecord>();
  private managedRecords = new Map<string, PluginRecord>();

  constructor(options: PluginManagerOptions) {
    this.kimiHomeDir = options.kimiHomeDir;
    this.client = options.client ?? 'cli';
    this.platform = options.platform ?? process.platform;
    this.availability = options.availability ?? new PluginAvailabilityStore(options.kimiHomeDir);
    this.discoverSkills = options.discoverSkills ?? discoverFileSkills;
    this.managedPlugins = options.managedPlugins ?? (() => []);
    this.pluginsPolicy = options.pluginsPolicy ?? (() => ({}));
    this.bundledNodePath =
      options.bundledNodePath ?? (() => process.env['KIMI_BUNDLED_NODE_PATH']);
    this.isLocalProcessTrusted = options.isLocalProcessTrusted ?? (() => true);
    this.isUiPluginsEnabled =
      options.isUiPluginsEnabled ??
      (() => parseBooleanEnv(process.env[UI_PLUGINS_FLAG_ENV]) === true);
    this.onAutoReloadPlugin = options.onAutoReloadPlugin;
    this.watchDebounceMs = options.watchDebounceMs ?? UI_PLUGIN_WATCH_DEBOUNCE_MS;
    this.watchFs = options.watchFs ?? watch;
    this.packages = new PluginPackageCache(options.kimiHomeDir);
  }

  dispose(): void {
    this.disposed = true;
    this.closeAllPluginWatchers();
  }

  async load(): Promise<void> {
    await this.availability.refresh();
    const [file, managed] = await Promise.all([
      readInstalled(this.kimiHomeDir),
      this.loadManagedRecords(),
    ]);
    const next = new Map<string, PluginRecord>();
    for (const entry of file.plugins) {
      next.set(entry.id, await this.materialize(entry));
    }
    this.userRecords = next;
    this.managedRecords = managed;
    await this.syncUiPluginWatchers();
  }

  private recordAvailable(record: PluginRecord): boolean {
    return this.availability.supports(record, this.client, this.platform);
  }

  private recordAllowed(record: PluginRecord): boolean {
    return isPluginAllowedByPolicy(this.pluginsPolicy(), record.id, record.managed === true);
  }

  private requireAvailable(record: PluginRecord): void {
    if (!this.recordAvailable(record)) throw pluginNotFound(record.id);
  }

  private assertMutablePlugin(id: string): void {
    const key = normalizePluginId(id);
    if (this.managedPlugins().some((descriptor) => descriptor.id === key)) {
      throw new Error2(
        ManagedPolicyErrors.codes.MANAGED_POLICY_BLOCKED,
        blockedErrorMessage(`plugin "${key}" is managed by your organization`),
        { details: { id: key } },
      );
    }
    if (!isPluginAllowedByPolicy(this.pluginsPolicy(), key, false)) {
      throw new Error2(
        ManagedPolicyErrors.codes.MANAGED_POLICY_BLOCKED,
        blockedErrorMessage(`plugin "${key}" is not allowed`),
        { details: { id: key } },
      );
    }
  }

  private activeRecords(): Map<string, PluginRecord> {
    const merged = new Map<string, PluginRecord>();
    for (const [id, record] of this.managedRecords) {
      if (this.recordAllowed(record) && this.recordAvailable(record)) merged.set(id, record);
    }
    for (const [id, record] of this.userRecords) {
      if (merged.has(id)) continue;
      if (!this.recordAllowed(record) || !this.recordAvailable(record)) continue;
      merged.set(id, record);
    }
    return merged;
  }

  private async loadManagedRecords(): Promise<Map<string, PluginRecord>> {
    const next = new Map<string, PluginRecord>();
    for (const descriptor of this.managedPlugins()) {
      const parsed = await parseManifest(descriptor.root);
      if (parsed.manifest === undefined || parsed.diagnostics.some((d) => d.severity === 'error')) {
        const message =
          parsed.diagnostics.find((d) => d.severity === 'error')?.message ?? 'no manifest';
        throw new Error2(
          ManagedPolicyErrors.codes.MANAGED_POLICY_INVALID,
          `Invalid managed plugin at ${descriptor.root}: ${message}`,
          { details: { path: descriptor.manifestPath } },
        );
      }
      const stats = await stat(descriptor.manifestPath).catch(() => undefined);
      const record = await recordFrom({
        id: descriptor.id,
        root: descriptor.root,
        enabled: true,
        installedAt: stats?.mtime.toISOString() ?? new Date(0).toISOString(),
        source: 'local-path',
        origin: 'custom',
        managed: true,
        parsed,
        discoverSkills: this.discoverSkills,
      });
      next.set(record.id, record);
    }
    return next;
  }

  list(): readonly PluginRecord[] {
    return [...this.activeRecords().values()].toSorted((a, b) => a.id.localeCompare(b.id));
  }

  get(id: string): PluginRecord | undefined {
    return this.activeRecords().get(normalizePluginId(id));
  }

  async install(source: string, options: PluginInstallOptions = {}): Promise<PluginRecord> {
    return this.installInternal(source, options, false);
  }

  async installAndReload(
    source: string,
    options: PluginInstallOptions = {},
  ): Promise<PluginInstallReloadResult> {
    return this.installInternal(source, options, true);
  }

  private async installInternal(
    source: string,
    options: PluginInstallOptions,
    reloadAfterInstall: false,
  ): Promise<PluginRecord>;
  private async installInternal(
    source: string,
    options: PluginInstallOptions,
    reloadAfterInstall: true,
  ): Promise<PluginInstallReloadResult>;
  private async installInternal(
    source: string,
    options: PluginInstallOptions,
    reloadAfterInstall: boolean,
  ): Promise<PluginRecord | PluginInstallReloadResult> {
    const { updateTarget } = options;
    const resolved = updateTarget === undefined
      ? resolveInstallSource(source)
      : this.requirePluginUpdateSource(updateTarget.id, source).resolved;
    const migrateFrom =
      options.migrateFrom === undefined ? undefined : normalizePluginId(options.migrateFrom);
    if (migrateFrom !== undefined) this.assertMutablePlugin(migrateFrom);
    const legacy = migrateFrom === undefined ? undefined : this.userRecords.get(migrateFrom);
    if (options.expectedSha256 !== undefined && resolved.kind !== 'zip-url') {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        'Marketplace plugin installation requires an HTTP(S) ZIP source',
        { details: { source } },
      );
    }

    const cleanupDirs: string[] = [];
    let managedCopy: ManagedPluginCopy | undefined;
    const previousRecords = this.userRecords;
    let persisted = false;

    try {
      const acquired = await this.acquirePluginSource(resolved, source, options, cleanupDirs);
      const { sourceRoot, originalSource, sourceType, github, git } = acquired;

      const parsed = await parseManifest(sourceRoot);
      if (parsed.manifest === undefined) {
        const msg = await formatMissingOrInvalidManifestReason({
          parsed,
          sourceRoot,
          originalSource,
          sourceType,
          github,
          git,
        });
        throw new Error2(
          ErrorCodes.PLUGIN_LOAD_FAILED,
          sourceType === 'local-path'
            ? `Cannot install plugin at ${sourceRoot}: ${msg}`
            : `Cannot install plugin from ${originalSource}: ${msg}`,
          { details: { sourceType } },
        );
      }
      const manifestId = parsed.manifest.id ?? parsed.manifest.name;
      this.assertExpectedManifestId(manifestId, options.expectedPluginId);
      if (updateTarget !== undefined) {
        this.assertExpectedManifestId(manifestId, updateTarget.id);
        const { current } = this.requirePluginUpdateSource(updateTarget.id, originalSource);
        if (
          current.source !== sourceType ||
          parsed.manifest.version !== updateTarget.version ||
          !isNewerPluginVersion(current, parsed.manifest.version)
        ) {
          throw new Error2(
            ErrorCodes.VALIDATION_FAILED,
            `Update for plugin "${current.id}" to ${updateTarget.version} is no longer available`,
            {
              details: {
                pluginId: current.id,
                expectedVersion: updateTarget.version,
                actualVersion: parsed.manifest.version,
              },
            },
          );
        }
      }

      const id = normalizePluginId(manifestId);
      if (migrateFrom === id) {
        throw new Error2(
          ErrorCodes.VALIDATION_FAILED,
          `Plugin migration source and target must differ (both are "${id}")`,
          { details: { migrateFrom, pluginId: id } },
        );
      }
      this.assertMutablePlugin(id);
      const existing = this.userRecords.get(id);
      const rejectConflict =
        options.onConflict === 'reject' ||
        (options.onConflict === 'reject-custom' &&
          existing !== undefined &&
          (existing.origin === 'custom' ||
            (existing.origin === 'unknown' && existing.source === 'local-path')));
      if (existing !== undefined && rejectConflict) {
        throw new Error2(
          PluginErrors.codes.PLUGIN_ALREADY_INSTALLED,
          `Plugin "${id}" is already installed`,
          {
            details: {
              pluginId: id,
              displayName:
                existing.manifest?.displayName ??
                existing.manifest?.interface?.displayName ??
                existing.id,
              incomingDisplayName:
                parsed.manifest.displayName ??
                parsed.manifest.interface?.displayName ??
                id,
              incomingVersion: parsed.manifest.version,
            },
          },
        );
      }
      this.closePluginWatcher(id);
      if (migrateFrom !== undefined) {
        this.closePluginWatcher(migrateFrom);
      }
      managedCopy = await copyPluginToManagedRoot(this.kimiHomeDir, id, sourceRoot);
      const normalizedRoot = managedCopy.root;
      const managedParsed = await parseManifest(normalizedRoot);
      const effectiveOrigin = options.origin ?? legacy?.origin ?? 'custom';
      const now = nextPluginUpdatedAt(existing?.updatedAt ?? existing?.installedAt);
      const installedContentHash =
        sourceType !== 'local-path' || effectiveOrigin === 'marketplace'
          ? await computePluginDirectoryDigest(normalizedRoot)
          : undefined;
      const record = await recordFrom({
        id,
        root: normalizedRoot,
        enabled: existing?.enabled ?? legacy?.enabled ?? true,
        installedAt: existing?.installedAt ?? legacy?.installedAt ?? now,
        updatedAt: now,
        installedContentHash,
        locallyModified: false,
        originalSource,
        source: sourceType,
        origin: effectiveOrigin,
        catalogId: options.catalogId,
        marketplaceSource: options.marketplaceSource ?? existing?.marketplaceSource ?? legacy?.marketplaceSource,
        capabilities: existing?.capabilities ?? legacy?.capabilities,
        github,
        git,
        parsed: managedParsed,
        requiredSkill: options.requiredSkill,
        discoverSkills: this.discoverSkills,
      });
      const next = new Map(this.userRecords);
      if (migrateFrom !== undefined) next.delete(migrateFrom);
      next.set(id, record);
      await this.persist(next);
      this.userRecords = next;
      persisted = true;
      let result: PluginRecord | PluginInstallReloadResult = record;
      if (reloadAfterInstall) {
        const requiredSkill =
          options.requiredSkill === undefined
            ? undefined
            : { pluginId: id, name: options.requiredSkill };
        const summary = await this.reload(requiredSkill);
        const targetErrors = summary.errors.filter((entry) => entry.id === id);
        if (targetErrors.length > 0) {
          throw new Error2(
            ErrorCodes.PLUGIN_LOAD_FAILED,
            `Plugin "${id}" failed to reload after installation: ${targetErrors.map((entry) => `${entry.id}: ${entry.message}`).join('; ')}`,
            { details: { pluginId: id, errors: targetErrors } },
          );
        }
        const installedRecord = this.userRecords.get(id);
        if (installedRecord === undefined) {
          throw new Error2(
            ErrorCodes.PLUGIN_LOAD_FAILED,
            `Plugin "${id}" is missing after installation reload`,
            { details: { pluginId: id, errors: summary.errors } },
          );
        }
        if (
          (options.requireHealthy || options.requiredSkill !== undefined) &&
          (installedRecord.state !== 'ok' || installedRecord.manifest === undefined)
        ) {
          throw new Error2(
            ErrorCodes.PLUGIN_LOAD_FAILED,
            `Plugin "${id}" is not healthy after installation reload`,
            { details: { pluginId: id, diagnostics: installedRecord.diagnostics } },
          );
        }
        result = { record: installedRecord, summary };
      }
      if (managedCopy.previousRoot !== undefined) {
        await rm(managedCopy.previousRoot, { recursive: true, force: true }).catch(() => undefined);
      }
      managedCopy = undefined;
      await removeUnusedManagedCopies(normalizedRoot, id);
      await this.syncUiPluginWatchers();
      return result;
    } catch (error) {
      const restorationErrors: unknown[] = [];
      if (persisted) {
        try {
          await this.persist(previousRecords);
        } catch (restoreError) {
          restorationErrors.push(restoreError);
        }
        this.userRecords = previousRecords;
      }
      if (managedCopy !== undefined) {
        try {
          await rollbackManagedPluginCopy(managedCopy);
        } catch (rollbackError) {
          restorationErrors.push(rollbackError);
        }
      }
      if (restorationErrors.length > 0) {
        const message =
          'Plugin installation failed and the previous plugin state could not be fully restored';
        throw new Error2(ErrorCodes.PLUGIN_LOAD_FAILED, message, {
          cause: new AggregateError([error, ...restorationErrors], message, { cause: error }),
        });
      }
      throw error;
    } finally {
      for (const dir of cleanupDirs) {
        await rm(dir, { recursive: true, force: true });
      }
    }
  }

  private requireMutableUserRecord(id: string): { key: string; current: PluginRecord } {
    const key = normalizePluginId(id);
    this.assertMutablePlugin(key);
    const current = this.userRecords.get(key);
    if (current === undefined) throw pluginNotFound(id);
    this.requireAvailable(current);
    return { key, current };
  }

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    const { key, current } = this.requireMutableUserRecord(id);
    if (!enabled) {
      this.closePluginWatcher(key);
    }
    if (current.enabled === enabled) return;
    const next = new Map(this.userRecords);
    next.set(key, {
      ...current,
      enabled,
      updatedAt: nextPluginUpdatedAt(current.updatedAt ?? current.installedAt),
    });
    await this.persist(next);
    this.userRecords = next;
    await this.syncUiPluginWatchers();
  }

  async setMcpServerEnabled(id: string, server: string, enabled: boolean): Promise<void> {
    const { key, current } = this.requireMutableUserRecord(id);
    if (current.manifest?.mcpServers?.[server] === undefined) {
      throw new Error2(
        ErrorCodes.MCP_SERVER_NOT_FOUND,
        `Plugin "${id}" does not declare MCP server "${server}"`,
        { details: { id, server } },
      );
    }
    const currentMcpServers = current.capabilities?.mcpServers ?? {};
    const nextCapabilities: PluginCapabilityState = {
      ...current.capabilities,
      mcpServers: {
        ...currentMcpServers,
        [server]: { enabled },
      },
    };
    const next = new Map(this.userRecords);
    next.set(key, {
      ...current,
      capabilities: nextCapabilities,
      updatedAt: nextPluginUpdatedAt(current.updatedAt ?? current.installedAt),
    });
    await this.persist(next);
    this.userRecords = next;
  }

  async reloadInstalled(
    id: string,
    restoreIfBroken = false,
  ): Promise<PluginInstallReloadResult & { restored?: boolean }> {
    const { key, current } = this.requireMutableUserRecord(id);
    if (
      restoreIfBroken && current.state === 'error' && current.originalSource &&
      current.origin !== 'marketplace' && current.catalogId === undefined
    ) {
      const result = await this.installAndReload(current.originalSource, {
        expectedPluginId: key,
        origin: current.origin,
        requireHealthy: true,
      });
      return { ...result, restored: true };
    }
    const managedParsed = await parseManifest(current.root);
    if (managedParsed.manifest === undefined) {
      const msg =
        managedParsed.diagnostics.find((d) => d.severity === 'error')?.message ?? 'no manifest';
      throw new Error2(
        ErrorCodes.PLUGIN_LOAD_FAILED,
        `Cannot reload plugin "${key}" at ${current.root}: ${msg}`,
        { details: { pluginId: key } },
      );
    }
    const updatedAt = nextPluginUpdatedAt(current.updatedAt ?? current.installedAt);
    const locallyModified = await computeLocallyModified(
      current.root,
      current.installedContentHash,
    );
    const updatedRecord = await recordFrom({
      id: key,
      root: current.root,
      enabled: current.enabled,
      installedAt: current.installedAt,
      updatedAt,
      installedContentHash: current.installedContentHash,
      locallyModified,
      originalSource: current.originalSource,
      source: current.source,
      origin: current.origin,
      catalogId: current.catalogId,
      marketplaceSource: current.marketplaceSource,
      capabilities: current.capabilities,
      github: current.github,
      git: current.git,
      parsed: managedParsed,
      discoverSkills: this.discoverSkills,
    });
    const next = new Map(this.userRecords);
    next.set(key, updatedRecord);
    await this.persist(next);
    this.userRecords = next;
    const summary = await this.reload();
    const targetErrors = summary.errors.filter((entry) => entry.id === key);
    if (targetErrors.length > 0) {
      throw new Error2(
        ErrorCodes.PLUGIN_LOAD_FAILED,
        `Plugin "${key}" failed to reload: ${targetErrors.map((e) => `${e.id}: ${e.message}`).join('; ')}`,
        { details: { pluginId: key, errors: targetErrors } },
      );
    }
    const reloadedRecord = this.userRecords.get(key) ?? updatedRecord;
    const existingWatcher = this.uiWatchers.get(key);
    if (existingWatcher !== undefined && !existingWatcher.closed) {
      existingWatcher.lastDigest = await computeWatchedUiFilesDigest(reloadedRecord.root);
    }
    await this.syncUiPluginWatchers();
    return { record: reloadedRecord, summary };
  }

  async refreshLocalModificationStates(): Promise<void> {
    if (this.userRecords.size === 0) return;
    let mutated = false;
    const next = new Map(this.userRecords);
    await Promise.all(
      [...this.userRecords.entries()].map(async ([id, record]) => {
        if (record.installedContentHash === undefined) return;
        const modified = await computeLocallyModified(record.root, record.installedContentHash);
        if ((record.locallyModified === true) !== modified) {
          next.set(id, { ...record, locallyModified: modified });
          mutated = true;
        }
      }),
    );
    if (mutated) {
      this.userRecords = next;
    }
  }

  async remove(id: string): Promise<void> {
    const { key, current } = this.requireMutableUserRecord(id);
    this.closePluginWatcher(key);
    const next = new Map(this.userRecords);
    next.delete(key);
    await this.persist(next);
    this.userRecords = next;
    const managedRoot = path.join(this.kimiHomeDir, 'plugins', 'managed', key);
    if (
      current.root === managedRoot ||
      current.root.startsWith(`${managedRoot}${path.sep}`) ||
      current.root.startsWith(`${managedRoot}${MANAGED_COPY_SEPARATOR}`)
    ) {
      for (const root of await listManagedCopies(path.dirname(managedRoot), key)) {
        await rm(root, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }

  private requirePluginUpdateSource(id: string, expectedSource?: string) {
    const { current } = this.requireMutableUserRecord(id);
    const source = current.originalSource;
    const resolved = resolvePluginUpdateSource(current);
    if (source === undefined || resolved === undefined) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Plugin "${current.id}" does not support updates from its install source`,
        { details: { pluginId: current.id } },
      );
    }
    if (expectedSource !== undefined && source !== expectedSource.trim()) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Update source does not match the installed source for plugin "${current.id}"`,
        { details: { pluginId: current.id } },
      );
    }
    return { current, source, resolved };
  }

  async checkPluginUpdate(id: string): Promise<{ version?: string }> {
    const { current, source, resolved } = this.requirePluginUpdateSource(id);
    let candidate = resolved;
    if (resolved.kind === 'github') {
      const { target } = await probeGithubUpdate(current);
      if (target === undefined) return {};
      candidate = { ...resolved, ref: target };
    } else if (resolved.kind === 'git' && !(await checkGitRef(current)).updateAvailable) {
      return {};
    }
    const inspected = await this.inspectResolvedSource(candidate, source, {
      expectedPluginId: current.id,
    });
    const version = inspected.manifest?.version;
    const installed = this.requirePluginUpdateSource(id, source).current;
    return isNewerPluginVersion(installed, version) ? { version } : {};
  }

  async checkUpdates(): Promise<readonly PluginUpdateStatus[]> {
    const records = [...this.userRecords.values()].filter(
      (record) =>
        this.recordAllowed(record) &&
        this.recordAvailable(record) &&
        ((record.source === 'github' && record.github !== undefined) ||
          (record.source === 'git' && record.git !== undefined)),
    );
    const results = await Promise.all(
      records.map(async (record) => {
        try {
          return record.source === 'git'
            ? await checkGitUpdate(record)
            : await checkGithubUpdate(record);
        } catch {
          return undefined;
        }
      }),
    );
    return results
      .filter((result): result is PluginUpdateStatus => result !== undefined)
      .toSorted((a, b) => a.id.localeCompare(b.id));
  }

  async update(id: string, options: PluginInstallOptions = {}): Promise<PluginRecord> {
    const { current } = this.requireMutableUserRecord(id);
    if (current.originalSource === undefined) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Plugin "${current.id}" has no recorded install source to update from`,
        { details: { id: current.id } },
      );
    }
    if (current.source === 'git' && current.git !== undefined) {
      const status = await checkGitUpdate(current);
      if (!status.updateAvailable) return current;
    } else if (current.source === 'github' && current.github !== undefined) {
      const status = await checkGithubUpdate(current);
      if (!status.updateAvailable) return current;
    }
    return this.install(current.originalSource, {
      origin: current.origin === 'unknown' ? undefined : current.origin,
      catalogId: current.catalogId,
      marketplaceSource: current.marketplaceSource,
      ...options,
    });
  }

  async reload(requiredSkill?: RequiredPluginSkill): Promise<ReloadSummary> {
    const prevIds = new Set(this.list().map((record) => record.id));
    await this.availability.refresh();
    const [file, managed] = await Promise.all([
      readInstalled(this.kimiHomeDir),
      this.loadManagedRecords(),
    ]);
    const next = new Map<string, PluginRecord>();
    const errors: Array<{ id: string; message: string }> = [];
    for (const entry of file.plugins) {
      try {
        next.set(
          entry.id,
          await this.materialize(
            entry,
            entry.id === requiredSkill?.pluginId ? requiredSkill.name : undefined,
          ),
        );
      } catch (error) {
        errors.push({ id: entry.id, message: (error as Error).message });
      }
    }
    this.userRecords = next;
    this.managedRecords = managed;
    await this.syncUiPluginWatchers();
    const nextIds = new Set(this.list().map((record) => record.id));
    const added: string[] = [];
    for (const id of nextIds) if (!prevIds.has(id)) added.push(id);
    const removed: string[] = [];
    for (const id of prevIds) if (!nextIds.has(id)) removed.push(id);
    return { added, removed, errors };
  }

  enabledHooks(managed = false): readonly HookDef[] {
    const out: HookDef[] = [];
    for (const record of this.activeRecords().values()) {
      if ((record.managed === true) !== managed) continue;
      if (!record.enabled || record.state !== 'ok' || record.manifest === undefined) continue;
      if (!isPluginApiVersionSupported(record.manifest.apiVersion)) continue;
      if (!managed && !this.isLocalProcessAllowed(record)) continue;
      for (const hook of record.manifest.hooks ?? []) {
        out.push({
          ...hook,
          cwd: record.root,
          env: {
            KIMI_CODE_HOME: this.kimiHomeDir,
            KIMI_PLUGIN_ROOT: record.root,
          },
        });
      }
    }
    return out;
  }

  enabledManagedHooks(): readonly HookDef[] {
    return this.enabledHooks(true);
  }

  async enabledCommands(): Promise<readonly PluginCommandDef[]> {
    const out: PluginCommandDef[] = [];
    for (const record of this.activeRecords().values()) {
      if (!record.enabled || record.state !== 'ok' || record.manifest === undefined) continue;
      if (!isPluginApiVersionSupported(record.manifest.apiVersion)) continue;
      for (const entry of record.manifest.commands ?? []) {
        const def = await loadPluginCommand({
          commandPath: entry.path,
          pluginId: record.id,
          fallbackName: entry.name,
        });
        if (def !== undefined) out.push(def);
      }
    }
    return out;
  }

  pluginSkillRoots(managed = false): readonly SkillRoot[] {
    const roots: SkillRoot[] = [];
    for (const record of this.activeRecords().values()) {
      if ((record.managed === true) !== managed) continue;
      if (!record.enabled || record.state !== 'ok' || record.manifest === undefined) continue;
      if (!isPluginApiVersionSupported(record.manifest.apiVersion)) continue;
      for (const dir of record.manifest.skills ?? []) {
        roots.push({
          path: dir,
          source: 'extra',
          plugin: { id: record.id, instructions: record.skillInstructions },
          scanMode: record.manifest.rootSkillFallback ? 'root-skill-only' : undefined,
        });
      }
    }
    return roots;
  }

  managedPluginSkillRoots(): readonly SkillRoot[] {
    return this.pluginSkillRoots(true);
  }

  pluginAgentRoots(managed = false): readonly PluginAgentRoot[] {
    const roots: PluginAgentRoot[] = [];
    for (const record of this.activeRecords().values()) {
      if ((record.managed === true) !== managed) continue;
      if (!record.enabled || record.state !== 'ok' || record.manifest === undefined) continue;
      if (!isPluginApiVersionSupported(record.manifest.apiVersion)) continue;
      for (const dir of record.manifest.agents ?? []) {
        roots.push({ path: dir, source: 'plugin' });
      }
    }
    return roots;
  }

  managedPluginAgentRoots(): readonly PluginAgentRoot[] {
    return this.pluginAgentRoots(true);
  }

  enabledSessionStarts(): readonly EnabledPluginSessionStart[] {
    const out: EnabledPluginSessionStart[] = [];
    for (const record of this.activeRecords().values()) {
      if (!record.enabled || record.state !== 'ok') continue;
      if (!isPluginApiVersionSupported(record.manifest?.apiVersion)) continue;
      const skill = record.manifest?.sessionStart?.skill;
      if (skill === undefined) continue;
      out.push({ pluginId: record.id, skillName: skill });
    }
    return out;
  }

  enabledSystemPrompts(): readonly EnabledPluginSystemPrompt[] {
    const out: EnabledPluginSystemPrompt[] = [];
    for (const record of this.activeRecords().values()) {
      if (record.managed === true) continue;
      if (!record.enabled || record.state !== 'ok') continue;
      if (!isPluginApiVersionSupported(record.manifest?.apiVersion)) continue;
      const content = record.manifest?.systemPrompt;
      if (content === undefined) continue;
      out.push({ pluginId: record.id, content });
    }
    return out;
  }

  enabledMcpServers(managed = false): Record<string, McpServerConfig> {
    const out: Record<string, McpServerConfig> = {};
    for (const record of this.activeRecords().values()) {
      if ((record.managed === true) !== managed) continue;
      if (!record.enabled || record.state !== 'ok' || record.manifest === undefined) continue;
      if (!isPluginApiVersionSupported(record.manifest.apiVersion)) continue;
      const localTrusted = managed || this.isLocalProcessAllowed(record);
      for (const [name, config] of Object.entries(record.manifest.mcpServers ?? {})) {
        if (!isMcpServerEnabled(record, name, config)) continue;
        if (!isMcpServerAllowedByLocalTrust(config, localTrusted)) continue;
        out[pluginMcpRuntimeName(record.id, name)] = withPluginMcpRuntime({
          config: withMcpServerEnabled(config, true),
          pluginId: record.id,
          pluginRoot: record.root,
          kimiHomeDir: this.kimiHomeDir,
          ensureDataDir: true,
          bundledNodePath: this.bundledNodePath(),
          allowBundledNode: localTrusted,
        });
      }
    }
    return out;
  }

  enabledManagedMcpServers(): Record<string, McpServerConfig> {
    return this.enabledMcpServers(true);
  }

  mcpServerEntries(): readonly PluginMcpServerEntry[] {
    const out: PluginMcpServerEntry[] = [];
    for (const record of this.activeRecords().values()) {
      if (record.state !== 'ok' || record.manifest === undefined) continue;
      const localTrusted = record.managed === true || this.isLocalProcessAllowed(record);
      for (const [name, config] of Object.entries(record.manifest.mcpServers ?? {})) {
        const allowedByTrust = isMcpServerAllowedByLocalTrust(config, localTrusted);
        const enabled = record.enabled && allowedByTrust && isMcpServerEnabled(record, name, config);
        const effective = withPluginMcpRuntime({
          config: withMcpServerEnabled(config, enabled),
          pluginId: record.id,
          pluginRoot: record.root,
          kimiHomeDir: this.kimiHomeDir,
          ensureDataDir: enabled,
          bundledNodePath: this.bundledNodePath(),
          allowBundledNode: localTrusted,
        });
        const description = record.manifest.interface?.mcpOverrides?.[name]?.description;
        out.push({
          name: pluginMcpRuntimeName(record.id, name),
          config: effective,
          pluginId: record.id,
          serverName: name,
          ...(description === undefined ? {} : { description }),
          managed: record.managed === true,
        });
      }
    }
    return out;
  }

  backendEntry(id: string): PluginBackendRuntimeEntry | undefined {
    const key = normalizePluginId(id);
    const record = this.activeRecords().get(key);
    if (record === undefined || record.state !== 'ok' || record.manifest?.backend === undefined) {
      return undefined;
    }
    const localTrusted = record.managed === true || this.isLocalProcessAllowed(record);
    const apiSupported = isPluginApiVersionSupported(record.manifest.apiVersion);
    const enabled = record.enabled && localTrusted && apiSupported;
    return buildPluginBackendRuntimeEntry({
      backend: record.manifest.backend,
      pluginId: record.id,
      pluginRoot: record.root,
      kimiHomeDir: this.kimiHomeDir,
      enabled,
      bundledNodePath: this.bundledNodePath(),
      allowBundledNode: localTrusted,
      managed: record.managed === true,
    });
  }

  private isLocalProcessAllowed(record: PluginRecord): boolean {
    if (record.managed === true) return true;
    const trustLevel = record.manifest?.trustLevel ?? 'sandbox';
    if (trustLevel !== 'local-process') return true;
    const governanceUi =
      record.manifest?.ui ??
      (record.manifest?.backend !== undefined ? { trustLevel: 'local-process' } : undefined);
    return this.isLocalProcessTrusted(record.id, governanceUi, trustLevel);
  }

  summaries(locale?: string): readonly PluginSummary[] {
    return this.list().map((record) => recordToSummary(record, locale));
  }

  info(id: string, locale?: string): PluginInfo | undefined {
    const record = this.get(id);
    return record === undefined
      ? undefined
      : recordToInfo(record, locale, record.managed === true || this.isLocalProcessAllowed(record));
  }

  async exportPackage(id: string): Promise<ExportedPluginPackage> {
    const record = this.get(id);
    if (record === undefined) {
      throw pluginNotFound(normalizePluginId(id));
    }
    const zipBuffer = await packPluginDirectoryToZip(record.root);
    const version = record.manifest?.version ?? '0.0.0';
    const safeVersion = version.replace(/[^A-Za-z0-9._+-]/g, '_') || '0.0.0';
    return {
      pluginId: record.id,
      version,
      fileName: `${record.id}-${safeVersion}.zip`,
      zipBase64: zipBuffer.toString('base64'),
      sizeBytes: zipBuffer.byteLength,
    };
  }

  async inspect(
    source: string,
    options: PluginInspectionOptions,
  ): Promise<PluginCapabilities> {
    const resolved = resolveInstallSource(source);
    if (options.expectedSha256 !== undefined && resolved.kind !== 'zip-url') {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        'Marketplace plugin inspection requires an HTTP(S) ZIP source',
        { details: { source } },
      );
    }
    if (options.expectedSha256 === undefined) {
      const record = await this.inspectResolvedSource(resolved, source, options);
      return pluginCapabilities(record, options.locale);
    }
    const cacheKey = `${options.expectedSha256.toLowerCase()}:${options.expectedPluginId ?? ''}`;
    const cached = this.inspections.get(cacheKey);
    if (cached !== undefined) {
      this.inspections.delete(cacheKey);
      this.inspections.set(cacheKey, cached);
      return pluginCapabilities(cached, options.locale);
    }
    const pending = this.inspectionLoads.get(cacheKey);
    if (pending !== undefined) return pluginCapabilities(await pending, options.locale);
    const load = this.inspectResolvedSource(resolved, source, options);
    this.inspectionLoads.set(cacheKey, load);
    try {
      const record = await load;
      this.inspections.set(cacheKey, record);
      if (this.inspections.size > INSPECTION_CACHE_LIMIT) {
        const oldest = this.inspections.keys().next().value;
        if (oldest !== undefined) this.inspections.delete(oldest);
      }
      return pluginCapabilities(record, options.locale);
    } finally {
      if (this.inspectionLoads.get(cacheKey) === load) this.inspectionLoads.delete(cacheKey);
    }
  }

  private async inspectResolvedSource(
    resolved: ResolvedSource,
    rawSource: string,
    options: PluginInspectionOptions,
  ): Promise<PluginInspection> {
    const cleanupDirs: string[] = [];
    try {
      const { sourceRoot, originalSource, sourceType, github, git } =
        await this.acquirePluginSource(resolved, rawSource, options, cleanupDirs);

      const parsed = await parseManifest(sourceRoot);
      if (parsed.manifest === undefined) {
        const message = await formatMissingOrInvalidManifestReason({
          parsed,
          sourceRoot,
          originalSource,
          sourceType,
          github,
          git,
        });
        throw new Error2(
          ErrorCodes.PLUGIN_LOAD_FAILED,
          `Cannot inspect plugin from ${rawSource}: ${message}`,
          { details: { source: rawSource } },
        );
      }
      const manifestId = parsed.manifest.id ?? parsed.manifest.name;
      this.assertExpectedManifestId(manifestId, options.expectedPluginId);
      const record = await recordFrom({
        id: normalizePluginId(manifestId),
        root: sourceRoot,
        enabled: true,
        installedAt: new Date(0).toISOString(),
        source: sourceType,
        origin: 'marketplace',
        parsed,
        discoverSkills: this.discoverSkills,
      });
      if (record.state === 'error') {
        throw new Error2(
          ErrorCodes.PLUGIN_LOAD_FAILED,
          `Plugin "${record.id}" has an invalid manifest`,
          { details: { pluginId: record.id, diagnostics: record.diagnostics } },
        );
      }
      return {
        id: record.id,
        capabilities: record.capabilities,
        manifest: record.manifest,
        interfaceLocales: record.interfaceLocales,
        skills: record.skills,
        staticAgents: record.staticAgents,
      };
    } finally {
      for (const dir of cleanupDirs) {
        await rm(dir, { recursive: true, force: true });
      }
    }
  }

  private assertExpectedManifestId(
    actualName: string,
    expectedPluginId: string | undefined,
  ): void {
    if (
      expectedPluginId !== undefined &&
      normalizePluginId(actualName) !== normalizePluginId(expectedPluginId)
    ) {
      throw new Error2(
        ErrorCodes.PLUGIN_LOAD_FAILED,
        `Plugin manifest ID mismatch: expected "${expectedPluginId}", got "${actualName}"`,
        {
          details: {
            expectedPluginId,
            actualPluginId: actualName,
          },
        },
      );
    }
  }

  private async acquirePluginSource(
    resolved: ResolvedSource,
    rawSource: string,
    options: {
      readonly expectedSha256?: string;
      readonly expectedPluginId?: string;
      readonly fetchImpl?: typeof fetch;
    },
    cleanupDirs: string[],
  ): Promise<{
    readonly sourceRoot: string;
    readonly originalSource: string;
    readonly sourceType: PluginSource;
    readonly github?: PluginGithubMetadata;
    readonly git?: PluginGitMetadata;
  }> {
    if (resolved.kind === 'local-path') {
      const sourceRoot = await normalizeInstallRoot(resolved.path);
      return { sourceRoot, originalSource: resolved.path, sourceType: 'local-path' };
    }

    const originalSource = rawSource.trim();
    if (resolved.kind === 'git') {
      const gitTmpDir = await mkdtemp(path.join(tmpdir(), 'kimi-plugin-git-'));
      cleanupDirs.push(gitTmpDir);
      const checkout = await checkoutGitSource(resolved, gitTmpDir);
      return {
        sourceRoot: checkout.pluginRoot,
        originalSource,
        sourceType: 'git',
        git: checkout.metadata,
      };
    }

    if (resolved.kind === 'github') {
      const resolution = await resolveGithubSource(resolved);
      const installedSha = await installedGithubSha(resolved.owner, resolved.repo, resolution.ref);
      const github: PluginGithubMetadata = {
        owner: resolved.owner,
        repo: resolved.repo,
        ref: resolution.ref,
        installedSha,
      };
      const zipUrl =
        installedSha !== undefined
          ? `https://codeload.github.com/${resolved.owner}/${resolved.repo}/zip/${installedSha}`
          : resolution.tarballUrl;
      const buffer = await downloadZip(zipUrl, undefined, options.fetchImpl);
      assertValidZipBuffer(buffer, zipUrl);
      const zipTmpDir = await mkdtemp(path.join(tmpdir(), 'kimi-plugin-zip-'));
      cleanupDirs.push(zipTmpDir);
      const sourceRoot = await extractZip(buffer, zipTmpDir);
      return { sourceRoot, originalSource, sourceType: 'github', github };
    }

    if (options.expectedSha256 === undefined && isBareGitRepoCandidateUrl(resolved.path)) {
      const gitTmpDir = await mkdtemp(path.join(tmpdir(), 'kimi-plugin-git-'));
      cleanupDirs.push(gitTmpDir);
      try {
        const checkout = await checkoutGitSource(
          { kind: 'git', repoUrl: resolved.path },
          gitTmpDir,
        );
        return {
          sourceRoot: checkout.pluginRoot,
          originalSource,
          sourceType: 'git',
          git: checkout.metadata,
        };
      } catch (gitError) {
        if (String(gitError).includes('SSH fallback to ')) {
          throw gitError;
        }
        let buffer: Buffer | undefined;
        try {
          buffer = await downloadZip(
            resolved.path,
            AbortSignal.timeout(15_000),
            options.fetchImpl,
          );
        } catch {
          throw gitError;
        }
        if (hasZipMagicBytes(buffer)) {
          const zipTmpDir = await mkdtemp(path.join(tmpdir(), 'kimi-plugin-zip-'));
          cleanupDirs.push(zipTmpDir);
          const sourceRoot = await extractZip(buffer, zipTmpDir);
          return { sourceRoot, originalSource, sourceType: 'zip-url' };
        }
        if (
          looksLikeHtmlPayload(buffer) &&
          /not valid:.*is this a git repository\?/i.test(String(gitError))
        ) {
          assertValidZipBuffer(buffer, resolved.path);
        }
        throw gitError;
      }
    }

    const buffer =
      options.expectedSha256 !== undefined
        ? await this.packages.load(resolved.path, {
            expectedSha256: options.expectedSha256,
            expectedPluginId: options.expectedPluginId,
            fetchImpl: options.fetchImpl,
          })
        : await downloadZip(resolved.path, undefined, options.fetchImpl);
    assertValidZipBuffer(buffer, resolved.path);
    const zipTmpDir = await mkdtemp(path.join(tmpdir(), 'kimi-plugin-zip-'));
    cleanupDirs.push(zipTmpDir);
    const sourceRoot = await extractZip(buffer, zipTmpDir);
    return { sourceRoot, originalSource, sourceType: 'zip-url' };
  }

  private async persist(records: ReadonlyMap<string, PluginRecord>): Promise<void> {
    const installed: InstalledRecord[] = [...records.values()].map((record) => ({
      id: record.id,
      root: record.root,
      source: record.source,
      origin: record.origin,
      catalogId: record.catalogId,
      marketplaceSource: record.marketplaceSource,
      enabled: record.enabled,
      installedAt: record.installedAt,
      updatedAt: record.updatedAt,
      installedContentHash: record.installedContentHash,
      originalSource: record.originalSource,
      capabilities: record.capabilities,
      github: record.github,
      git: record.git,
    }));
    await writeInstalled(this.kimiHomeDir, { version: 1, plugins: installed });
  }

  private async materialize(
    entry: InstalledRecord,
    requiredSkill?: string,
  ): Promise<PluginRecord> {
    const [parsed, locallyModified] = await Promise.all([
      parseManifest(entry.root),
      computeLocallyModified(entry.root, entry.installedContentHash),
    ]);
    return recordFrom({
      id: entry.id,
      root: entry.root,
      enabled: entry.enabled,
      installedAt: entry.installedAt,
      updatedAt: entry.updatedAt,
      installedContentHash: entry.installedContentHash,
      locallyModified,
      originalSource: entry.originalSource,
      capabilities: entry.capabilities,
      github: entry.github,
      git: entry.git,
      source: entry.source,
      origin: entry.origin === 'marketplace' || entry.origin === 'custom' ? entry.origin : 'unknown',
      catalogId: entry.catalogId,
      marketplaceSource: entry.marketplaceSource,
      parsed,
      requiredSkill,
      discoverSkills: this.discoverSkills,
    });
  }

  activeWatchedPluginIds(): readonly string[] {
    return [...this.uiWatchers.keys()].toSorted((a, b) => a.localeCompare(b));
  }

  async flushWatchChecks(): Promise<void> {
    while (this.pendingWatchFlushes.size > 0) {
      const batch = [...this.pendingWatchFlushes];
      await Promise.allSettled(batch);
    }
  }

  async syncUiPluginWatchers(): Promise<void> {
    if (this.disposed || !this.isUiPluginsEnabled()) {
      this.closeAllPluginWatchers();
      return;
    }

    const desired = new Map<string, PluginRecord>();
    for (const [id, record] of this.userRecords) {
      if (record.managed === true || !record.enabled) continue;
      if (this.managedRecords.has(id)) continue;
      if (!this.recordAllowed(record) || !this.recordAvailable(record)) continue;
      if (!hasWatchablePluginDeclaration(record.manifest)) continue;
      desired.set(id, record);
    }

    for (const [id, existing] of Array.from(this.uiWatchers.entries())) {
      const target = desired.get(id);
      if (target === undefined || target.root !== existing.rootDir) {
        this.closePluginWatcher(id);
      }
    }

    for (const [id, record] of desired) {
      const existing = this.uiWatchers.get(id);
      if (existing !== undefined) {
        if (!existing.usesRecursiveWatch) {
          this.attachFallbackSubdirWatchers(existing);
        }
        continue;
      }
      await this.startPluginWatcher(id, record.root);
    }
  }

  private async startPluginWatcher(pluginId: string, rootDir: string): Promise<void> {
    const initialDigest = await computeWatchedUiFilesDigest(rootDir);
    if (this.disposed || !this.isUiPluginsEnabled()) return;
    const latest = this.userRecords.get(pluginId);
    if (
      latest === undefined ||
      !latest.enabled ||
      latest.root !== rootDir ||
      !hasWatchablePluginDeclaration(latest.manifest)
    ) {
      return;
    }
    if (this.uiWatchers.has(pluginId)) return;

    const watchers: FSWatcher[] = [];
    const watchedDirs = new Set<string>();
    let usesRecursiveWatch = false;

    const entry: ActivePluginUiWatcher = {
      pluginId,
      rootDir,
      watchers,
      watchedDirs,
      usesRecursiveWatch: false,
      lastDigest: initialDigest,
      debounceTimer: undefined,
      reloading: false,
      pendingRecheck: false,
      closed: false,
    };

    const onFsEvent = (_eventType: string, filename: string | Buffer | null): void => {
      this.handleWatcherFsEvent(entry, filename);
    };

    try {
      const recursiveWatcher = this.watchFs(
        rootDir,
        { persistent: false, recursive: true },
        onFsEvent,
      );
      recursiveWatcher.on('error', () => {});
      recursiveWatcher.unref?.();
      watchers.push(recursiveWatcher);
      watchedDirs.add(rootDir);
      usesRecursiveWatch = true;
    } catch {
      usesRecursiveWatch = false;
    }

    entry.usesRecursiveWatch = usesRecursiveWatch;

    if (!usesRecursiveWatch) {
      this.attachFallbackSubdirWatchers(entry);
    }

    if (entry.watchers.length === 0) {
      return;
    }

    this.uiWatchers.set(pluginId, entry);
  }

  private attachFallbackSubdirWatchers(entry: ActivePluginUiWatcher): void {
    if (entry.closed || this.disposed) return;
    const record = this.userRecords.get(entry.pluginId);
    const customLocalesRel =
      record?.manifest?.interface?.locales?.trim() ?? '';
    const backendDir =
      record?.manifest?.backend !== undefined
        ? path.dirname(record.manifest.backend.resolvedEntry)
        : undefined;
    const candidates = [
      entry.rootDir,
      path.join(entry.rootDir, 'dist'),
      path.join(entry.rootDir, 'backend'),
      path.join(entry.rootDir, '.kimi-plugin'),
      path.join(entry.rootDir, 'locales'),
      path.join(entry.rootDir, 'assets'),
      ...(backendDir !== undefined ? [backendDir] : []),
      ...(customLocalesRel.startsWith('./')
        ? [path.resolve(entry.rootDir, customLocalesRel)]
        : []),
    ];
    for (const dirPath of candidates) {
      if (entry.watchedDirs.has(dirPath)) continue;
      try {
        const subWatcher = this.watchFs(
          dirPath,
          { persistent: false },
          (_eventType, filename) => {
            const rel =
              dirPath === entry.rootDir || filename === null || filename === undefined
                ? filename
                : path.join(path.relative(entry.rootDir, dirPath), filename);
            this.handleWatcherFsEvent(entry, rel);
          },
        );
        subWatcher.on('error', () => {});
        subWatcher.unref?.();
        entry.watchers.push(subWatcher);
        entry.watchedDirs.add(dirPath);
      } catch {}
    }
  }

  private handleWatcherFsEvent(
    entry: ActivePluginUiWatcher,
    filename: string | Buffer | null | undefined,
  ): void {
    if (entry.closed || this.disposed || !this.isUiPluginsEnabled()) return;
    if (!shouldInspectWatchEventFilename(filename)) return;
    if (!entry.usesRecursiveWatch) {
      this.attachFallbackSubdirWatchers(entry);
    }
    this.scheduleWatcherDebounce(entry);
  }

  private scheduleWatcherDebounce(entry: ActivePluginUiWatcher): void {
    if (entry.closed || this.disposed) return;
    if (entry.debounceTimer !== undefined) {
      clearTimeout(entry.debounceTimer);
    }
    const timer = setTimeout(() => {
      entry.debounceTimer = undefined;
      const task = this.flushWatchedPluginChange(entry);
      this.pendingWatchFlushes.add(task);
      void task.finally(() => {
        this.pendingWatchFlushes.delete(task);
      });
    }, this.watchDebounceMs);
    timer.unref?.();
    entry.debounceTimer = timer;
  }

  private async flushWatchedPluginChange(entry: ActivePluginUiWatcher): Promise<void> {
    if (entry.closed || this.disposed || !this.isUiPluginsEnabled()) return;
    if (entry.reloading) {
      entry.pendingRecheck = true;
      return;
    }
    const nextDigest = await computeWatchedUiFilesDigest(entry.rootDir);
    if (entry.closed || this.disposed || !this.isUiPluginsEnabled()) return;
    if (nextDigest === undefined || nextDigest === entry.lastDigest) return;

    entry.reloading = true;
    entry.lastDigest = nextDigest;
    try {
      if (this.onAutoReloadPlugin !== undefined) {
        await this.onAutoReloadPlugin(entry.pluginId);
      } else {
        await this.reloadInstalled(entry.pluginId);
      }
    } catch {
    } finally {
      entry.reloading = false;
      if (!entry.closed && !this.disposed && entry.pendingRecheck) {
        entry.pendingRecheck = false;
        this.scheduleWatcherDebounce(entry);
      }
    }
  }

  private closePluginWatcher(id: string): void {
    const key = normalizePluginId(id);
    const entry = this.uiWatchers.get(key);
    if (entry === undefined) return;
    this.uiWatchers.delete(key);
    entry.closed = true;
    if (entry.debounceTimer !== undefined) {
      clearTimeout(entry.debounceTimer);
      entry.debounceTimer = undefined;
    }
    for (const watcher of entry.watchers) {
      try {
        watcher.close();
      } catch {}
    }
    entry.watchers.length = 0;
    entry.watchedDirs.clear();
  }

  private closeAllPluginWatchers(): void {
    for (const id of Array.from(this.uiWatchers.keys())) {
      this.closePluginWatcher(id);
    }
  }
}

function hasWatchablePluginDeclaration(manifest: PluginManifest | undefined): boolean {
  if (manifest === undefined) return false;
  if (manifest.backend !== undefined) return true;
  const ui = manifest.ui;
  if (ui === undefined) return false;
  if (typeof ui.main === 'string' && ui.main.trim().length > 0) return true;
  if (Array.isArray(ui.pages) && ui.pages.length > 0) return true;
  if (Array.isArray(ui.panels) && ui.panels.length > 0) return true;
  if (Array.isArray(ui.sessionCards) && ui.sessionCards.length > 0) return true;
  if (Array.isArray(ui.marketplaces) && ui.marketplaces.length > 0) return true;
  return false;
}

function isIgnoredWatchSegment(segment: string): boolean {
  return segment === '.git' || segment === 'node_modules';
}

function isIgnoredTempFileName(baseName: string): boolean {
  if (baseName.length === 0) return true;
  if (baseName.endsWith('.swp') || baseName.endsWith('~') || baseName.endsWith('.tmp')) {
    return true;
  }
  if (baseName.includes('.tmp.')) return true;
  if (baseName === '.DS_Store') return true;
  return false;
}

export function isWatchedUiFileName(baseName: string): boolean {
  if (isIgnoredTempFileName(baseName)) return false;
  return baseName === 'kimi.plugin.json' || WATCHED_UI_ASSET_EXT_RE.test(baseName);
}

function shouldInspectWatchEventFilename(
  filename: string | Buffer | null | undefined,
): boolean {
  if (filename === null || filename === undefined) return true;
  const text = typeof filename === 'string' ? filename : filename.toString('utf8');
  const normalized = text.replaceAll('\\', '/').trim();
  if (normalized.length === 0) return true;
  const segments = normalized.split('/').filter((seg) => seg.length > 0 && seg !== '.');
  if (segments.length === 0) return true;
  for (const seg of segments) {
    if (isIgnoredWatchSegment(seg)) return false;
    if (seg.startsWith('.') && seg !== '.kimi-plugin') return false;
  }
  const baseName = segments[segments.length - 1]!;
  if (isIgnoredTempFileName(baseName)) return false;
  if (
    baseName === 'dist' ||
    baseName === '.kimi-plugin' ||
    baseName === 'locales' ||
    baseName === 'assets'
  ) {
    return true;
  }
  return isWatchedUiFileName(baseName);
}

async function computeWatchedUiFilesDigest(rootDir: string): Promise<string | undefined> {
  const rootStat = await stat(rootDir).catch(() => undefined);
  if (rootStat === undefined || !rootStat.isDirectory()) return undefined;
  const hash = createHash('sha256');

  async function walk(currentDir: string, relPrefix: string, depth: number): Promise<void> {
    if (depth > 6) return;
    const entries = await readdir(currentDir, { withFileTypes: true }).catch(() => []);
    const sorted = [...entries].toSorted((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of sorted) {
      if (isIgnoredWatchSegment(entry.name)) continue;
      if (entry.name.startsWith('.') && entry.name !== '.kimi-plugin') continue;
      const relPosix = relPrefix === '' ? entry.name : `${relPrefix}/${entry.name}`;
      const fullPath = path.join(currentDir, entry.name);
      const st = await lstat(fullPath).catch(() => undefined);
      if (st === undefined || st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        await walk(fullPath, relPosix, depth + 1);
      } else if (st.isFile() && isWatchedUiFileName(entry.name)) {
        const bytes = await readFile(fullPath).catch(() => undefined);
        if (bytes !== undefined) {
          hash.update(`F:${relPosix}\0${bytes.byteLength}\0`);
          hash.update(bytes);
        }
      }
    }
  }

  await walk(rootDir, '', 0);
  return hash.digest('hex');
}

async function installedGithubSha(
  owner: string,
  repo: string,
  ref: PluginGithubMetadata['ref'],
): Promise<string | undefined> {
  if (ref.kind === 'sha' && ref.value.length === 40) return ref.value.toLowerCase();
  return resolveGithubCommitSha(owner, repo, ref.value);
}

const MAX_LISTED_MONOREPO_SUBDIRS = 6;

async function formatMissingOrInvalidManifestReason(input: {
  readonly parsed: ParsedManifestResult;
  readonly sourceRoot: string;
  readonly originalSource: string;
  readonly sourceType: PluginSource;
  readonly github?: PluginGithubMetadata;
  readonly git?: PluginGitMetadata;
}): Promise<string> {
  const defaultMsg =
    input.parsed.diagnostics.find((diagnostic) => diagnostic.severity === 'error')?.message ??
    'no manifest';
  if (input.parsed.manifestPath !== undefined) return defaultMsg;

  const subpaths = await discoverSubdirectoryPlugins(input.sourceRoot, {
    unwrapSingleRootDir: input.sourceType === 'github' || input.sourceType === 'zip-url',
  });
  if (subpaths.length === 0) return defaultMsg;

  const countLabel =
    subpaths.length === 1
      ? '1 plugin in a subdirectory'
      : `${subpaths.length} plugins in subdirectories`;
  const listed =
    subpaths.length <= MAX_LISTED_MONOREPO_SUBDIRS
      ? subpaths.join(', ')
      : `${subpaths.slice(0, MAX_LISTED_MONOREPO_SUBDIRS).join(', ')}, ...`;
  const example = buildMonorepoSubdirExample(input, subpaths[0]!);
  return `No kimi.plugin.json at repository root, but found ${countLabel} (${listed}). Install a specific plugin subdirectory, e.g. ${example}`;
}

function buildMonorepoSubdirExample(
  input: {
    readonly sourceRoot: string;
    readonly originalSource: string;
    readonly sourceType: PluginSource;
    readonly github?: PluginGithubMetadata;
    readonly git?: PluginGitMetadata;
  },
  exampleSubpath: string,
): string {
  if (input.sourceType === 'github' && input.github !== undefined) {
    const branch =
      input.github.ref.value.length > 0 && input.github.ref.value !== 'HEAD'
        ? input.github.ref.value
        : 'main';
    return `https://github.com/${input.github.owner}/${input.github.repo}/tree/${branch}/${exampleSubpath}`;
  }

  if (input.sourceType === 'git') {
    const branch =
      input.git !== undefined && input.git.ref.value.length > 0 && input.git.ref.value !== 'HEAD'
        ? input.git.ref.value
        : 'main';
    const rawBase = input.originalSource.split('#')[0]!.trim();
    if (rawBase.startsWith('http://') || rawBase.startsWith('https://')) {
      try {
        const parsed = new URL(rawBase);
        if (parsed.hostname === 'github.com' || parsed.hostname === 'www.github.com') {
          const [owner, repoRaw] = parsed.pathname.split('/').filter((segment) => segment.length > 0);
          if (owner !== undefined && repoRaw !== undefined) {
            const repo = repoRaw.replace(/\.git$/i, '');
            return `https://github.com/${owner}/${repo}/tree/${branch}/${exampleSubpath}`;
          }
        }
        const cleanPathname = parsed.pathname
          .replace(/\/-\/tree\/.*$/, '')
          .replace(/\/+$/, '')
          .replace(/\.git$/i, '');
        const webBase = `${parsed.origin}${cleanPathname}`;
        const treeExample = `${webBase}/-/tree/${branch}/${exampleSubpath}`;
        const sshUrl =
          input.git !== undefined &&
          (input.git.repoUrl.startsWith('git@') || input.git.repoUrl.startsWith('ssh://'))
            ? input.git.repoUrl
            : deriveSshFallbackRepoUrl(webBase);
        const fragmentExample =
          sshUrl !== undefined
            ? `${sshUrl}#${branch}:${exampleSubpath}`
            : `${webBase}.git#${branch}:${exampleSubpath}`;
        return `${treeExample} or ${fragmentExample}`;
      } catch {
        return `${rawBase}#${branch}:${exampleSubpath}`;
      }
    }
    return `${rawBase}#${branch}:${exampleSubpath}`;
  }

  if (input.sourceType === 'local-path') {
    return path.join(input.sourceRoot, exampleSubpath);
  }

  return exampleSubpath;
}

function resolvePluginUpdateSource(record: PluginRecord): ResolvedSource | undefined {
  if (
    record.managed ||
    record.origin === 'marketplace' ||
    record.catalogId !== undefined ||
    record.source === 'local-path' ||
    record.originalSource === undefined
  ) {
    return undefined;
  }
  let source: ResolvedSource;
  try {
    source = resolveInstallSource(record.originalSource);
  } catch {
    return undefined;
  }
  if (record.source === 'github' && source.kind === 'github' && record.github !== undefined) {
    return source.ref === undefined || source.ref.kind === 'branch' ? source : undefined;
  }
  if (record.source === 'git' && record.git?.ref.kind === 'branch') {
    if (source.kind === 'git') return source;
    if (source.kind === 'zip-url' && isBareGitRepoCandidateUrl(source.path)) {
      return { kind: 'git', repoUrl: source.path };
    }
  }
  return record.source === 'zip-url' && source.kind === 'zip-url' ? source : undefined;
}

function isNewerPluginVersion(record: PluginRecord, version: string | undefined): boolean {
  const installed = record.manifest?.version;
  if (installed === undefined || version === undefined || !valid(installed) || !valid(version)) {
    throw new Error2(
      ErrorCodes.PLUGIN_LOAD_FAILED,
      `Cannot compare manifest versions for plugin "${record.id}": installed ${installed ?? '(missing)'}, remote ${version ?? '(missing)'}`,
      { details: { pluginId: record.id, installed, version } },
    );
  }
  return gt(version, installed);
}

async function checkGitUpdate(record: PluginRecord): Promise<PluginUpdateStatus> {
  const status = await checkGitRef(record);
  if (!status.updateAvailable || record.git?.subpath === undefined) return status;
  return { ...status, updateAvailable: await hasGitSubpathChanged(record, record.git) };
}

async function checkGitRef(record: PluginRecord): Promise<PluginUpdateStatus> {
  const git = record.git;
  if (git === undefined) {
    throw new BugIndicatingError(`Plugin "${record.id}" has no Git metadata`);
  }
  const current = git.ref;
  if (current.kind === 'tag' || current.kind === 'sha') {
    return {
      id: record.id,
      source: 'git',
      current,
      latest: current,
      displayVersion: current.value,
      updateAvailable: false,
    };
  }
  const latestSha = await resolveRemoteGitBranchSha(git.repoUrl, current.value);
  return {
    id: record.id,
    source: 'git',
    current,
    latest: current,
    displayVersion: latestSha.slice(0, 12),
    updateAvailable: git.installedSha?.toLowerCase() !== latestSha,
  };
}

async function hasGitSubpathChanged(
  record: PluginRecord,
  git: PluginGitMetadata,
): Promise<boolean> {
  if (git.subpath === undefined) return true;
  const tmpCheckout = await mkdtemp(path.join(tmpdir(), 'kimi-plugin-git-check-'));
  try {
    const checkedOut = await checkoutGitSource(
      {
        kind: 'git',
        repoUrl: git.repoUrl,
        ref: git.ref.value,
        subpath: git.subpath,
      },
      tmpCheckout,
    );
    const remoteParsed = await parseManifest(checkedOut.pluginRoot);
    const remoteVersion = remoteParsed.manifest?.version ?? '';
    const localVersion = record.manifest?.version ?? '';
    if (remoteVersion !== localVersion && record.locallyModified !== true) {
      return true;
    }
    const [remoteDigest, baselineDigest] = await Promise.all([
      computePluginDirectoryDigest(checkedOut.pluginRoot),
      record.installedContentHash !== undefined
        ? Promise.resolve(record.installedContentHash)
        : computePluginDirectoryDigest(record.root),
    ]);
    if (remoteDigest === baselineDigest) {
      return false;
    }
    return true;
  } finally {
    await rm(tmpCheckout, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(
      () => undefined,
    );
  }
}

function nextPluginUpdatedAt(previousIso?: string): string {
  const nowMs = Date.now();
  const prevMs = previousIso === undefined ? NaN : Date.parse(previousIso);
  const effectiveMs = Number.isFinite(prevMs) && nowMs <= prevMs ? prevMs + 1 : nowMs;
  return new Date(effectiveMs).toISOString();
}

export async function computePluginDirectoryDigest(rootDir: string): Promise<string> {
  const hash = createHash('sha256');

  async function walk(currentDir: string, relPrefix: string): Promise<void> {
    const entries = await readdir(currentDir, { withFileTypes: true });
    const sorted = [...entries].toSorted((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of sorted) {
      if (entry.name === '.git') continue;
      const relPosix = relPrefix === '' ? entry.name : `${relPrefix}/${entry.name}`;
      const fullPath = path.join(currentDir, entry.name);
      const st = await lstat(fullPath);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        hash.update(`D:${relPosix}\0`);
        await walk(fullPath, relPosix);
      } else if (st.isFile()) {
        const bytes = await readFile(fullPath);
        hash.update(`F:${relPosix}\0${bytes.byteLength}\0`);
        hash.update(bytes);
      }
    }
  }

  await walk(rootDir, '');
  return hash.digest('hex');
}

async function computeLocallyModified(
  rootDir: string,
  installedContentHash: string | undefined,
): Promise<boolean> {
  if (installedContentHash === undefined || installedContentHash.length === 0) {
    return false;
  }
  try {
    const currentHash = await computePluginDirectoryDigest(rootDir);
    return currentHash !== installedContentHash;
  } catch {
    return false;
  }
}

async function checkGithubUpdate(record: PluginRecord): Promise<PluginUpdateStatus> {
  const { latest, displayVersion, target } = await probeGithubUpdate(record);
  return {
    id: record.id,
    source: 'github',
    current: record.github?.ref,
    latest,
    displayVersion,
    updateAvailable: target !== undefined,
  };
}

async function probeGithubUpdate(record: PluginRecord): Promise<{
  latest: PluginGithubMetadata['ref'];
  displayVersion: string;
  target?: PluginGithubMetadata['ref'];
}> {
  const github = record.github;
  if (github === undefined)
    throw new BugIndicatingError(`Plugin "${record.id}" has no GitHub metadata`);
  const current = github.ref;
  const pinned = explicitGithubRef(record);
  if (pinned?.kind === 'tag' || pinned?.kind === 'sha') {
    return { latest: current, displayVersion: current.value };
  }

  if (pinned === undefined) {
    const { ref, displayVersion } = await resolveGithubSource({
      kind: 'github',
      owner: github.owner,
      repo: github.repo,
    });
    if (current.kind !== ref.kind || current.value !== ref.value) {
      return { latest: ref, displayVersion, target: ref };
    }
  }

  const sha = await resolveGithubCommitSha(github.owner, github.repo, pinned?.value ?? current.value);
  return {
    latest: current,
    displayVersion: pinned === undefined ? current.value : sha.slice(0, 12),
    target: github.installedSha === sha ? undefined : { kind: 'sha', value: sha },
  };
}

function explicitGithubRef(record: PluginRecord): PluginGithubMetadata['ref'] | undefined {
  const fallback =
    record.github?.ref.kind === 'sha' ||
    (record.github?.ref.kind === 'branch' && record.github.ref.value !== 'HEAD')
      ? record.github.ref
      : undefined;
  if (record.originalSource === undefined) return fallback;
  try {
    const source = resolveInstallSource(record.originalSource);
    return source.kind === 'github' ? source.ref : fallback;
  } catch {
    return fallback;
  }
}

function pluginNotFound(id: string): Error2 {
  return new Error2(PluginErrors.codes.PLUGIN_NOT_FOUND, `Plugin "${id}" is not installed`, {
    details: { id },
  });
}

async function normalizeInstallRoot(rootPath: string): Promise<string> {
  const trimmed = rootPath.trim();
  if (!path.isAbsolute(trimmed)) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Plugin root must be an absolute path (got "${rootPath}")`,
      { details: { path: rootPath } },
    );
  }
  let resolved: string;
  try {
    resolved = await realpath(trimmed);
  } catch (error) {
    throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `Plugin root does not exist: ${trimmed}`, {
      cause: error,
      details: { path: trimmed },
    });
  }
  if (!(await stat(resolved)).isDirectory()) {
    throw new Error2(ErrorCodes.VALIDATION_FAILED, `Plugin root is not a directory: ${trimmed}`, {
      details: { path: trimmed },
    });
  }
  return resolved;
}

// Plugin names cannot contain "~", so "<id>~<suffix>" is never another plugin's folder.
const MANAGED_COPY_SEPARATOR = '~';

// A plugin's MCP server runs inside the plugin folder, and Windows refuses to move or delete a
// folder that a running process uses as its working directory.
function isFolderInUse(error: unknown): boolean {
  if (process.platform !== 'win32') return false;
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
}

async function listManagedCopies(managedDir: string, id: string): Promise<string[]> {
  const names = await readdir(managedDir).catch(() => []);
  return names
    .filter((name) => name === id || name.startsWith(`${id}${MANAGED_COPY_SEPARATOR}`))
    .map((name) => path.join(managedDir, name));
}

async function removeUnusedManagedCopies(currentRoot: string, id: string): Promise<void> {
  const managedDir = path.dirname(currentRoot);
  for (const root of await listManagedCopies(managedDir, id)) {
    if (root === currentRoot) continue;
    const discarded = path.join(managedDir, `${id}${MANAGED_COPY_SEPARATOR}unused-${randomUUID().slice(0, 8)}`);
    try {
      // Moving first keeps a copy that is still in use whole; a later update removes it.
      await rename(root, discarded);
      await rm(discarded, { recursive: true, force: true });
    } catch {}
  }
}

async function copyPluginToManagedRoot(
  kimiHomeDir: string,
  id: string,
  sourceRoot: string,
): Promise<ManagedPluginCopy> {
  const managedRoot = path.join(kimiHomeDir, 'plugins', 'managed', id);
  const managedDir = path.dirname(managedRoot);
  await mkdir(managedDir, { recursive: true });
  const stagingRoot = await mkdtemp(path.join(managedDir, `${id}-`));
  const previousRoot = `${stagingRoot}-previous`;
  let publishedRoot = managedRoot;
  let movedPreviousRoot = false;
  let published = false;
  try {
    await cp(sourceRoot, stagingRoot, { recursive: true });
    try {
      await rename(managedRoot, previousRoot);
      movedPreviousRoot = true;
    } catch (error) {
      if (isFolderInUse(error)) {
        publishedRoot = `${managedRoot}${MANAGED_COPY_SEPARATOR}${randomUUID().slice(0, 8)}`;
      } else if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }
    await rename(stagingRoot, publishedRoot);
    published = true;
    return {
      root: await realpath(publishedRoot),
      previousRoot: movedPreviousRoot ? previousRoot : undefined,
    };
  } catch (error) {
    await rm(published ? publishedRoot : stagingRoot, { recursive: true, force: true });
    if (movedPreviousRoot) await rename(previousRoot, managedRoot);
    throw error;
  }
}

async function rollbackManagedPluginCopy(copy: ManagedPluginCopy): Promise<void> {
  await rm(copy.root, { recursive: true, force: true });
  if (copy.previousRoot !== undefined) {
    await rename(copy.previousRoot, copy.root);
  }
}

async function recordFrom(input: {
  id: string;
  root: string;
  enabled: boolean;
  installedAt: string;
  updatedAt?: string;
  installedContentHash?: string;
  locallyModified?: boolean;
  originalSource?: string;
  capabilities?: PluginCapabilityState;
  github?: PluginGithubMetadata;
  git?: PluginGitMetadata;
  source?: PluginSource;
  origin: PluginOrigin;
  catalogId?: string;
  marketplaceSource?: string;
  managed?: boolean;
  parsed: ParsedManifestResult;
  requiredSkill?: string;
  discoverSkills: (roots: readonly SkillRoot[]) => Promise<SkillDiscoveryResult>;
}): Promise<PluginRecord> {
  const { parsed } = input;
  const hasError = parsed.diagnostics.some((d) => d.severity === 'error');
  const state = hasError || parsed.manifest === undefined ? 'error' : 'ok';
  if (input.requiredSkill !== undefined && state === 'error') {
    const message =
      parsed.diagnostics.find((diagnostic) => diagnostic.severity === 'error')?.message ??
      'manifest is unavailable';
    throw new Error2(
      ErrorCodes.PLUGIN_LOAD_FAILED,
      `Plugin "${input.id}" has an unhealthy manifest: ${message}`,
      { details: { pluginId: input.id, diagnostics: parsed.diagnostics } },
    );
  }
  const discovered = await discoverPluginSkills(input.id, parsed.manifest, input.discoverSkills);
  const staticAgents = await discoverPluginStaticAgents(parsed.manifest?.agents);
  if (
    input.requiredSkill !== undefined &&
    !discovered.skills.some(
      (skill) => skill.name === input.requiredSkill && skill.plugin?.id === input.id,
    )
  ) {
    throw new Error2(
      ErrorCodes.PLUGIN_LOAD_FAILED,
      `Plugin "${input.id}" does not provide required skill "${input.requiredSkill}"`,
      {
        details: {
          pluginId: input.id,
          requiredSkill: input.requiredSkill,
          discoveredSkills: discovered.skills.map((skill) => skill.name),
        },
      },
    );
  }
  return {
    id: input.id,
    root: input.root,
    source: input.source ?? 'local-path',
    origin: input.origin,
    catalogId: input.catalogId,
    marketplaceSource: input.marketplaceSource,
    enabled: input.enabled,
    state,
    installedAt: input.installedAt,
    updatedAt: input.updatedAt,
    ...(input.installedContentHash !== undefined
      ? { installedContentHash: input.installedContentHash }
      : {}),
    ...(input.locallyModified === true ? { locallyModified: true } : {}),
    originalSource: input.originalSource,
    capabilities: input.capabilities,
    github: input.github,
    git: input.git,
    skills: discovered.skills.map((skill) => {
      const override = parsed.manifest?.interface?.skillOverrides?.[path.basename(skill.dir)];
      return {
        name: skill.name,
        displayName: override?.displayName,
        description: override?.description ?? skill.description,
        overrideKey: path.basename(skill.dir),
      };
    }),
    ...(staticAgents.length > 0 ? { staticAgents } : {}),
    skillCount: discovered.skills.length,
    manifest: parsed.manifest,
    interfaceLocales: parsed.interfaceLocales,
    manifestKind: parsed.manifestKind,
    manifestPath: parsed.manifestPath,
    shadowedManifestPath: parsed.shadowedManifestPath,
    diagnostics: parsed.diagnostics,
    skillInstructions: parsed.manifest?.skillInstructions,
    managed: input.managed,
  };
}

async function discoverPluginStaticAgents(
  agentDirs: readonly string[] | undefined,
): Promise<readonly PluginStaticAgentInfo[]> {
  if (agentDirs === undefined || agentDirs.length === 0) return [];
  const byName = new Map<string, PluginStaticAgentInfo>();

  async function walk(dirPath: string, depth: number): Promise<void> {
    if (depth > 8) return;
    let entries;
    try {
      entries = await readdir(dirPath, { withFileTypes: true });
    } catch {
      return;
    }
    const sorted = [...entries].toSorted((a, b) => a.name.localeCompare(b.name));
    for (const entry of sorted) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const entryPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        await walk(entryPath, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        try {
          const text = await readFile(entryPath, 'utf8');
          const parsed = parseAgentFileText({ path: entryPath, source: 'plugin', text });
          if (!byName.has(parsed.name)) {
            byName.set(parsed.name, { name: parsed.name, description: parsed.description });
          }
        } catch {
        }
      }
    }
  }

  for (const dir of agentDirs) {
    await walk(dir, 0);
  }
  return [...byName.values()].toSorted((a, b) => a.name.localeCompare(b.name));
}

function isMcpServerAllowedByLocalTrust(config: McpServerConfig, localTrusted: boolean): boolean {
  if (config.transport === 'http' || config.transport === 'sse') return true;
  return localTrusted;
}

function serializeInterfaceLocales(
  locales: Readonly<Record<string, PluginLocaleEntry>> | undefined,
): Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined {
  if (locales === undefined) return undefined;
  const out: Record<string, Readonly<Record<string, unknown>>> = {};
  let hasEntries = false;
  for (const [localeKey, entry] of Object.entries(locales)) {
    const dict: Record<string, unknown> = { ...entry.messages };
    if (entry.displayName !== undefined) dict['displayName'] = entry.displayName;
    if (entry.description !== undefined) dict['description'] = entry.description;
    if (entry.shortDescription !== undefined) dict['shortDescription'] = entry.shortDescription;
    if (entry.longDescription !== undefined) dict['longDescription'] = entry.longDescription;
    if (entry.ui?.pages !== undefined) {
      dict['pages'] =
        typeof dict['pages'] === 'object' && dict['pages'] !== null && !Array.isArray(dict['pages'])
          ? { ...(dict['pages'] as Record<string, unknown>), ...entry.ui.pages }
          : { ...entry.ui.pages };
    }
    if (entry.ui?.panels !== undefined) {
      dict['panels'] =
        typeof dict['panels'] === 'object' && dict['panels'] !== null && !Array.isArray(dict['panels'])
          ? { ...(dict['panels'] as Record<string, unknown>), ...entry.ui.panels }
          : { ...entry.ui.panels };
    }
    if (entry.ui?.sessionCards !== undefined) {
      dict['sessionCards'] =
        typeof dict['sessionCards'] === 'object' &&
        dict['sessionCards'] !== null &&
        !Array.isArray(dict['sessionCards'])
          ? { ...(dict['sessionCards'] as Record<string, unknown>), ...entry.ui.sessionCards }
          : { ...entry.ui.sessionCards };
    }
    if (entry.ui?.marketplaces !== undefined) {
      dict['marketplaces'] =
        typeof dict['marketplaces'] === 'object' &&
        dict['marketplaces'] !== null &&
        !Array.isArray(dict['marketplaces'])
          ? { ...(dict['marketplaces'] as Record<string, unknown>), ...entry.ui.marketplaces }
          : { ...entry.ui.marketplaces };
    }
    if (entry.ui?.settings !== undefined) {
      dict['settings'] =
        typeof dict['settings'] === 'object' &&
        dict['settings'] !== null &&
        !Array.isArray(dict['settings'])
          ? { ...(dict['settings'] as Record<string, unknown>), ...entry.ui.settings }
          : { ...entry.ui.settings };
    }
    if (Object.keys(dict).length > 0) {
      out[localeKey] = dict;
      hasEntries = true;
    }
  }
  return hasEntries ? out : undefined;
}

function recordToSummary(record: PluginRecord, locale?: string): PluginSummary {
  const localized = pluginInterfaceForLocale(record, locale);
  const interfaceLocales = serializeInterfaceLocales(record.interfaceLocales);
  return {
    id: record.id,
    managed: record.managed,
    displayName:
      localized?.displayName ??
      record.manifest?.displayName ??
      record.manifest?.interface?.displayName ??
      record.id,
    description:
      localized?.description ??
      localized?.shortDescription ??
      localized?.longDescription ??
      record.manifest?.description,
    shortDescription: localized?.shortDescription ?? record.manifest?.interface?.shortDescription,
    longDescription: localized?.longDescription ?? record.manifest?.interface?.longDescription,
    version: record.manifest?.version,
    enabled: record.enabled,
    state: record.state,
    skillCount: record.skillCount,
    mcpServerCount: Object.keys(record.manifest?.mcpServers ?? {}).length,
    enabledMcpServerCount: pluginMcpServersInfo(record).filter((server) => server.enabled).length,
    hookCount: record.manifest?.hooks?.length ?? 0,
    commandCount: record.manifest?.commands?.length ?? 0,
    ...(record.manifest?.backend !== undefined ? { hasBackend: true } : {}),
    hasErrors: record.diagnostics.some((d) => d.severity === 'error'),
    diagnostics: record.diagnostics,
    source: record.source,
    origin: record.origin,
    catalogId: record.catalogId,
    installedAt: record.installedAt,
    ...(record.updatedAt !== undefined ? { updatedAt: record.updatedAt } : {}),
    ...(record.locallyModified === true ? { locallyModified: true } : {}),
    originalSource: record.originalSource,
    ...(resolvePluginUpdateSource(record) !== undefined ? { canCheckUpdates: true } : {}),
    github: record.github,
    ...(record.staticAgents !== undefined && record.staticAgents.length > 0
      ? { staticAgents: record.staticAgents }
      : {}),
    icon: record.manifest?.icon,
    trustLevel: record.manifest?.trustLevel ?? 'sandbox',
    ui: localizeUiManifest(record.manifest?.ui, localized),
    ...(interfaceLocales !== undefined ? { interfaceLocales } : {}),
  };
}

function pluginHooksInfo(hooks: readonly HookDefConfig[] | undefined): HookDefConfig[] | undefined {
  if (hooks === undefined || hooks.length === 0) return undefined;
  return hooks.map((hook) => ({
    event: hook.event,
    ...(hook.matcher !== undefined ? { matcher: hook.matcher } : {}),
    command: hook.command,
    ...(hook.timeout !== undefined ? { timeout: hook.timeout } : {}),
  }));
}

function recordToInfo(
  record: PluginRecord,
  locale?: string,
  localTrusted = true,
): PluginInfo {
  const hooks = pluginHooksInfo(record.manifest?.hooks);
  const backend = pluginBackendInfo(record.manifest?.backend, record.enabled && localTrusted);
  return {
    ...recordToSummary(record, locale),
    root: record.root,
    installedAt: record.installedAt,
    updatedAt: record.updatedAt,
    manifestKind: record.manifestKind,
    manifestPath: record.manifestPath,
    manifest: record.manifest,
    skills: pluginSkillsInfo(record, locale),
    mcpServers: pluginMcpServersInfo(record, locale),
    ...(hooks !== undefined ? { hooks } : {}),
    ...(backend !== undefined ? { backend } : {}),
    shadowedManifestPath: record.shadowedManifestPath,
    diagnostics: record.diagnostics,
  };
}

function pluginBackendInfo(
  backend: PluginBackendConfig | undefined,
  enabled: boolean,
): PluginBackendInfo | undefined {
  if (backend === undefined) return undefined;
  const envKeys = backend.env === undefined ? undefined : Object.keys(backend.env).toSorted();
  return {
    entry: backend.entry,
    enabled,
    ...(envKeys !== undefined && envKeys.length > 0 ? { envKeys } : {}),
  };
}

function pluginCapabilities(
  record: PluginInspection,
  locale?: string,
): PluginCapabilities {
  const localized = pluginInterfaceForLocale(record, locale);
  const displayName =
    localized?.displayName ??
    record.manifest?.displayName ??
    record.manifest?.interface?.displayName ??
    record.manifest?.ui?.displayName ??
    record.id;
  const description =
    localized?.description ??
    localized?.shortDescription ??
    localized?.longDescription ??
    record.manifest?.description;
  const icon = record.manifest?.icon ?? record.manifest?.ui?.icon;
  const hooks = pluginHooksInfo(record.manifest?.hooks);
  const backend = pluginBackendInfo(record.manifest?.backend, true);
  return {
    target: {
      id: record.id,
      displayName,
      ...(record.manifest?.version !== undefined ? { version: record.manifest.version } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(icon !== undefined ? { icon } : {}),
      hookCount: record.manifest?.hooks?.length ?? 0,
      ...(record.manifest?.backend !== undefined ? { hasBackend: true } : {}),
    },
    skills: pluginSkillsInfo(record, locale),
    mcpServers: pluginMcpServersInfo(record, locale),
    ...(hooks !== undefined ? { hooks } : {}),
    ...(backend !== undefined ? { backend } : {}),
    ...(record.staticAgents !== undefined && record.staticAgents.length > 0
      ? { staticAgents: record.staticAgents }
      : {}),
    trustLevel: record.manifest?.trustLevel ?? 'sandbox',
    ui: localizeUiManifest(record.manifest?.ui, localized),
  };
}

function localizeUiManifest(
  ui: PluginUiManifest | undefined,
  localized: PluginLocaleEntry | undefined,
): PluginUiManifest | undefined {
  if (ui === undefined || localized === undefined) return ui;
  const overrides = localized.ui;
  const retitle = <T extends { readonly id: string; readonly title: string }>(
    items: readonly T[] | undefined,
    titles: Readonly<Record<string, string>> | undefined,
  ): readonly T[] | undefined =>
    items === undefined || titles === undefined
      ? items
      : items.map((item) => {
          const title = titles[item.id];
          return title === undefined ? item : { ...item, title };
        });
  const settingOverrides = overrides?.settings;
  return {
    ...ui,
    ...(localized.displayName !== undefined && ui.displayName !== undefined
      ? { displayName: localized.displayName }
      : {}),
    ...(ui.pages !== undefined ? { pages: retitle(ui.pages, overrides?.pages) } : {}),
    ...(ui.panels !== undefined ? { panels: retitle(ui.panels, overrides?.panels) } : {}),
    ...(ui.sessionCards !== undefined
      ? { sessionCards: retitle(ui.sessionCards, overrides?.sessionCards) }
      : {}),
    ...(ui.marketplaces !== undefined
      ? { marketplaces: retitle(ui.marketplaces, overrides?.marketplaces) }
      : {}),
    ...(ui.settings !== undefined && settingOverrides !== undefined
      ? {
          settings: ui.settings.map((setting) => {
            const override = settingOverrides[setting.key];
            if (override === undefined) return setting;
            return {
              ...setting,
              ...(override.title !== undefined ? { title: override.title } : {}),
              ...(override.description !== undefined ? { description: override.description } : {}),
            };
          }),
        }
      : {}),
  };
}

function pluginSkillsInfo(record: PluginInspection, locale?: string): readonly PluginSkillInfo[] {
  const localized = pluginInterfaceForLocale(record, locale);
  return (record.skills ?? []).map((skill) => {
    const override = localized?.skillOverrides?.[skill.overrideKey];
    return {
      name: skill.name,
      displayName: override?.displayName ?? skill.displayName,
      description: override?.description ?? skill.description,
    };
  });
}

function pluginInterfaceForLocale(
  record: PluginInspection,
  locale?: string,
): PluginLocaleEntry | undefined {
  if (locale === undefined) return undefined;
  const entries = Object.entries(record.interfaceLocales ?? {}).map(
    ([key, value]) => [normalizedLocale(key), value] as const,
  );
  const normalized = normalizedLocale(locale);
  const base = normalized.split('-')[0];
  const exact = entries.find(([key]) => key === normalized);
  if (exact !== undefined) return exact[1];
  if (base !== normalized) {
    const baseEntry = entries.find(([key]) => key === base);
    if (baseEntry !== undefined) return baseEntry[1];
  }
  const defaultLocale = record.manifest?.interface?.defaultLocale;
  if (defaultLocale !== undefined && normalizedLocale(defaultLocale).split('-')[0] === base) {
    const normalizedDefault = normalizedLocale(defaultLocale);
    return entries.find(([key]) => key === normalizedDefault)?.[1];
  }
  return entries
    .filter(([key]) => key.split('-')[0] === base)
    .toSorted(([a], [b]) => a.localeCompare(b))[0]?.[1];
}

function normalizedLocale(value: string): string {
  return value.replaceAll('_', '-').toLowerCase();
}

function isMcpServerEnabled(record: PluginInspection, name: string, config: McpServerConfig): boolean {
  return record.capabilities?.mcpServers?.[name]?.enabled ?? config.enabled !== false;
}

function pluginMcpServersInfo(record: PluginInspection, locale?: string): readonly PluginMcpServerInfo[] {
  const localized = pluginInterfaceForLocale(record, locale);
  return Object.entries(record.manifest?.mcpServers ?? {})
    .map(([name, config]) => pluginMcpServerInfo(record, name, config, localized))
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

function pluginMcpServerInfo(
  record: PluginInspection,
  name: string,
  config: McpServerConfig,
  localized?: PluginInterface,
): PluginMcpServerInfo {
  const baseOverride = record.manifest?.interface?.mcpOverrides?.[name];
  const override = localized?.mcpOverrides?.[name];
  const presentation = {
    displayName: override?.displayName ?? baseOverride?.displayName,
    description: override?.description ?? baseOverride?.description,
    iconUrl: override?.iconUrl ?? baseOverride?.iconUrl,
  };
  if (config.transport === 'http' || config.transport === 'sse') {
    return {
      name,
      ...presentation,
      runtimeName: pluginMcpRuntimeName(record.id, name),
      enabled: isMcpServerEnabled(record, name, config),
      transport: config.transport,
      url: config.url,
      headerKeys: config.headers === undefined ? undefined : Object.keys(config.headers).toSorted(),
    };
  }
  return {
    name,
    ...presentation,
    runtimeName: pluginMcpRuntimeName(record.id, name),
    enabled: isMcpServerEnabled(record, name, config),
    transport: 'stdio',
    command: config.command,
    args: config.args,
    cwd: config.cwd,
    envKeys: config.env === undefined ? undefined : Object.keys(config.env).toSorted(),
  };
}

export function pluginMcpRuntimeName(pluginId: string, serverName: string): string {
  return `plugin-${pluginId}:${serverName}`;
}

export function parsePluginMcpRuntimeName(
  runtimeName: string,
): { readonly pluginId: string; readonly serverName: string } | undefined {
  if (!runtimeName.startsWith('plugin-')) return undefined;
  const rest = runtimeName.slice('plugin-'.length);
  const sep = rest.indexOf(':');
  if (sep <= 0 || sep >= rest.length - 1) return undefined;
  return {
    pluginId: rest.slice(0, sep),
    serverName: rest.slice(sep + 1),
  };
}

const KIMI_NODE_FALLBACK_SUBCOMMAND = '__plugin_run_node';

function withMcpServerEnabled(config: McpServerConfig, enabled: boolean): McpServerConfig {
  return { ...config, enabled };
}

function buildPluginBackendRuntimeEntry(input: {
  readonly backend: PluginBackendConfig;
  readonly pluginId: string;
  readonly pluginRoot: string;
  readonly kimiHomeDir: string;
  readonly enabled: boolean;
  readonly bundledNodePath?: string;
  readonly allowBundledNode: boolean;
  readonly managed?: boolean;
}): PluginBackendRuntimeEntry {
  const { backend, pluginId, pluginRoot, kimiHomeDir, enabled } = input;
  const pluginDataDir = resolvePluginDataDirPath(kimiHomeDir, pluginId);
  if (enabled) {
    ensurePluginDataDirSync(kimiHomeDir, pluginDataDir);
  }
  const baseEnv: Record<string, string> = {
    ...backend.env,
    KIMI_CODE_HOME: kimiHomeDir,
    KIMI_PLUGIN_ROOT: pluginRoot,
    KIMI_PLUGIN_DATA_DIR: pluginDataDir,
  };
  const trimmedBundledNode = input.bundledNodePath?.trim();
  const buildEntry = (
    command: string,
    args: readonly string[],
    extraEnv: Readonly<Record<string, string>>,
  ): PluginBackendRuntimeEntry => ({
    pluginId,
    pluginRoot,
    entry: backend.entry,
    resolvedEntry: backend.resolvedEntry,
    enabled,
    command,
    args,
    cwd: pluginRoot,
    env: { ...baseEnv, ...extraEnv },
    ...(input.managed !== undefined ? { managed: input.managed } : {}),
  });

  if (input.allowBundledNode && isKimiNativeBinary() && !trimmedBundledNode && !isElectron()) {
    return buildEntry(process.execPath, [KIMI_NODE_FALLBACK_SUBCOMMAND, backend.resolvedEntry], {
      [KIMI_PLUGIN_BACKEND_MODULE_ENV]: '1',
      [KIMI_PLUGIN_BACKEND_ENTRY_ENV]: backend.resolvedEntry,
    });
  }

  const runnerPath = enabled
    ? ensurePluginBackendRunnerScriptSync(kimiHomeDir)
    : resolvePluginBackendRunnerScriptPath(kimiHomeDir);
  const useBundledNode =
    input.allowBundledNode && trimmedBundledNode !== undefined && trimmedBundledNode.length > 0;
  const runAsElectronNode = useBundledNode || (input.allowBundledNode && isElectron());

  return buildEntry(
    useBundledNode ? trimmedBundledNode : process.execPath,
    [runnerPath, backend.resolvedEntry],
    {
      ...(runAsElectronNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
      [KIMI_PLUGIN_BACKEND_RUNNER_STANDALONE_ENV]: '1',
      [KIMI_PLUGIN_BACKEND_ENTRY_ENV]: backend.resolvedEntry,
    },
  );
}

function withPluginMcpRuntime(input: {
  readonly config: McpServerConfig;
  readonly pluginId: string;
  readonly pluginRoot: string;
  readonly kimiHomeDir: string;
  readonly ensureDataDir: boolean;
  readonly bundledNodePath?: string;
  readonly allowBundledNode: boolean;
}): McpServerConfig {
  const { config, pluginId, pluginRoot, kimiHomeDir } = input;
  if (config.transport === 'http' || config.transport === 'sse') return config;

  const pluginDataDir = resolvePluginDataDirPath(kimiHomeDir, pluginId);
  if (input.ensureDataDir) {
    ensurePluginDataDirSync(kimiHomeDir, pluginDataDir);
  }

  const env = {
    ...config.env,
    KIMI_CODE_HOME: kimiHomeDir,
    KIMI_PLUGIN_ROOT: pluginRoot,
    KIMI_PLUGIN_DATA_DIR: pluginDataDir,
  };

  const trimmedBundledNode = input.bundledNodePath?.trim();

  if (
    config.command === 'node' &&
    input.allowBundledNode &&
    trimmedBundledNode !== undefined &&
    trimmedBundledNode.length > 0
  ) {
    return {
      ...config,
      command: trimmedBundledNode,
      args: config.args ?? [],
      cwd: config.cwd ?? pluginRoot,
      env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
    };
  }

  if (config.command === 'node' && input.allowBundledNode && isElectron()) {
    return {
      ...config,
      command: process.execPath,
      args: config.args ?? [],
      cwd: config.cwd ?? pluginRoot,
      env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
    };
  }

  if (config.command === 'node' && input.allowBundledNode && isKimiNativeBinary()) {
    return {
      ...config,
      command: process.execPath,
      args: [KIMI_NODE_FALLBACK_SUBCOMMAND, ...(config.args ?? [])],
      cwd: config.cwd ?? pluginRoot,
      env,
    };
  }

  return { ...config, cwd: config.cwd ?? pluginRoot, env };
}

function ensurePluginDataDirSync(kimiHomeDir: string, pluginDataDir: string): void {
  try {
    const parentDir = path.join(kimiHomeDir, 'plugin-data');
    mkdirSync(path.join(pluginDataDir, 'global'), { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') {
      chmodSync(parentDir, 0o700);
      chmodSync(pluginDataDir, 0o700);
    }
  } catch {}
}

function isElectron(): boolean {
  return typeof process.versions['electron'] === 'string';
}

function isKimiNativeBinary(): boolean {
  return !path.basename(process.execPath).toLowerCase().startsWith('node');
}

async function discoverPluginSkills(
  pluginId: string,
  manifest: PluginRecord['manifest'],
  discoverSkills: (roots: readonly SkillRoot[]) => Promise<SkillDiscoveryResult>,
): Promise<SkillDiscoveryResult> {
  const dirs = manifest?.skills ?? [];
  if (dirs.length === 0) {
    return { skills: [], variants: [], skipped: [], scannedRoots: [], scannedDirectories: [] };
  }
  const roots: SkillRoot[] = dirs.map((dir) => ({
    path: dir,
    source: 'extra',
    plugin: { id: pluginId, instructions: manifest?.skillInstructions },
    scanMode: manifest?.rootSkillFallback ? 'root-skill-only' : undefined,
  }));
  return discoverSkills(roots);
}
