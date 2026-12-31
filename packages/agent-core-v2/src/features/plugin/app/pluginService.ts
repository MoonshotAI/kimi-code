import { type LiveRef, ref } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { AsyncEmitter, Emitter, type Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { parseBooleanEnv } from '#/_base/utils/env';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IFlagService } from '#/app/flag/flag';
import { IManagedPolicyService } from '#/app/managedPolicy/managedPolicy';
import { IMcpOAuthService } from '#/features/mcp/app/mcpConfig/oauthService';
import { IRegionService } from '#/features/serviceRegion/serviceRegion';
import type { PluginToggleEvent } from '#/app/telemetry/events';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { BugIndicatingError, Error2, ErrorCodes, PluginErrors } from '#/errors';
import type { HookDef } from '#/features/externalHooks/internal/types';
import { ISkillDiscovery } from '#/features/skill/catalog/skillDiscovery';
import type { SkillRoot } from '#/features/skill/catalog/types';
import type { McpServerConfig } from '#/mcpCore/config-schema';
import type { McpOAuthService } from '#/mcpCore/oauth/service';
import { KIMI_CODE_PROVIDER_NAME } from '@moonshot-ai/kimi-code-account';

import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { PluginAvailabilityStore, pluginAvailabilitySourceKey } from './availability';
import { UI_PLUGINS_FLAG_ENV, UI_PLUGINS_FLAG_ID } from './flag';
import { PluginManager } from './manager';
import {
    pluginClientForIdentity,
    type PluginClient,
    type PluginMarketplace,
} from './marketplace';
import {
    PluginMarketplaceService,
    type MarketplacePluginInstall,
} from './marketplaceService';
import {
    IPluginService,
    type ExportPluginPackageInput,
    type GetPluginInfoInput,
    type ListPluginsInput,
    type InstallPluginInput,
    type PreviewPluginInput,
    type ReloadInstalledPluginInput,
    type RemovePluginInput,
    type SetPluginEnabledInput,
    type SetPluginMcpServerEnabledInput,
} from './plugin';
import {
  type EnabledPluginSessionStart,
  type EnabledPluginSystemPrompt,
  type ExportedPluginPackage,
  type PluginAgentRoot,
  type PluginBackendRuntimeEntry,
  type PluginCapabilities,
  type PluginCommandDef,
  type PluginDiagnostic,
  type PluginInfo,
  type PluginMcpServerEntry,
  type PluginMutation,
  type PluginMutationSummary,
  type PluginReloadEvent,
  type PluginSummary,
  type PluginUpdateStatus,
  type ReloadSummary,
  normalizePluginId,
} from './types';
import {
  IPluginUiGovernanceService,
  PluginUiGovernanceManager,
} from './uiGovernance';

const KIMI_CODE_BASE_URL_ENV = 'KIMI_CODE_BASE_URL';
const KIMI_CODE_OAUTH_HOST_ENV = 'KIMI_CODE_OAUTH_HOST';
const KIMI_OAUTH_HOST_ENV = 'KIMI_OAUTH_HOST';
const HOST_IDENTITY_ENV_BY_HEADER: Readonly<Record<string, string>> = {
  'X-Msh-Platform': 'KIMI_MSH_PLATFORM',
  'X-Msh-Version': 'KIMI_MSH_VERSION',
  'X-Msh-Device-Name': 'KIMI_MSH_DEVICE_NAME',
  'X-Msh-Device-Model': 'KIMI_MSH_DEVICE_MODEL',
  'X-Msh-Os-Version': 'KIMI_MSH_OS_VERSION',
  'X-Msh-Device-Id': 'KIMI_MSH_DEVICE_ID',
};
const NO_ABORT = new AbortController().signal;

interface PluginReloadNotification {
  readonly summary: ReloadSummary;
  readonly delivery: Promise<void>;
}

interface PluginMutationOutcome<T> {
  readonly result: T;
  readonly notification: PluginReloadNotification;
}

export interface ResolvedMarketplacePluginInstallOptions {
  readonly resolved: MarketplacePluginInstall;
  readonly requiredSkill?: string;
}

export class PluginService extends Service implements IPluginService {
  declare readonly _serviceBrand: undefined;

  private readonly homeDir: string;
  private readonly envBaseUrl: string | undefined;
  private readonly envOAuthHost: string | undefined;
  private readonly hostIdentityEnv: Readonly<Record<string, string>>;
  private readonly manager: PluginManager;
  private readonly marketplace: PluginMarketplaceService;
  private readonly availability: PluginAvailabilityStore;
  private readonly fallbackGovernance: PluginUiGovernanceManager;
  private readonly client: PluginClient;
  private readonly platform: NodeJS.Platform;
  private initialLoadPromise: Promise<void> | undefined;
  private appliedAvailabilityGeneration = 0;
  private snapshotLoaded = false;
  private loadError: Error | undefined;
  private mutationQueue: Promise<void> = Promise.resolve();
  private readonly mcpSuspensions = new Map<string, number>();
  private readonly runtimeDiagnostics = new Map<string, readonly PluginDiagnostic[]>();
  private readonly onDidReloadEmitter = this._register(new AsyncEmitter<PluginReloadEvent>());
  private readonly onDidMutateEmitter = this._register(new Emitter<PluginMutationSummary>());
  private readonly onDidChangeDiagnosticsEmitter = this._register(
    new Emitter<{ readonly pluginId: string }>(),
  );

  readonly onDidReload: Event<PluginReloadEvent> = this.onDidReloadEmitter.event;
  readonly onDidMutate: Event<PluginMutationSummary> = this.onDidMutateEmitter.event;
  readonly onDidChangeDiagnostics: Event<{ readonly pluginId: string }> =
    this.onDidChangeDiagnosticsEmitter.event;

  constructor(
    @IBootstrapService bootstrap: IBootstrapService,
    @ISkillDiscovery discovery: ISkillDiscovery,
    @IProviderCatalogService private readonly providers: IProviderCatalogService,
    @IRegionService regions: IRegionService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IMcpOAuthService private readonly oauth: McpOAuthService,
    @ILogService private readonly log: ILogService,
    @IManagedPolicyService private readonly managedPolicy?: IManagedPolicyService,
    @ref(IPluginUiGovernanceService)
    private readonly uiGovernanceRef?: LiveRef<IPluginUiGovernanceService>,
    @ref(IFlagService)
    private readonly flagsRef?: LiveRef<IFlagService>,
  ) {
    super();
    this.homeDir = bootstrap.homeDir;
    this.envBaseUrl = bootstrap.getEnv(KIMI_CODE_BASE_URL_ENV);
    this.envOAuthHost =
      bootstrap.getEnv(KIMI_CODE_OAUTH_HOST_ENV) ?? bootstrap.getEnv(KIMI_OAUTH_HOST_ENV);
    this.hostIdentityEnv = hostIdentityEnvForPlugins(bootstrap);
    this.availability = new PluginAvailabilityStore(this.homeDir);
    this.fallbackGovernance = new PluginUiGovernanceManager(this.homeDir);
    this.client = pluginClientForIdentity(
      bootstrap.clientIdentity.platform,
      bootstrap.args.surface,
    );
    this.platform = bootstrap.platform;
    this.manager = this._register(
      new PluginManager({
        kimiHomeDir: this.homeDir,
        client: this.client,
        platform: this.platform,
        availability: this.availability,
        discoverSkills: (roots) => discovery.discover(roots),
        managedPlugins: () => this.managedPolicy?.managedPlugins ?? [],
        pluginsPolicy: () => this.managedPolicy?.policy.plugins ?? {},
        bundledNodePath: () =>
          bootstrap.getEnv('KIMI_BUNDLED_NODE_PATH') ?? process.env['KIMI_BUNDLED_NODE_PATH'],
        isLocalProcessTrusted: (pluginId, manifestUi, trustLevel) =>
          this.activeGovernance.isLocalProcessTrustedSync(pluginId, manifestUi, trustLevel),
        isUiPluginsEnabled: () => {
          const flags = this.flagsRef?.current;
          if (flags !== undefined) {
            return flags.enabled(UI_PLUGINS_FLAG_ID);
          }
          return (
            parseBooleanEnv(
              bootstrap.getEnv(UI_PLUGINS_FLAG_ENV) ?? process.env[UI_PLUGINS_FLAG_ENV],
            ) === true
          );
        },
        onAutoReloadPlugin: async (pluginId) => {
          if (this._store.isDisposed) return;
          await this.reloadPlugin({ id: pluginId, grantPermissions: true });
        },
      }),
    );
    this.marketplace = new PluginMarketplaceService(bootstrap, providers, regions, this.availability);
    const attachFlags = (flags: IFlagService): void => {
      if (typeof flags.onDidChangeFlags === 'function') {
        this._register(
          flags.onDidChangeFlags(() => {
            void this.manager.syncUiPluginWatchers();
          }),
        );
      }
      void this.manager.syncUiPluginWatchers();
    };
    if (this.flagsRef?.current !== undefined) {
      attachFlags(this.flagsRef.current);
    } else if (this.flagsRef !== undefined) {
      let flagsAttached = false;
      this._register(
        this.flagsRef.onDidChange(() => {
          if (!flagsAttached && this.flagsRef?.current !== undefined) {
            flagsAttached = true;
            attachFlags(this.flagsRef.current);
          }
        }),
      );
    }
    if (this.managedPolicy !== undefined) {
      this._register(
        this.managedPolicy.onDidReload(() => {
          void this.reloadPlugins().catch((error: unknown) => {
            this.log.warn(`plugin reload after managed policy change failed: ${String(error)}`);
          });
        }),
      );
    }
    const attachUiGovernance = (governance: IPluginUiGovernanceService): void => {
      this._register(
        governance.onDidChange((event) => {
          if (event.kind !== 'governance') return;
          void this.reloadPlugins().catch((error: unknown) => {
            this.log.warn(`plugin reload after ui governance change failed: ${String(error)}`);
          });
        }),
      );
    };
    if (this.uiGovernanceRef?.current !== undefined) {
      attachUiGovernance(this.uiGovernanceRef.current);
    } else if (this.uiGovernanceRef !== undefined) {
      let attached = false;
      this._register(
        this.uiGovernanceRef.onDidChange(() => {
          if (!attached && this.uiGovernanceRef?.current !== undefined) {
            attached = true;
            attachUiGovernance(this.uiGovernanceRef.current);
          }
        }),
      );
    }
  }

  private get uiGovernance(): IPluginUiGovernanceService | undefined {
    return this.uiGovernanceRef?.current;
  }

  private get activeGovernance(): IPluginUiGovernanceService | PluginUiGovernanceManager {
    return this.uiGovernance ?? this.fallbackGovernance;
  }

  listPlugins(input?: ListPluginsInput): Promise<readonly PluginSummary[]> {
    return this.runManagementRead(async () => {
      await this.manager.refreshLocalModificationStates();
      return this.manager.summaries(input?.locale).map((summary) => this.withRuntimeDiagnostics(summary));
    });
  }

  setRuntimeDiagnostics(pluginId: string, items: readonly PluginDiagnostic[]): void {
    const id = normalizePluginId(pluginId.trim());
    if (!id) return;
    const normalized: PluginDiagnostic[] = [];
    for (const item of items) {
      if (
        item &&
        (item.severity === 'info' || item.severity === 'warn' || item.severity === 'error') &&
        typeof item.message === 'string' &&
        item.message.trim().length > 0
      ) {
        normalized.push({ severity: item.severity, message: item.message.trim().slice(0, 2048) });
        if (normalized.length >= 32) break;
      }
    }
    const prev = this.runtimeDiagnostics.get(id) ?? [];
    if (JSON.stringify(prev) === JSON.stringify(normalized)) return;
    if (normalized.length === 0) {
      this.runtimeDiagnostics.delete(id);
    } else {
      this.runtimeDiagnostics.set(id, normalized);
    }
    this.onDidChangeDiagnosticsEmitter.fire({ pluginId: id });
  }

  getRuntimeDiagnostics(pluginId: string): readonly PluginDiagnostic[] {
    return this.runtimeDiagnostics.get(normalizePluginId(pluginId.trim())) ?? [];
  }

  private withRuntimeDiagnostics<T extends PluginSummary>(item: T): T {
    const runtime = this.runtimeDiagnostics.get(item.id);
    if (!runtime || runtime.length === 0) return item;
    const merged = [...(item.diagnostics ?? []), ...runtime];
    return {
      ...item,
      diagnostics: merged,
      hasErrors: item.hasErrors || runtime.some((d) => d.severity === 'error'),
    };
  }

  pluginOrigin(id: string): 'marketplace' | 'custom' | undefined {
    const origin = this.manager.get(id)?.origin;
    return origin === 'marketplace' || origin === 'custom' ? origin : undefined;
  }

  async withMcpServersSuspended<T>(id: string, task: () => Promise<T>): Promise<T> {
    const key = normalizePluginId(id);
    let suspended = false;
    try {
      await this.runNotifiedMutation(async () => {
        this.mcpSuspensions.set(key, (this.mcpSuspensions.get(key) ?? 0) + 1);
        suspended = true;
        return { result: undefined, notification: await this.reloadAndNotify() };
      });
      return await task();
    } finally {
      if (suspended) {
        await this.runNotifiedMutation(async () => {
          const remaining = (this.mcpSuspensions.get(key) ?? 1) - 1;
          if (remaining === 0) this.mcpSuspensions.delete(key);
          else this.mcpSuspensions.set(key, remaining);
          return { result: undefined, notification: await this.reloadAndNotify() };
        });
      }
    }
  }

  installPlugin(
    input: InstallPluginInput,
    resolvedInstall?: ResolvedMarketplacePluginInstallOptions,
  ): Promise<PluginSummary> {
    return this.runNotifiedMutation(async () => {
      const installedIds = new Set(this.manager.summaries().map((plugin) => plugin.id));
      const { record, summary } =
        'source' in input
          ? await this.manager.installAndReload(input.source, {
              origin: 'custom',
              ...(input.rejectIfInstalled === true ? { onConflict: 'reject' as const } : {}),
            })
          : await (async () => {
              const resolved =
                resolvedInstall?.resolved ??
                (await this.marketplace.resolveInstall(
                  input.marketplaceId,
                  input.expectedVersion,
                  input.expectedSha256,
                  input.marketplaceSource,
                ));
              await this.availability.refresh();
              const installation = {
                id: resolved.expectedPluginId,
                origin: 'marketplace' as const,
                catalogId: resolved.catalogId,
                marketplaceSource: resolved.marketplaceSource === undefined
                  ? undefined
                  : pluginAvailabilitySourceKey(resolved.marketplaceSource),
              };
              if (!this.availability.supports(installation, this.client, this.platform)) {
                throw new Error2(
                  ErrorCodes.VALIDATION_FAILED,
                  `Marketplace plugin "${resolved.catalogId}" does not support ${this.client} on ${this.platform}`,
                  { details: { marketplaceId: resolved.catalogId, client: this.client, platform: this.platform } },
                );
              }
              return this.manager.installAndReload(resolved.source, {
                expectedSha256: resolved.sha256sum,
                expectedPluginId: resolved.expectedPluginId,
                origin: resolved.origin,
                catalogId: resolved.catalogId,
                marketplaceSource: resolved.marketplaceSource === undefined
                  ? undefined
                  : pluginAvailabilitySourceKey(resolved.marketplaceSource),
                migrateFrom: input.migrateFrom,
                requiredSkill: resolvedInstall?.requiredSkill,
                fetchImpl: resolved.fetchImpl,
                ...(input.rejectIfInstalled === true ? { onConflict: 'reject-custom' as const } : {}),
              });
            })();
      const migrateFrom = 'migrateFrom' in input ? input.migrateFrom : undefined;
      const governanceUi =
        record.manifest?.ui ??
        (record.manifest?.backend !== undefined
          ? { trustLevel: 'local-process' as const }
          : undefined);
      await this.activeGovernance.recordInstall(record.id, governanceUi, {
        grantPermissions: input.grantPermissions,
        trustLocalProcess: input.trustLocalProcess,
        trustLevel: record.manifest?.trustLevel,
        migrateFrom,
      });
      return this.finalizePluginMutation(
        record.id,
        summary,
        installedIds.has(record.id) ? 'update' : 'install',
      );
    });
  }

  reloadPlugin(input: ReloadInstalledPluginInput): Promise<PluginSummary> {
    return this.runNotifiedMutation(async () => {
      const { record, summary } = await this.manager.reloadInstalled(input.id);
      if (input.grantPermissions !== undefined || input.trustLocalProcess !== undefined) {
        const governanceUi =
          record.manifest?.ui ??
          (record.manifest?.backend !== undefined
            ? { trustLevel: 'local-process' as const }
            : undefined);
        await this.activeGovernance.recordInstall(record.id, governanceUi, {
          grantPermissions: input.grantPermissions === true ? true : undefined,
          trustLocalProcess: input.trustLocalProcess,
          trustLevel: record.manifest?.trustLevel,
        });
      }
      return this.finalizePluginMutation(record.id, summary, 'update');
    });
  }

  private async finalizePluginMutation(
    pluginId: string,
    summary: ReloadSummary,
    mutationKind: 'install' | 'update',
  ): Promise<PluginMutationOutcome<PluginInfo>> {
    await this.activeGovernance.warmCache();
    const reloadedSummary = await this.manager.reload();
    const mergedSummary: ReloadSummary = {
      added: summary.added.length > 0 ? summary.added : reloadedSummary.added,
      removed: summary.removed.length > 0 ? summary.removed : reloadedSummary.removed,
      errors: reloadedSummary.errors,
    };
    const updatedInfo = this.manager.info(pluginId);
    if (updatedInfo === undefined) {
      throw new BugIndicatingError(`Plugin "${pluginId}" missing right after ${mutationKind}`);
    }
    const notification = this.notifyReload(mergedSummary, {
      mutation: { kind: mutationKind, id: pluginId },
    });
    return { result: updatedInfo, notification };
  }

  setPluginEnabled(input: SetPluginEnabledInput): Promise<void> {
    return this.runNotifiedMutation(async () => {
      const id = normalizePluginId(input.id);
      if (!input.enabled) this.runtimeDiagnostics.delete(id);
      await this.manager.setEnabled(id, input.enabled);
      const notification = await this.reloadAndNotify({
        mutation: { kind: input.enabled ? 'enable' : 'disable', id },
      });
      const origin = this.pluginOrigin(id);
      const event: PluginToggleEvent = {
        plugin_id: id,
        enabled: input.enabled,
        enabled_plugins: this.enabledPluginIds()?.join(','),
        ...(origin === undefined ? {} : { origin }),
      };
      this.telemetry.track2('plugin_toggle', event);
      return { result: undefined, notification };
    });
  }

  setPluginMcpServerEnabled(input: SetPluginMcpServerEnabledInput): Promise<void> {
    return this.runNotifiedMutation(async () => {
      await this.manager.setMcpServerEnabled(input.id, input.server, input.enabled);
      const notification = await this.reloadAndNotify({
        mutation: { kind: 'mcp-server', id: input.id },
      });
      return { result: undefined, notification };
    });
  }

  async removePlugin(input: RemovePluginInput): Promise<void> {
    const id = normalizePluginId(input.id);
    let removedServers: readonly PluginMcpServerEntry[] = [];
    await this.runNotifiedMutation(async () => {
      this.runtimeDiagnostics.delete(id);
      removedServers = this.manager.mcpServerEntries().filter((entry) => entry.pluginId === id);
      await this.manager.remove(input.id);
      await this.activeGovernance.removePlugin(id, { deleteData: input.deleteData });
      await this.activeGovernance.warmCache();
      const notification = await this.reloadAndNotify({
        mutation: { kind: 'remove', id: input.id },
      });
      return { result: undefined, notification };
    });
    for (const entry of removedServers) {
      if (!('url' in entry.config)) continue;
      try {
        await this.oauth.cancelAuthorizationFromConfiguration(undefined, entry.name, entry.config.url);
        await this.oauth.invalidateFromConfiguration(undefined, entry.name, entry.config.url);
      } catch (error) {
        this.log.warn('plugin oauth credential cleanup failed', {
          pluginId: id,
          name: entry.name,
          error,
        });
      }
    }
  }

  reloadPlugins(): Promise<ReloadSummary> {
    const reload = this.awaitReloadDelivery(
      this.enqueueMutation(async () => {
        try {
          const notification = await this.reloadAndNotify();
          return { result: notification.summary, notification };
        } catch (error) {
          this.loadError = error instanceof Error ? error : new Error(String(error));
          throw new Error2(
            PluginErrors.codes.PLUGIN_LOAD_FAILED,
            `Failed to reload plugins: ${this.loadError.message}`,
            { cause: this.loadError, details: { kimiHomeDir: this.homeDir } },
          );
        }
      }),
    );
    this.initialLoadPromise ??= reload.then(
      () => undefined,
      () => undefined,
    );
    return reload;
  }

  reconcileAvailability(marketplace: PluginMarketplace): Promise<void> {
    return this.runNotifiedMutation(async () => {
      await this.availability.update(marketplace);
      if (this.availability.generation === this.appliedAvailabilityGeneration) {
        return {
          result: undefined,
          notification: {
            summary: { added: [], removed: [], errors: [] },
            delivery: Promise.resolve(),
          },
        };
      }
      const notification = await this.reloadAndNotify();
      return { result: undefined, notification };
    });
  }

  private async reloadAndNotify(options?: {
    readonly mutation: PluginMutation;
  }): Promise<PluginReloadNotification> {
    await this.activeGovernance.warmCache().catch(() => undefined);
    return this.notifyReload(await this.manager.reload(), options);
  }

  private notifyReload(
    summary: ReloadSummary,
    options?: { readonly mutation: PluginMutation },
  ): PluginReloadNotification {
    this.appliedAvailabilityGeneration = this.availability.generation;
    this.snapshotLoaded = true;
    this.loadError = undefined;
    const delivery = this.onDidReloadEmitter.fireAsyncConcurrent(summary, NO_ABORT);
    if (options?.mutation !== undefined)
      this.onDidMutateEmitter.fire({ ...summary, mutation: options.mutation });
    return { summary, delivery };
  }

  private runNotifiedMutation<T>(operation: () => Promise<PluginMutationOutcome<T>>): Promise<T> {
    return this.awaitReloadDelivery(this.runSerializedOperation(operation));
  }

  private async awaitReloadDelivery<T>(operation: Promise<PluginMutationOutcome<T>>): Promise<T> {
    const { result, notification } = await operation;
    await notification.delivery;
    return result;
  }

  getPluginInfo(input: GetPluginInfoInput): Promise<PluginInfo> {
    return this.runManagementRead(async () => {
      if (input.refreshLocalModifications !== false) await this.manager.refreshLocalModificationStates();
      const info = this.manager.info(input.id, input.locale);
      if (info === undefined) {
        throw new Error2(
          PluginErrors.codes.PLUGIN_NOT_FOUND,
          `Plugin "${input.id}" is not installed`,
          { details: { id: input.id } },
        );
      }
      return this.withRuntimeDiagnostics(info);
    });
  }

  exportPluginPackage(input: ExportPluginPackageInput): Promise<ExportedPluginPackage> {
    return this.runManagementRead(async () => this.manager.exportPackage(input.id));
  }

  previewPlugin(input: PreviewPluginInput): Promise<PluginCapabilities> {
    return this.runManagementRead(async () => {
      if ('source' in input) {
        return this.manager.inspect(input.source, {
          locale: input.locale,
        });
      }
      const resolved = await this.marketplace.resolveInstall(
        input.marketplaceId,
        input.expectedVersion,
        input.expectedSha256,
      );
      return this.manager.inspect(resolved.source, {
        expectedSha256: resolved.sha256sum,
        expectedPluginId: resolved.expectedPluginId,
        locale: input.locale,
        fetchImpl: resolved.fetchImpl,
      });
    });
  }

  listPluginCommands(): Promise<readonly PluginCommandDef[]> {
    return this.runSerializedOperation(async () => this.manager.enabledCommands());
  }

  checkUpdates(): Promise<readonly PluginUpdateStatus[]> {
    return this.runManagementRead(async () => this.manager.checkUpdates());
  }

  pluginSkillRoots(): Promise<readonly SkillRoot[]> {
    return this.runConsumptionRead([], async () => this.manager.pluginSkillRoots());
  }

  managedPluginSkillRoots(): Promise<readonly SkillRoot[]> {
    return this.runConsumptionRead([], async () => this.manager.managedPluginSkillRoots());
  }

  pluginAgentRoots(): Promise<readonly PluginAgentRoot[]> {
    return this.runConsumptionRead([], async () => this.manager.pluginAgentRoots());
  }

  managedPluginAgentRoots(): Promise<readonly PluginAgentRoot[]> {
    return this.runConsumptionRead([], async () => this.manager.managedPluginAgentRoots());
  }

  enabledSessionStarts(): Promise<readonly EnabledPluginSessionStart[]> {
    return this.runConsumptionRead([], async () => this.manager.enabledSessionStarts());
  }

  enabledSystemPrompts(): Promise<readonly EnabledPluginSystemPrompt[]> {
    return this.runConsumptionRead([], async () => this.manager.enabledSystemPrompts());
  }

  enabledMcpServers(): Promise<Record<string, McpServerConfig>> {
    return this.runConsumptionRead({}, () => this.pluginMcpServers(false));
  }

  enabledManagedMcpServers(): Promise<Record<string, McpServerConfig>> {
    return this.runConsumptionRead({}, () => this.pluginMcpServers(true));
  }

  private async pluginMcpServers(managed: boolean): Promise<Record<string, McpServerConfig>> {
    const pluginServers = this.manager.enabledMcpServers(managed);
    if (!managed) {
      for (const entry of this.manager.mcpServerEntries()) {
        if (this.mcpSuspensions.has(entry.pluginId)) delete pluginServers[entry.name];
      }
    }
    if (!Object.values(pluginServers).some((server) => server.transport === 'stdio')) {
      return pluginServers;
    }
    const managedEnv = await this.managedKimiCodeEnvForPlugins();
    return withManagedKimiPluginEnv(pluginServers, managedEnv);
  }

  mcpServerEntries(): Promise<readonly PluginMcpServerEntry[]> {
    return this.runManagementRead(async () => {
      const entries = this.manager.mcpServerEntries().map((entry) =>
        this.mcpSuspensions.has(entry.pluginId)
          ? { ...entry, config: { ...entry.config, enabled: false } }
          : entry,
      );
      if (!entries.some((entry) => entry.config.transport === 'stdio')) {
        return entries;
      }
      const managedEnv = await this.managedKimiCodeEnvForPlugins();
      return withManagedKimiPluginEnvOnEntries(entries, managedEnv);
    });
  }

  backendEntry(pluginId: string): Promise<PluginBackendRuntimeEntry | undefined> {
    return this.runManagementRead(async () => {
      const normalized = normalizePluginId(pluginId);
      const entry = this.manager.backendEntry(normalized);
      if (entry === undefined) return undefined;
      const suspended = this.mcpSuspensions.has(normalized);
      const managedEnv = await this.managedKimiCodeEnvForPlugins();
      return {
        ...entry,
        enabled: suspended ? false : entry.enabled,
        env:
          Object.keys(managedEnv).length === 0
            ? entry.env
            : { ...entry.env, ...managedEnv },
      };
    });
  }

  enabledHooks(): Promise<readonly HookDef[]> {
    return this.runConsumptionRead([], async () => this.manager.enabledHooks());
  }

  enabledManagedHooks(): Promise<readonly HookDef[]> {
    return this.runConsumptionRead([], async () => this.manager.enabledManagedHooks());
  }

  hasLoadedSnapshot(): boolean {
    return this.snapshotLoaded;
  }

  enabledPluginIds(): readonly string[] | undefined {
    if (!this.snapshotLoaded) return undefined;
    return this.manager
      .summaries()
      .filter((plugin) => plugin.enabled && plugin.state === 'ok')
      .map((plugin) => plugin.id)
      .toSorted();
  }

  private runSerializedOperation<T>(operation: () => Promise<T>): Promise<T> {
    void this.startInitialLoad();
    return this.enqueueMutation(async () => {
      this.assertLoaded();
      return operation();
    });
  }

  private async runManagementRead<T>(operation: () => Promise<T>): Promise<T> {
    await this.waitForPendingMutations();
    this.assertLoaded();
    return operation();
  }

  private async runConsumptionRead<T>(fallback: T, operation: () => Promise<T>): Promise<T> {
    await this.waitForPendingMutations();
    if (!this.snapshotLoaded) return fallback;
    return operation();
  }

  private async waitForPendingMutations(): Promise<void> {
    void this.startInitialLoad();
    await this.mutationQueue;
  }

  private startInitialLoad(): Promise<void> {
    this.initialLoadPromise ??= this.enqueueMutation(async () => {
      await this.loadOnce();
    });
    return this.initialLoadPromise;
  }

  private async loadOnce(): Promise<void> {
    try {
      await this.activeGovernance.warmCache().catch(() => undefined);
      await this.manager.load();
      this.snapshotLoaded = true;
      this.loadError = undefined;
    } catch (error) {
      this.loadError = error instanceof Error ? error : new Error(String(error));
    }
  }

  private enqueueMutation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutationQueue.then(operation);
    this.mutationQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private assertLoaded(): void {
    if (this.loadError === undefined) return;
    throw new Error2(
      PluginErrors.codes.PLUGIN_LOAD_FAILED,
      `Plugin state failed to load: ${this.loadError.message}. ` +
        `Fix the file at ${this.homeDir}/plugins/installed.json and run /plugins reload.`,
      { cause: this.loadError, details: { kimiHomeDir: this.homeDir } },
    );
  }

  private async managedKimiCodeEnvForPlugins(): Promise<Record<string, string>> {
    await this.providers.ready;
    const provider = this.providers.getProviderConfig(KIMI_CODE_PROVIDER_NAME);
    const envBaseUrl = this.envBaseUrl;
    const envOAuthHost = this.envOAuthHost;
    const hasEnvOverride = envBaseUrl !== undefined || envOAuthHost !== undefined;
    const baseUrl = envBaseUrl !== undefined ? envBaseUrl.replace(/\/+$/, '') : provider?.baseUrl;
    const oauthHost = hasEnvOverride ? envOAuthHost : provider?.oauth?.oauthHost;
    const env: Record<string, string> = { ...this.hostIdentityEnv };
    if (baseUrl !== undefined) env[KIMI_CODE_BASE_URL_ENV] = baseUrl;
    if (oauthHost !== undefined) env[KIMI_CODE_OAUTH_HOST_ENV] = oauthHost;
    return env;
  }
}

export function installResolvedMarketplacePlugin(
  plugins: IPluginService,
  input: Extract<InstallPluginInput, { readonly marketplaceId: string }>,
  resolved: MarketplacePluginInstall,
  requiredSkill?: string,
): Promise<PluginSummary> {
  const service = plugins as {
    installPlugin(
      input: InstallPluginInput,
      options?: ResolvedMarketplacePluginInstallOptions,
    ): Promise<PluginSummary>;
  };
  return service.installPlugin(input, { resolved, requiredSkill });
}

function hostIdentityEnvForPlugins(bootstrap: IBootstrapService): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [header, name] of Object.entries(HOST_IDENTITY_ENV_BY_HEADER)) {
    const value = bootstrap.getEnv(name) ?? bootstrap.args.requestHeaders[header];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

function withManagedKimiPluginEnv(
  pluginServers: Record<string, McpServerConfig>,
  managedEnv: Record<string, string>,
): Record<string, McpServerConfig> {
  if (Object.keys(managedEnv).length === 0) return pluginServers;
  const out: Record<string, McpServerConfig> = {};
  for (const [name, server] of Object.entries(pluginServers)) {
    out[name] =
      server.transport === 'stdio' ? { ...server, env: { ...server.env, ...managedEnv } } : server;
  }
  return out;
}

function withManagedKimiPluginEnvOnEntries(
  entries: readonly PluginMcpServerEntry[],
  managedEnv: Record<string, string>,
): readonly PluginMcpServerEntry[] {
  if (Object.keys(managedEnv).length === 0) return entries;
  return entries.map((entry) =>
    entry.config.transport === 'stdio'
      ? { ...entry, config: { ...entry.config, env: { ...entry.config.env, ...managedEnv } } }
      : entry,
  );
}
