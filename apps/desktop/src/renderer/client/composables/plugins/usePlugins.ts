import { getClientApi } from '../../client/api';
import { authStore } from '../../stores/auth';
import { openLoginDialog } from '../useAppDialogs';
import {
  computed,
  onBeforeUnmount,
  reactive,
  toValue,
  watch,
  type ComputedRef,
  type MaybeRefOrGetter,
  type Ref,
} from 'vue';
import {
  clearPluginsInstalledListFocus,
  requestPluginDetailsFocus,
} from './pluginDetailsFocus';
import type { PluginSourceView } from './usePluginDetails';
import { extensionListErrorKind, type ExtensionListErrorKind } from './useExtensionList';
import { DaemonNetworkError, isDaemonApiError, isDaemonNetworkError } from '../../../core/api';
import {
  isAllowedRemotePluginInstallSource,
  isCodeMembershipPlan,
  isMacosDesktop,
  isPluginVersionAhead,
} from '../../../core/lib';
import type {
  AppCapabilityInstallProgress,
  AppCapabilityStatus,
  AppCustomPluginMarketplace,
  AppCustomPluginMarketplaceEntry,
  AppPluginCapabilities,
  AppPluginListState,
  AppPluginMaintainerProfile,
  AppPluginMarketplaceEntry,
  AppPluginSummary,
  AppPluginUiGovernance,
} from '../../../core/api';

export type PluginRowAction = 'install' | 'remove' | 'toggle' | 'governance' | 'settings' | 'reload';

export type PluginInstallResult = 'installed' | 'failed' | 'cancelled' | 'conflict';

export const CUSTOM_INSTALL_ROW_ID = '__custom__';

export const PLUGIN_INSTALL_CONFLICT_CODE = 40947;

export interface PluginInstallConflict {
  pluginId: string;
  displayName: string;
  incomingDisplayName?: string;
  incomingVersion?: string;
}

export type PluginSourceInstallResult =
  | { readonly status: 'installed'; readonly displayName: string }
  | { readonly status: 'conflict'; readonly conflict: PluginInstallConflict }
  | { readonly status: 'failed' };

function pluginInstallConflict(error: unknown): PluginInstallConflict | undefined {
  if (!isDaemonApiError(error) || error.code !== PLUGIN_INSTALL_CONFLICT_CODE) return undefined;
  const details = error.details as {
    plugin_id?: unknown;
    display_name?: unknown;
    incoming_display_name?: unknown;
    incoming_version?: unknown;
  } | null | undefined;
  if (details === null || details === undefined || typeof details.plugin_id !== 'string') return undefined;
  return {
    pluginId: details.plugin_id,
    displayName: typeof details.display_name === 'string' ? details.display_name : details.plugin_id,
    ...(typeof details.incoming_display_name === 'string' ? { incomingDisplayName: details.incoming_display_name } : {}),
    ...(typeof details.incoming_version === 'string' ? { incomingVersion: details.incoming_version } : {}),
  };
}

export interface PluginViewModel {
  id: string;
  installId: string;
  catalogEntry?: AppPluginMarketplaceEntry;
  installedPlugin?: AppPluginSummary;
  capability?: AppCapabilityStatus;
  capabilityRequired: boolean;
  capabilityUnavailable: boolean;
  cloudOnly: boolean;
  official: boolean;
  displayName: string;
  shortDescription?: string;
  longDescription?: string;
  maintainers?: readonly string[];
  maintainerProfiles?: readonly AppPluginMaintainerProfile[];
  iconUrl?: string;
  shareLink?: string;
  updateAvailable: boolean;
  customMarketplaceId?: string;
  customMarketplaceTitle?: string;
  customInstallSource?: string;
  customVersion?: string;
}

export interface PluginCustomMarketplaceGroup {
  key: string;
  id: string;
  pluginId: string;
  title: string;
  error?: string;
  rows: PluginViewModel[];
}

export interface PluginInstalledGroups {
  custom: PluginViewModel[];
  managed: PluginViewModel[];
  marketplace: PluginViewModel[];
}

export interface PluginsShelfState {
  entries: AppPluginMarketplaceEntry[];
  customMarketplaces?: AppCustomPluginMarketplace[];
  customMarketplacesLoaded?: boolean;
  customMarketplacesLoading?: boolean;
  installed: AppPluginSummary[];
  capabilities: AppCapabilityStatus[];
  uiPluginsEnabled: boolean;
  hostVersion?: string;
  loaded: boolean;
  catalogLoaded: boolean;
  loading: boolean;
  error: string | null;
  errorKind: ExtensionListErrorKind | null;
  catalogError: string | null;
  catalogErrorKind: ExtensionListErrorKind | null;
  unsupported: boolean;
  capabilitiesUnsupported: boolean;
  capabilitiesLoadFailed: boolean;
  busy: Record<string, true | undefined>;
  rowErrors: Record<string, string | undefined>;
}

const state = reactive<PluginsShelfState>({
  entries: [],
  customMarketplaces: [],
  customMarketplacesLoaded: false,
  customMarketplacesLoading: false,
  installed: [],
  capabilities: [],
  uiPluginsEnabled: false,
  hostVersion: undefined,
  loaded: false,
  catalogLoaded: false,
  loading: false,
  error: null,
  errorKind: null,
  catalogError: null,
  catalogErrorKind: null,
  unsupported: false,
  capabilitiesUnsupported: false,
  capabilitiesLoadFailed: false,
  busy: {},
  rowErrors: {},
});

const governanceChangeListeners = new Set<(pluginId: string, governance: AppPluginUiGovernance) => void>();
const pluginMutationListeners = new Set<(event: { kind: 'refresh' | 'install' | 'reload' | 'remove' | 'toggle' | 'governance' | 'settings'; pluginId?: string }) => void>();

export function onPluginGovernanceUpdated(
  listener: (pluginId: string, governance: AppPluginUiGovernance) => void,
): () => void {
  governanceChangeListeners.add(listener);
  return () => {
    governanceChangeListeners.delete(listener);
  };
}

export function onPluginsShelfMutated(
  listener: (event: { kind: 'refresh' | 'install' | 'reload' | 'remove' | 'toggle' | 'governance' | 'settings'; pluginId?: string }) => void,
): () => void {
  pluginMutationListeners.add(listener);
  return () => {
    pluginMutationListeners.delete(listener);
  };
}

function emitPluginsShelfMutated(event: {
  kind: 'refresh' | 'install' | 'reload' | 'remove' | 'toggle' | 'governance' | 'settings';
  pluginId?: string;
}): void {
  if (
    event.kind !== 'refresh' &&
    event.pluginId !== undefined &&
    pluginContributesMarketplaces(event.pluginId)
  ) {
    void refreshCustomMarketplaces();
  }
  for (const listener of pluginMutationListeners) {
    listener(event);
  }
}

function pluginContributesMarketplaces(pluginId: string): boolean {
  return (
    (state.customMarketplaces ?? []).some((marketplace) => marketplace.pluginId === pluginId) ||
    state.installed.some(
      (plugin) => plugin.id === pluginId && (plugin.ui?.marketplaces?.length ?? 0) > 0,
    )
  );
}

let customMarketplacesGeneration = 0;

function fetchCustomMarketplaces(): Promise<AppCustomPluginMarketplace[]> {
  const api = getClientApi();
  return typeof api.listCustomPluginMarketplaces === 'function'
    ? api.listCustomPluginMarketplaces(pluginListLocale)
    : Promise.resolve([]);
}

async function refreshCustomMarketplaces(): Promise<void> {
  const generation = ++customMarketplacesGeneration;
  state.customMarketplacesLoading = true;
  try {
    const next = await fetchCustomMarketplaces();
    if (generation !== customMarketplacesGeneration) return;
    state.customMarketplaces = next;
    state.customMarketplacesLoaded = true;
  } catch {
    if (generation !== customMarketplacesGeneration) return;
    state.customMarketplaces = [];
    state.customMarketplacesLoaded = true;
  } finally {
    if (generation === customMarketplacesGeneration) {
      state.customMarketplacesLoading = false;
    }
  }
}

const settleListeners = new Set<(capabilityId: string) => void>();
const capabilityReconcileErrors = new Set<string>();
const lastRowErrors = new Map<string, unknown>();
const lastInstallConflicts = new Map<string, PluginInstallConflict>();
const lastInstalledSources = new Map<string, AppPluginSummary>();
let settleTimeoutMs = 180_000;
let settleReadSliceMs = 5_000;
let pendingForceRefresh = false;
let installedReadGeneration = 0;
let activeForegroundInstallFlows = 0;
const capabilityReadGenerations = new Map<string, number>();

export function beginForegroundPluginInstallFlow(): () => void {
  activeForegroundInstallFlows += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeForegroundInstallFlows = Math.max(0, activeForegroundInstallFlows - 1);
  };
}

export function useForegroundPluginInstallFlow(active: MaybeRefOrGetter<boolean>): void {
  let release: (() => void) | null = null;
  const sync = (isActive: boolean): void => {
    if (isActive) {
      release ??= beginForegroundPluginInstallFlow();
      return;
    }
    release?.();
    release = null;
  };
  watch(() => toValue(active), sync, { immediate: true });
  onBeforeUnmount(() => {
    sync(false);
  });
}

export function isForegroundPluginInstallFlowActive(): boolean {
  if (activeForegroundInstallFlows > 0) return true;
  return Object.entries(state.busy).some(
    ([key, busy]) => busy === true && key.endsWith(':install'),
  );
}

export function __setSettleTimersForTests(input: { timeoutMs: number; sliceMs: number }): void {
  settleTimeoutMs = input.timeoutMs;
  settleReadSliceMs = input.sliceMs;
}

export function __resetPluginsForTests(): void {
  settleListeners.clear();
  capabilityReconcileErrors.clear();
  governanceChangeListeners.clear();
  pluginMutationListeners.clear();
  requestPluginDetailsFocus(null);
  clearPluginsInstalledListFocus();
  lastInstallConflicts.clear();
  lastInstalledSources.clear();
  settleTimeoutMs = 180_000;
  settleReadSliceMs = 5_000;
  pendingForceRefresh = false;
  activeForegroundInstallFlows = 0;
  pluginListLocale = undefined;
  installedReadGeneration += 1;
  customMarketplacesGeneration += 1;
  capabilityReadGenerations.clear();
  state.uiPluginsEnabled = false;
  state.hostVersion = undefined;
  state.catalogLoaded = false;
  state.catalogError = null;
  state.customMarketplaces = [];
  state.customMarketplacesLoaded = false;
  state.customMarketplacesLoading = false;
}

export function useEnabledPluginEntries<T extends { source: string; plugin?: { id: string } }>(
  entries: Ref<readonly T[]>,
): ComputedRef<T[]> {
  return computed(() => {
    const disabledIds = new Set(state.installed.filter((plugin) => !plugin.enabled).map((plugin) => plugin.id));
    if (disabledIds.size === 0) return [...entries.value];
    return entries.value.filter(
      (entry) => entry.source !== 'plugin' || entry.plugin === undefined || !disabledIds.has(entry.plugin.id),
    );
  });
}

function onSettleOnce(id: string): { promise: Promise<void>; dispose: () => void } {
  let listener: ((capabilityId: string) => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    listener = (capabilityId) => {
      if (capabilityId !== id) return;
      dispose();
      resolve();
    };
    settleListeners.add(listener);
  });
  function dispose(): void {
    if (listener !== undefined) {
      settleListeners.delete(listener);
      listener = undefined;
    }
  }
  return { promise, dispose };
}

async function awaitCapabilitySettle(id: string): Promise<AppCapabilityStatus | undefined> {
  const deadline = Date.now() + settleTimeoutMs;
  for (;;) {
    const status = await getClientApi()
      .getCapability(id)
      .catch(() => undefined);
    if (status === undefined || !status.install.running) return status;
    if (Date.now() >= deadline) return undefined;
    const settleEvent = onSettleOnce(id);
    try {
      await Promise.race([
        settleEvent.promise,
        new Promise<void>((resolve) => {
          setTimeout(resolve, settleReadSliceMs);
        }),
      ]);
    } finally {
      settleEvent.dispose();
    }
  }
}

async function settleFromServerEvent(id: string): Promise<void> {
  const status = await getClientApi()
    .getCapability(id)
    .catch(() => undefined);
  if (status !== undefined) await applySettled(id, status);
}

export function handlePluginsShelfEvent(
  event:
    | { type: 'pluginsChanged' }
    | { type: 'capabilityChanged'; capabilityId: string; install: AppCapabilityInstallProgress },
): void {
  if (state.unsupported) return;
  if (event.type === 'pluginsChanged') {
    void reconcilePlugins();
    void reconcileCapabilities();
    return;
  }
  if (state.loading) pendingForceRefresh = true;
  const capability = state.capabilities.find((c) => c.id === event.capabilityId);
  if (capability !== undefined) capability.install = event.install;
  if (!event.install.running) {
    for (const listener of settleListeners) listener(event.capabilityId);
    void settleFromServerEvent(event.capabilityId);
  }
}

function busyKey(id: string, action: PluginRowAction): string {
  return `${id}:${action}`;
}

function errorMessage(error: unknown): string {
  if (isDaemonApiError(error)) {
    const details = typeof error.details === 'string' ? error.details : undefined;
    if (details !== undefined && details.length > 0 && !error.message.includes(details)) {
      return `${error.message} — ${details}`;
    }
    return error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

function installedCatalogId(plugin: AppPluginSummary): string | undefined {
  return plugin.catalogId ?? (plugin.origin === 'unknown' ? plugin.id : undefined);
}

function installedPluginForCatalogEntry(
  entryId: string,
  installedByCatalogId: ReadonlyMap<string, AppPluginSummary>,
  installedById: ReadonlyMap<string, AppPluginSummary>,
): AppPluginSummary | undefined {
  const installed = installedByCatalogId.get(entryId) ?? installedById.get(entryId);
  return installed?.origin === 'unknown' || installed?.catalogId === entryId
    ? installed
    : undefined;
}

function reconcileCatalogVersions(opts?: { requeueCatalogOnDivergence?: boolean }): void {
  let versionsDiverged = false;
  for (const entry of state.entries) {
    const record = state.installed.find((plugin) => installedCatalogId(plugin) === entry.id);
    if (record?.version === undefined || entry.version === undefined) continue;
    if (record.version === entry.version) {
      entry.updateAvailable = undefined;
    } else if (entry.updateAvailable !== true) {
      versionsDiverged = true;
    }
  }
  if (versionsDiverged && opts?.requeueCatalogOnDivergence === true) void refresh(true);
}

function isPluginNotFound(error: unknown): boolean {
  return isDaemonApiError(error) && error.code === 40419;
}

function isPluginCatalogChanged(error: unknown): boolean {
  return isDaemonApiError(error) && error.code === 40934;
}

function isMissingRoute(error: unknown): boolean {
  if (error instanceof DaemonNetworkError) return error.status === 404;
  return isDaemonApiError(error) && error.code === 404;
}

function clearInstalledSnapshot(): void {
  state.installed = [];
  state.uiPluginsEnabled = false;
  state.hostVersion = undefined;
  state.loaded = false;
}

let pluginListLocale: string | undefined;

function setPluginListLocale(locale: string | undefined): void {
  pluginListLocale = locale !== undefined && locale.trim().length > 0 ? locale : undefined;
}

function fetchInstalledState(installedOnly: boolean): Promise<AppPluginListState> {
  const api = getClientApi();
  if (pluginListLocale === undefined) {
    return installedOnly ? api.listPluginsState({ installedOnly: true }) : api.listPluginsState();
  }
  return api.listPluginsState(
    installedOnly ? { installedOnly: true, locale: pluginListLocale } : { locale: pluginListLocale },
  );
}

async function refresh(force = false): Promise<void> {
  if (state.loading) {
    if (force) pendingForceRefresh = true;
    return;
  }
  const catalogsSettled =
    (state.catalogLoaded || state.catalogError !== null) &&
    Boolean(state.customMarketplacesLoaded);
  if (state.loaded && catalogsSettled && !force) return;
  installedReadGeneration += 1;
  state.loading = true;
  state.error = null;
  state.errorKind = null;
  try {
    const api = getClientApi();
    const customMarketplacesTask = refreshCustomMarketplaces();
    const [marketplaceResult, installedResult, capabilitiesResult] =
      await Promise.allSettled([
        api.listPluginMarketplace(),
        fetchInstalledState(false),
        api.listCapabilities(),
        customMarketplacesTask,
      ]);

    if (pendingForceRefresh) return;

    if (marketplaceResult.status === 'rejected') {
      state.entries = [];
      state.catalogError = errorMessage(marketplaceResult.reason);
      state.catalogErrorKind = extensionListErrorKind(marketplaceResult.reason);
    }

    if (marketplaceResult.status === 'fulfilled') {
      state.catalogLoaded = true;
    }

    if (installedResult.status === 'rejected') {
      state.entries = [];
      state.unsupported = isMissingRoute(installedResult.reason);
      state.error = state.unsupported ? null : errorMessage(installedResult.reason);
      state.errorKind = state.unsupported ? null : extensionListErrorKind(installedResult.reason);
      if (state.unsupported) clearInstalledSnapshot();
    } else {
      state.installed = installedResult.value.plugins;
      state.uiPluginsEnabled = installedResult.value.uiPluginsEnabled;
      state.hostVersion = installedResult.value.hostVersion;
      state.loaded = true;
      state.unsupported = false;
      if (marketplaceResult.status === 'fulfilled') {
        state.entries = marketplaceResult.value;
        state.catalogError = null;
        state.catalogErrorKind = null;
      }
      reconcileCatalogVersions();
      state.error = null;
      state.errorKind = null;
      emitPluginsShelfMutated({ kind: 'refresh' });
    }

    if (capabilitiesResult.status === 'fulfilled') {
      state.capabilities = capabilitiesResult.value;
      state.capabilitiesUnsupported = false;
      state.capabilitiesLoadFailed = false;
    } else {
      state.capabilities = [];
      state.capabilitiesUnsupported = isMissingRoute(capabilitiesResult.reason);
      state.capabilitiesLoadFailed = !state.capabilitiesUnsupported;
    }

    if (installedResult.status === 'fulfilled') {
      for (const capability of state.capabilities) {
        if (capability.install.running) void followAndSettle(capability.id);
      }
      clearResolvedCapabilityReconcileErrors();
      const missingCapability = state.capabilities.find((capability) => {
        if (capability.state !== 'ready') return false;
        const pluginId = capability.pluginId ?? capability.id;
        return !state.installed.some((plugin) => plugin.id === pluginId);
      });
      if (missingCapability !== undefined) {
        void reconcilePlugins({ markStale: false, errorId: missingCapability.id });
      }
    }
  } finally {
    state.loading = false;
    if (pendingForceRefresh) {
      pendingForceRefresh = false;
      void refresh(true);
    }
  }
}

function clearCapabilityReconcileError(id: string): void {
  if (!capabilityReconcileErrors.delete(id)) return;
  state.rowErrors[id] = undefined;
}

function clearResolvedCapabilityReconcileErrors(): void {
  const installedIds = new Set(state.installed.map((plugin) => plugin.id));
  for (const capability of state.capabilities) {
    if (installedIds.has(capability.pluginId ?? capability.id)) {
      clearCapabilityReconcileError(capability.id);
    }
  }
}

async function applySettled(id: string, settled: AppCapabilityStatus): Promise<void> {
  applyCapabilityStatus(settled);
  await reconcilePlugins({ errorId: id });
}

async function followAndSettle(id: string): Promise<void> {
  const settled = await awaitCapabilitySettle(id);
  if (settled === undefined) return;
  await applySettled(id, settled);
  await refresh(true);
}

async function run(
  id: string,
  action: PluginRowAction,
  task: () => Promise<unknown>,
  opts?: { fullRefresh?: boolean },
): Promise<boolean> {
  const key = busyKey(id, action);
  if (state.busy[key]) return false;
  state.busy[key] = true;
  capabilityReconcileErrors.delete(id);
  lastRowErrors.delete(id);
  lastInstallConflicts.delete(id);
  state.rowErrors[id] = undefined;
  let failed = false;
  try {
    await task();
  } catch (error) {
    failed = true;
    lastRowErrors.set(id, error);
    state.rowErrors[id] = errorMessage(error);
    if (isPluginCatalogChanged(error)) await refresh(true);
  } finally {
    state.busy[key] = undefined;
  }
  if (failed) return false;
  if (opts?.fullRefresh === false) {
    void reconcilePlugins();
  } else {
    void refresh(true);
  }
  return true;
}

async function probeSupport(): Promise<void> {
  try {
    await getClientApi().listPlugins();
    state.unsupported = false;
  } catch (error) {
    if (isMissingRoute(error)) {
      state.unsupported = true;
      state.entries = [];
      clearInstalledSnapshot();
    } else {
      state.unsupported = false;
    }
  }
}

function ensureCustomMarketplacesLoadedIfNeeded(): void {
  if (
    state.uiPluginsEnabled &&
    !state.customMarketplacesLoaded &&
    !state.customMarketplacesLoading
  ) {
    void refreshCustomMarketplaces();
  }
}

async function reconcilePlugins(opts?: { markStale?: boolean; errorId?: string }): Promise<void> {
  if ((opts?.markStale ?? true) && state.loading) pendingForceRefresh = true;
  const generation = ++installedReadGeneration;
  try {
    const installedState = await fetchInstalledState(false);
    if (generation !== installedReadGeneration) return;
    state.installed = installedState.plugins;
    state.uiPluginsEnabled = installedState.uiPluginsEnabled;
    state.hostVersion = installedState.hostVersion;
    ensureCustomMarketplacesLoadedIfNeeded();
    if (opts?.errorId !== undefined) clearCapabilityReconcileError(opts.errorId);
    clearResolvedCapabilityReconcileErrors();
    reconcileCatalogVersions({ requeueCatalogOnDivergence: true });
    emitPluginsShelfMutated({ kind: 'refresh' });
  } catch (error) {
    if (generation !== installedReadGeneration || opts?.errorId === undefined) return;
    capabilityReconcileErrors.add(opts.errorId);
    state.rowErrors[opts.errorId] = errorMessage(error);
  }
}

async function refreshInstalledOnly(locale?: string): Promise<void> {
  if (locale !== undefined) setPluginListLocale(locale);
  const generation = ++installedReadGeneration;
  try {
    const installedState = await fetchInstalledState(true);
    if (generation !== installedReadGeneration || pendingForceRefresh) return;
    state.installed = installedState.plugins;
    state.uiPluginsEnabled = installedState.uiPluginsEnabled;
    state.hostVersion = installedState.hostVersion;
    state.loaded = true;
    state.unsupported = false;
    state.error = null;
    state.errorKind = null;
    ensureCustomMarketplacesLoadedIfNeeded();
    clearResolvedCapabilityReconcileErrors();
    reconcileCatalogVersions();
    emitPluginsShelfMutated({ kind: 'refresh' });
  } catch (error) {
    if (generation !== installedReadGeneration || pendingForceRefresh) return;
    if (!state.loaded) {
      state.unsupported = isMissingRoute(error);
      state.error = state.unsupported ? null : errorMessage(error);
      state.errorKind = state.unsupported ? null : extensionListErrorKind(error);
    }
  }
}

async function reconcileCapabilities(): Promise<void> {
  if (state.capabilitiesUnsupported) return;
  try {
    state.capabilities = await getClientApi().listCapabilities();
    state.capabilitiesLoadFailed = false;
  } catch {
    return;
  }
}

function applyCapabilityStatus(status: AppCapabilityStatus): void {
  const index = state.capabilities.findIndex((capability) => capability.id === status.id);
  if (index >= 0) state.capabilities[index] = status;
  else state.capabilities.push(status);
}

function applyInstalledLocally(summary: AppPluginSummary): void {
  const index = state.installed.findIndex((plugin) => plugin.id === summary.id);
  if (index >= 0) state.installed[index] = summary;
  else state.installed.push(summary);
  const entry = state.entries.find((candidate) => candidate.id === installedCatalogId(summary));
  if (
    entry !== undefined &&
    summary.version !== undefined &&
    summary.version === entry.version
  ) {
    entry.updateAvailable = undefined;
  }
}

function applyEnabledLocally(id: string, enabled: boolean): () => void {
  const plugin = state.installed.find((candidate) => candidate.id === id);
  const previous = plugin?.enabled;
  if (plugin !== undefined) plugin.enabled = enabled;
  return () => {
    if (plugin !== undefined && previous !== undefined) plugin.enabled = previous;
  };
}

function applyRemoveLocally(id: string): void {
  const index = state.installed.findIndex((plugin) => plugin.id === id);
  if (index >= 0) state.installed.splice(index, 1);
}

export function pluginRowShowsInstall(row: PluginViewModel): boolean {
  if (row.customInstallSource !== undefined) {
    return row.installedPlugin === undefined || row.updateAvailable;
  }
  if (row.cloudOnly || row.catalogEntry === undefined) return false;
  if (canReinstallBrokenPlugin(row)) return true;
  if (row.capabilityRequired) {
    const capability = row.capability;
    if (capability === undefined || !capability.supported) return false;
    if (capability.install.running) return true;
    if (isCapabilityRepairNeeded(row)) return true;
    return row.installedPlugin === undefined ||
      (row.updateAvailable && (capability.id === 'kimi-webbridge' || capability.state === 'ready'));
  }
  return row.installedPlugin === undefined || row.updateAvailable;
}

const MEMBERSHIP_PLUGIN_IDS_PENDING_CATALOG_BILLING: ReadonlySet<string> = new Set([
  'kimi-datasource',
  'code-image-generation',
  'image_generation',
]);

const MEMBERSHIP_BILLING_TYPES: ReadonlySet<string> = new Set([
  'membership',
  'member',
  'subscription',
  'credit',
  'credits',
  'metered',
  'pay_per_use',
  'paid',
]);

function readBillingType(billing: unknown): string {
  if (typeof billing === 'string') return billing.trim().toLowerCase();
  if (typeof billing !== 'object' || billing === null || !('type' in billing)) return '';
  const type = billing.type;
  return typeof type === 'string' ? type.trim().toLowerCase() : '';
}

export function isMembershipCreditPlugin(row: PluginViewModel): boolean {
  const billingType = readBillingType(row.catalogEntry?.billing);
  if (billingType === 'free') return false;
  if (MEMBERSHIP_BILLING_TYPES.has(billingType)) return true;
  if (row.catalogEntry !== undefined && !row.official) return false;
  const pluginId = row.catalogEntry?.id ?? row.installedPlugin?.catalogId;
  return pluginId !== undefined && MEMBERSHIP_PLUGIN_IDS_PENDING_CATALOG_BILLING.has(pluginId);
}

export function useCodeMembership(): {
  signedIn: ComputedRef<boolean>;
  hasCodeMembership: ComputedRef<boolean>;
  refreshMembership: () => Promise<void>;
  openLogin: (options?: { onSuccess?: () => void }) => void;
} {
  const auth = authStore();
  const hasCodeMembership = computed(() => {
    if (!auth.signedIn) return false;
    const info = auth.managedUserInfo;
    if (info !== null) return isCodeMembershipPlan(info.userLevel, info.goodsVersion);
    return auth.managedMembership !== 'free';
  });
  return {
    signedIn: computed(() => auth.signedIn),
    hasCodeMembership,
    refreshMembership: async () => {
      if (auth.signedIn && auth.managedMembership !== 'member') {
        await auth.probeMembership();
      }
    },
    openLogin: openLoginDialog,
  };
}

function capabilityStepOk(row: PluginViewModel, stepId: string): boolean {
  return row.capability?.steps.some((step) => step.id === stepId && step.state === 'ok') === true;
}

function rowInstallInProgress(row: PluginViewModel): boolean {
  return row.capability?.install.running === true ||
    state.busy[busyKey(row.installId, 'install')] === true;
}

export function isWebBridgeExtensionDisconnected(row: PluginViewModel): boolean {
  const capability = row.capability;
  if (capability?.id !== 'kimi-webbridge' || !capability.supported) return false;
  if (row.installedPlugin === undefined || !row.installedPlugin.enabled) return false;
  if (rowInstallInProgress(row)) return false;
  if (!capabilityStepOk(row, 'daemon') || !capabilityStepOk(row, 'skill')) return false;
  return capability.steps.find((step) => step.id === 'extension')?.state !== 'ok';
}

export function isKimiCuMacCapability(row: PluginViewModel): boolean {
  const capability = row.capability;
  return isMacosDesktop &&
    capability?.id === 'kimi-cu' &&
    capability.pluginId !== 'kimi-cu-win' &&
    capability.supported;
}

export interface KimiCuPermissionSnapshot {
  readonly accessibility: boolean;
  readonly screenRecording: boolean;
  readonly granted: boolean;
}

export function readKimiCuPermissions(row: PluginViewModel): KimiCuPermissionSnapshot {
  const steps = row.capability?.steps ?? [];
  const accessibility = steps.some((step) => step.id === 'permissions.accessibility' && step.state === 'ok');
  const screenRecording = steps.some((step) => step.id === 'permissions.screenRecording' && step.state === 'ok');
  return { accessibility, screenRecording, granted: accessibility && screenRecording };
}

export function isKimiCuPermissionMissing(row: PluginViewModel): boolean {
  if (!isKimiCuMacCapability(row)) return false;
  if (row.installedPlugin === undefined || !row.installedPlugin.enabled) return false;
  if (rowInstallInProgress(row)) return false;
  if (!capabilityStepOk(row, 'app') || !capabilityStepOk(row, 'service')) return false;
  return !readKimiCuPermissions(row).granted;
}

export function canReinstallBrokenPlugin(row: PluginViewModel): boolean {
  const plugin = row.installedPlugin;
  if (plugin === undefined || plugin.state !== 'error' || plugin.managed) return false;
  if (row.catalogEntry === undefined || row.cloudOnly) return false;
  if (!row.capabilityRequired) return true;
  return row.capability !== undefined && row.capability.supported;
}

export function isCapabilityRepairNeeded(row: PluginViewModel): boolean {
  const plugin = row.installedPlugin;
  const capability = row.capability;
  if (plugin === undefined || plugin.state === 'error' || !plugin.enabled || plugin.managed) return false;
  if (!row.capabilityRequired || capability === undefined || !capability.supported) return false;
  if (capability.state !== 'partial' || rowInstallInProgress(row)) return false;
  if (isWebBridgeExtensionDisconnected(row) || isKimiCuPermissionMissing(row)) return false;
  return capability.steps.some(
    (step) =>
      step.optional !== true &&
      step.state !== 'ok' &&
      step.id !== 'plugin' &&
      step.id !== 'permissions' &&
      !step.id.startsWith('permissions.'),
  );
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

function normalizedLocale(value: string): string {
  return value.replaceAll('_', '-').toLowerCase();
}

function findLocaleBlock(
  entry: AppPluginMarketplaceEntry,
  locale: string | undefined,
): Record<string, unknown> | undefined {
  if (locale === undefined || locale === '' || entry.locale === undefined) return undefined;
  const normalized = normalizedLocale(locale);
  const base = normalized.split('-')[0];
  if (
    base === normalized &&
    entry.defaultLocale !== undefined &&
    normalizedLocale(entry.defaultLocale) !== normalized &&
    sameLocale(locale, entry.defaultLocale)
  ) {
    const defaultBlock = findLocaleBlock(entry, entry.defaultLocale);
    if (defaultBlock !== undefined) return defaultBlock;
  }
  const candidates = base === normalized ? [normalized] : [normalized, base];
  for (const candidate of candidates) {
    for (const [key, value] of Object.entries(entry.locale)) {
      const normalizedKey = normalizedLocale(key);
      if (normalizedKey !== candidate && normalizedKey.split('-')[0] !== candidate) continue;
      if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
        return value as Record<string, unknown>;
      }
    }
  }
  return undefined;
}

function sameLocale(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined || b === undefined) return false;
  const normalizedA = normalizedLocale(a);
  const normalizedB = normalizedLocale(b);
  return normalizedA === normalizedB || normalizedA.split('-')[0] === normalizedB.split('-')[0];
}

function localizedDescription(
  entry: AppPluginMarketplaceEntry,
  locale: string,
  field: 'shortDescription' | 'longDescription',
): string | undefined {
  const block = findLocaleBlock(entry, locale);
  const localizedValue = nonEmptyString(block?.[field]);
  if (localizedValue !== undefined) return localizedValue;
  const topLevelValue = field === 'shortDescription'
    ? entry.shortDescription
    : (entry.longDescription ?? entry.description);
  if (entry.locale === undefined || sameLocale(locale, entry.defaultLocale)) {
    return nonEmptyString(topLevelValue) ?? nonEmptyString(block?.[field]);
  }
  const defaultBlock = findLocaleBlock(entry, entry.defaultLocale);
  const defaultValue = nonEmptyString(defaultBlock?.[field]);
  if (defaultValue !== undefined) return defaultValue;
  return nonEmptyString(topLevelValue);
}

function shortDescription(
  entry: AppPluginMarketplaceEntry | undefined,
  locale: string,
): string | undefined {
  if (entry === undefined) return undefined;
  return localizedDescription(entry, locale, 'shortDescription') ?? '-';
}

function longDescription(
  entry: AppPluginMarketplaceEntry | undefined,
  locale: string,
): string | undefined {
  if (entry === undefined) return undefined;
  return localizedDescription(entry, locale, 'longDescription');
}

function localizedDisplayName(
  entry: AppPluginMarketplaceEntry,
  locale: string,
): string {
  const block = findLocaleBlock(entry, locale);
  const localizedValue = nonEmptyString(block?.['displayName']);
  if (localizedValue !== undefined) return localizedValue;
  if (entry.locale === undefined || sameLocale(locale, entry.defaultLocale)) {
    return entry.displayName;
  }
  const defaultBlock = findLocaleBlock(entry, entry.defaultLocale);
  return nonEmptyString(defaultBlock?.['displayName']) ?? entry.displayName;
}

function isOfficial(entry: AppPluginMarketplaceEntry): boolean {
  if (entry.distribution?.category !== undefined) {
    return entry.distribution.category === 'official';
  }
  return entry.tier === 'official';
}

const HTTP_SHARE_URL = /^https?:\/\//i;

function resolvePluginShareUrl(shareUrl?: string): string | undefined {
  return HTTP_SHARE_URL.test(shareUrl ?? '') && isAllowedRemotePluginInstallSource(shareUrl)
    ? shareUrl
    : undefined;
}

interface MaintainerCandidateSource {
  readonly maintainers?: readonly string[];
  readonly maintainerProfiles?: readonly AppPluginMaintainerProfile[];
}

export function normalizeViewMaintainerProfiles(
  profiles: readonly AppPluginMaintainerProfile[] | undefined,
  names: readonly string[] | undefined,
): readonly AppPluginMaintainerProfile[] | undefined {
  if (profiles !== undefined && profiles.length > 0) {
    const seen = new Set<string>();
    const out: AppPluginMaintainerProfile[] = [];
    for (const item of profiles) {
      const name = item.name.trim();
      if (name.length === 0 || seen.has(name)) continue;
      seen.add(name);
      const avatarUrl = nonEmptyString(item.avatarUrl)?.trim();
      out.push(avatarUrl !== undefined ? { name, avatarUrl } : { name });
    }
    if (out.length > 0) return out;
  }
  if (names !== undefined && names.length > 0) {
    const seen = new Set<string>();
    const out: AppPluginMaintainerProfile[] = [];
    for (const raw of names) {
      const name = raw.trim();
      if (name.length === 0 || seen.has(name)) continue;
      seen.add(name);
      out.push({ name });
    }
    if (out.length > 0) return out;
  }
  return undefined;
}

function candidateMaintainerProfiles(
  source: MaintainerCandidateSource | undefined,
): readonly AppPluginMaintainerProfile[] | undefined {
  return source === undefined
    ? undefined
    : normalizeViewMaintainerProfiles(source.maintainerProfiles, source.maintainers);
}

function resolvePluginMaintainerData(
  ...sources: Array<MaintainerCandidateSource | undefined>
):
  | {
      readonly maintainers: readonly string[];
      readonly maintainerProfiles: readonly AppPluginMaintainerProfile[];
    }
  | undefined {
  const lists = sources
    .map((source) => candidateMaintainerProfiles(source))
    .filter((list): list is readonly AppPluginMaintainerProfile[] => list !== undefined);
  if (lists.length === 0) return undefined;
  const [primary, ...fallbacks] = lists;
  const avatarByLowerName = new Map<string, string>();
  for (const fallback of fallbacks) {
    for (const item of fallback) {
      if (item.avatarUrl === undefined) continue;
      const key = item.name.toLowerCase();
      if (!avatarByLowerName.has(key)) avatarByLowerName.set(key, item.avatarUrl);
    }
  }
  const merged = primary!.map((item) => {
    if (item.avatarUrl !== undefined) return item;
    const fallbackAvatar = avatarByLowerName.get(item.name.toLowerCase());
    return fallbackAvatar !== undefined ? { name: item.name, avatarUrl: fallbackAvatar } : item;
  });
  return {
    maintainers: merged.map((item) => item.name),
    maintainerProfiles: merged,
  };
}

function makeRow(
  parts: {
    catalogEntry?: AppPluginMarketplaceEntry;
    installedPlugin?: AppPluginSummary;
    capability?: AppCapabilityStatus;
    customEntry?: AppCustomPluginMarketplaceEntry;
  },
  locale: string,
): PluginViewModel {
  const { catalogEntry, installedPlugin, capability, customEntry } = parts;
  const capabilityRequired = catalogEntry?.capabilityId !== undefined || capability !== undefined;
  const id = catalogEntry?.id ?? capability?.id ?? installedPlugin?.id;
  if (id === undefined) throw new Error('Plugin row requires an entry, installation, or capability');
  const sameVersion =
    installedPlugin?.version !== undefined &&
    catalogEntry?.version !== undefined &&
    installedPlugin.version === catalogEntry.version;
  const shareLink =
    installedPlugin === undefined || installedPlugin.origin === 'custom'
      ? resolvePluginShareUrl(customEntry?.shareUrl)
      : undefined;
  const resolvedMaintainers = resolvePluginMaintainerData(catalogEntry, customEntry, installedPlugin);
  return {
    id,
    installId: catalogEntry?.capabilityId ?? capability?.id ?? catalogEntry?.id ?? installedPlugin?.id ?? id,
    catalogEntry,
    installedPlugin,
    capability,
    capabilityRequired,
    capabilityUnavailable: capabilityRequired && capability === undefined,
    cloudOnly:
      catalogEntry?.platforms !== undefined &&
      catalogEntry.platforms.length > 0 &&
      catalogEntry.platforms.every((platform) => platform === 'cloud'),
    official: catalogEntry === undefined ? capability !== undefined : isOfficial(catalogEntry),
    displayName:
      catalogEntry === undefined
        ? (capability?.displayName ?? installedPlugin?.displayName ?? id)
        : localizedDisplayName(catalogEntry, locale),
    shortDescription:
      shortDescription(catalogEntry, locale) ??
      nonEmptyString(installedPlugin?.shortDescription) ??
      nonEmptyString(installedPlugin?.description) ??
      nonEmptyString(capability?.description) ??
      '-',
    longDescription:
      longDescription(catalogEntry, locale) ??
      nonEmptyString(installedPlugin?.longDescription) ??
      nonEmptyString(installedPlugin?.description) ??
      nonEmptyString(capability?.description),
    ...(resolvedMaintainers !== undefined
      ? {
          maintainers: resolvedMaintainers.maintainers,
          maintainerProfiles: resolvedMaintainers.maintainerProfiles,
        }
      : {}),
    iconUrl:
      nonEmptyString(catalogEntry?.iconUrl) ??
      nonEmptyString(customEntry?.iconUrl) ??
      nonEmptyString(installedPlugin?.icon) ??
      nonEmptyString(installedPlugin?.ui?.icon),
    ...(shareLink !== undefined ? { shareLink } : {}),
    updateAvailable:
      installedPlugin !== undefined && catalogEntry?.updateAvailable === true && !sameVersion,
  };
}

function makeCustomRow(
  entry: AppCustomPluginMarketplaceEntry,
  marketplace: AppCustomPluginMarketplace,
  key: string,
  installedPlugin: AppPluginSummary | undefined,
): PluginViewModel {
  const shareLink = resolvePluginShareUrl(entry.shareUrl);
  const resolvedMaintainers = resolvePluginMaintainerData(entry, installedPlugin);
  return {
    id: entry.id,
    installId: `${key}:${entry.id}`,
    installedPlugin,
    capabilityRequired: false,
    capabilityUnavailable: false,
    cloudOnly: false,
    official: false,
    displayName: entry.displayName,
    shortDescription:
      nonEmptyString(entry.shortDescription) ??
      nonEmptyString(installedPlugin?.shortDescription) ??
      nonEmptyString(installedPlugin?.description) ??
      '-',
    longDescription:
      nonEmptyString(entry.longDescription) ??
      nonEmptyString(installedPlugin?.longDescription) ??
      nonEmptyString(installedPlugin?.description),
    ...(resolvedMaintainers !== undefined
      ? {
          maintainers: resolvedMaintainers.maintainers,
          maintainerProfiles: resolvedMaintainers.maintainerProfiles,
        }
      : {}),
    iconUrl:
      nonEmptyString(entry.iconUrl) ??
      nonEmptyString(installedPlugin?.icon) ??
      nonEmptyString(installedPlugin?.ui?.icon),
    ...(shareLink !== undefined ? { shareLink } : {}),
    updateAvailable:
      installedPlugin !== undefined && isPluginVersionAhead(entry.version, installedPlugin.version),
    customMarketplaceId: marketplace.id,
    customMarketplaceTitle: marketplace.title,
    customInstallSource: entry.installSource,
    ...(entry.version !== undefined ? { customVersion: entry.version } : {}),
  };
}

function installedPluginForCapability(
  capability: AppCapabilityStatus,
  installedById: ReadonlyMap<string, AppPluginSummary>,
): AppPluginSummary | undefined {
  const current = installedById.get(capability.pluginId ?? capability.id);
  if (current !== undefined && current.origin !== 'custom') return current;
  if (capability.id !== 'kimi-webbridge') return undefined;
  const legacy = installedById.get('kimi-webbridge');
  return legacy?.origin === 'custom' ? undefined : legacy;
}

function installedTimestamp(row: PluginViewModel): number | undefined {
  const value = row.installedPlugin?.installedAt;
  if (value === undefined) return undefined;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : undefined;
}

function originRank(origin: keyof PluginInstalledGroups): number {
  if (origin === 'custom') return 0;
  return origin === 'managed' ? 1 : 2;
}

function installedGroup(row: PluginViewModel): keyof PluginInstalledGroups {
  if (row.installedPlugin?.managed === true) return 'managed';
  const origin = row.installedPlugin?.origin ?? 'unknown';
  if (origin === 'marketplace' || origin === 'custom') return origin;
  if (state.loaded && state.error === null && state.catalogError === null) {
    return row.catalogEntry === undefined ? 'custom' : 'marketplace';
  }
  return 'custom';
}

function compareInstalledRows(a: PluginViewModel, b: PluginViewModel): number {
  const originDifference = originRank(installedGroup(a)) - originRank(installedGroup(b));
  if (originDifference !== 0) return originDifference;
  const aTime = installedTimestamp(a);
  const bTime = installedTimestamp(b);
  if (aTime !== undefined && bTime !== undefined && aTime !== bTime) return bTime - aTime;
  if (aTime !== undefined && bTime === undefined) return -1;
  if (aTime === undefined && bTime !== undefined) return 1;
  const aId = a.installedPlugin?.id ?? a.id;
  const bId = b.installedPlugin?.id ?? b.id;
  return aId < bId ? -1 : aId > bId ? 1 : 0;
}

export function pluginUsesInstalledCapabilities(
  row: PluginViewModel,
  sourceView: PluginSourceView,
): boolean {
  if (row.installedPlugin === undefined) return false;
  if (sourceView === 'installed') return true;
  if (row.customInstallSource !== undefined) return !row.updateAvailable;
  if (row.catalogEntry === undefined) return true;
  const version = row.catalogEntry.version;
  return version !== undefined && version === row.installedPlugin.version;
}

async function loadPluginCapabilities(
  row: PluginViewModel,
  sourceView: PluginSourceView,
  locale: string,
): Promise<AppPluginCapabilities> {
  if (
    sourceView !== 'installed' &&
    row.customInstallSource !== undefined &&
    (row.installedPlugin === undefined || row.updateAvailable)
  ) {
    return getClientApi().previewPlugin({ source: row.customInstallSource, locale });
  }
  if (!pluginUsesInstalledCapabilities(row, sourceView) && row.catalogEntry !== undefined) {
    return getClientApi().previewPlugin({
      marketplaceId: row.catalogEntry.id,
      expectedVersion: row.catalogEntry.version,
      expectedSha256: row.catalogEntry.sha256sum,
      locale,
    });
  }
  if (row.installedPlugin !== undefined) {
    return getClientApi().getPluginInfo(row.installedPlugin.id, locale);
  }
  if (row.catalogEntry !== undefined) {
    return getClientApi().previewPlugin({
      marketplaceId: row.catalogEntry.id,
      expectedVersion: row.catalogEntry.version,
      expectedSha256: row.catalogEntry.sha256sum,
      locale,
    });
  }
  return { skills: [], mcpServers: [] };
}

function applyGovernanceLocally(pluginId: string, governance: AppPluginUiGovernance): void {
  const index = state.installed.findIndex((candidate) => candidate.id === pluginId);
  if (index >= 0) {
    state.installed[index] = {
      ...state.installed[index]!,
      uiGovernance: governance,
    };
  }
  for (const listener of governanceChangeListeners) {
    listener(pluginId, governance);
  }
}

export interface PluginInstallOptions {
  confirmStopProcesses?: () => Promise<boolean>;
  grantPermissions?: boolean;
  trustLocalProcess?: boolean;
  overwrite?: boolean;
}

async function installEntry(
  entry: AppPluginMarketplaceEntry,
  options?: PluginInstallOptions,
): Promise<PluginInstallResult> {
  const currentEntry = state.entries.find((candidate) => candidate.id === entry.id);
  if (currentEntry === undefined) return 'failed';
  if (currentEntry.capabilityId !== undefined) {
    return setupCapability(currentEntry.capabilityId, options);
  }
  let result: PluginInstallResult = 'failed';
  let installedId: string | undefined;
  const completed = await run(currentEntry.id, 'install', async () => {
    const input = {
      marketplaceId: currentEntry.id,
      expectedVersion: currentEntry.version,
      expectedSha256: currentEntry.sha256sum,
      ...(options?.grantPermissions === undefined
        ? {}
        : { grantPermissions: options.grantPermissions }),
      ...(options?.trustLocalProcess === undefined
        ? {}
        : { trustLocalProcess: options.trustLocalProcess }),
    };
    try {
      const installed = options?.overwrite === true
        ? await getClientApi().installPlugin(input, { overwrite: true })
        : await getClientApi().installPlugin(input);
      installedId = installed.id;
      applyInstalledLocally(installed);
      result = 'installed';
    } catch (error) {
      const conflict = pluginInstallConflict(error);
      if (conflict === undefined) throw error;
      lastInstallConflicts.set(currentEntry.id, conflict);
      result = 'conflict';
    }
  });
  if (completed && installedId !== undefined) emitPluginsShelfMutated({ kind: 'install', pluginId: installedId });
  return completed ? result : 'failed';
}

async function installFromSource(
  source: string,
  opts?: {
    overwrite?: boolean;
    grantPermissions?: boolean;
    trustLocalProcess?: boolean;
    rowId?: string;
  },
): Promise<PluginSourceInstallResult> {
  let conflict: PluginInstallConflict | undefined;
  let installed: AppPluginSummary | undefined;
  const targetRowId = opts?.rowId ?? CUSTOM_INSTALL_ROW_ID;
  lastInstalledSources.delete(targetRowId);
  const input =
    opts?.grantPermissions === undefined && opts?.trustLocalProcess === undefined
      ? source
      : {
          source,
          ...(opts?.grantPermissions !== undefined
            ? { grantPermissions: opts.grantPermissions }
            : {}),
          ...(opts?.trustLocalProcess !== undefined
            ? { trustLocalProcess: opts.trustLocalProcess }
            : {}),
        };
  await run(targetRowId, 'install', async () => {
    try {
      installed = opts?.overwrite === true
        ? await getClientApi().installPlugin(input, { overwrite: true })
        : await getClientApi().installPlugin(input);
      applyInstalledLocally(installed);
    } catch (error) {
      conflict = pluginInstallConflict(error);
      throw error;
    }
  });
  if (conflict !== undefined) {
    state.rowErrors[targetRowId] = undefined;
    lastInstallConflicts.set(targetRowId, conflict);
    return { status: 'conflict', conflict };
  }
  if (installed === undefined) return { status: 'failed' };
  emitPluginsShelfMutated({ kind: 'install', pluginId: installed.id });
  lastInstalledSources.set(targetRowId, installed);
  return { status: 'installed', displayName: installed.displayName || installed.id };
}

async function installCustomRow(
  row: PluginViewModel & { customInstallSource: string },
  options?: PluginInstallOptions,
): Promise<PluginInstallResult> {
  const result = await installFromSource(row.customInstallSource, {
    overwrite: row.installedPlugin !== undefined || options?.overwrite === true,
    ...(options?.grantPermissions !== undefined ? { grantPermissions: options.grantPermissions } : {}),
    ...(options?.trustLocalProcess !== undefined ? { trustLocalProcess: options.trustLocalProcess } : {}),
    rowId: row.installId,
  });
  return result.status;
}

async function setupCapability(
  id: string,
  options?: PluginInstallOptions,
): Promise<PluginInstallResult> {
  let result: PluginInstallResult = 'failed';
  const completed = await run(id, 'install', async () => {
    let stopRunningProcesses = false;
    for (;;) {
      try {
        await getClientApi().installCapability(id, stopRunningProcesses ? { stopRunningProcesses: true } : undefined);
      } catch (error) {
        if (!(isDaemonApiError(error) && error.code === 40924)) throw error;
      }
      const settled = await awaitCapabilitySettle(id);
      if (settled === undefined) return;
      await applySettled(id, settled);
      if (settled.install.confirmationRequired === 'stop-processes') {
        if (stopRunningProcesses || !await options?.confirmStopProcesses?.()) {
          result = 'cancelled';
          return;
        }
        stopRunningProcesses = true;
        continue;
      }
      if (settled.install.error !== undefined) throw new Error(settled.install.error);
      result = 'installed';
      return;
    }
  });
  return completed ? result : 'failed';
}

async function refreshCapability(id: string): Promise<AppCapabilityStatus | undefined> {
  if (state.capabilitiesUnsupported) return undefined;
  const generation = (capabilityReadGenerations.get(id) ?? 0) + 1;
  capabilityReadGenerations.set(id, generation);
  try {
    const status = await getClientApi().getCapability(id);
    if (capabilityReadGenerations.get(id) !== generation) return undefined;
    applyCapabilityStatus(status);
    return status;
  } catch {
    return undefined;
  }
}

function isCapabilityPermissionInterruption(error: unknown): boolean {
  if (error instanceof Error && error.message.startsWith('command timed out after ')) return true;
  if (error instanceof Error && error.name === 'AbortError') return true;
  return isDaemonNetworkError(error) && error.phase === 'fetch' && error.status === undefined;
}

export interface CapabilityPermissionRequestResult {
  readonly status?: AppCapabilityStatus;
  readonly failed: boolean;
}

async function requestCapabilityPermissions(
  id: string,
): Promise<CapabilityPermissionRequestResult> {
  const generation = (capabilityReadGenerations.get(id) ?? 0) + 1;
  capabilityReadGenerations.set(id, generation);
  try {
    const status = await getClientApi().requestCapabilityPermissions(id);
    if (capabilityReadGenerations.get(id) === generation) {
      applyCapabilityStatus(status);
    }
    return { status, failed: false };
  } catch (error) {
    if (isCapabilityPermissionInterruption(error)) {
      const refreshed = await refreshCapability(id);
      return {
        status: refreshed ?? state.capabilities.find((candidate) => candidate.id === id),
        failed: false,
      };
    }
    return { failed: true };
  }
}

export function canPickLocalPluginDirectory(): boolean {
  if (typeof window === 'undefined') return false;
  const desktop = (
    window as {
      kimiDesktop?: {
        showOpenDialog?: (opts: Record<string, unknown>) => Promise<{ canceled: boolean; filePaths: string[] }>;
      };
    }
  ).kimiDesktop;
  return typeof desktop?.showOpenDialog === 'function';
}

export async function pickLocalPluginDirectory(title?: string): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  const desktop = (
    window as {
      kimiDesktop?: {
        showOpenDialog?: (opts: Record<string, unknown>) => Promise<{ canceled: boolean; filePaths: string[] }>;
      };
    }
  ).kimiDesktop;
  if (typeof desktop?.showOpenDialog !== 'function') return null;
  const result = await desktop.showOpenDialog({
    ...(title ? { title } : {}),
    properties: ['openDirectory'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0] ?? null;
}

export function usePlugins(options: { locale?: MaybeRefOrGetter<string> } = {}) {
  const locale = () => toValue(options.locale) || 'en';
  const rows = computed<PluginViewModel[]>(() => {
    const currentLocale = locale();
    const entriesByCapability = new Map(
      state.capabilities.map((capability) => [capability.id, capability]),
    );
    const installedById = new Map(state.installed.map((plugin) => [plugin.id, plugin]));
    const installedByCatalogId = new Map(
      state.installed.flatMap((plugin) =>
        plugin.catalogId === undefined ? [] : [[plugin.catalogId, plugin] as const],
      ),
    );
    const claimedInstalled = new Set<string>();
    const claimedCapabilities = new Set<string>();
    const result: PluginViewModel[] = [];

    for (const catalogEntry of state.entries) {
      const capability = catalogEntry.capabilityId === undefined
        ? undefined
        : entriesByCapability.get(catalogEntry.capabilityId);
      const installedPlugin =
        capability === undefined
          ? installedPluginForCatalogEntry(catalogEntry.id, installedByCatalogId, installedById)
          : installedPluginForCapability(capability, installedById);
      if (installedPlugin !== undefined) claimedInstalled.add(installedPlugin.id);
      if (capability !== undefined) claimedCapabilities.add(capability.id);
      result.push(makeRow({ catalogEntry, installedPlugin, capability }, currentLocale));
    }

    const catalogIsEmpty = state.loaded && state.catalogError === null && state.entries.length === 0;
    for (const capability of state.capabilities) {
      if (catalogIsEmpty || claimedCapabilities.has(capability.id)) continue;
      const installedPlugin = installedPluginForCapability(capability, installedById);
      if (installedPlugin === undefined) continue;
      claimedInstalled.add(installedPlugin.id);
      result.push(makeRow({ installedPlugin, capability }, currentLocale));
    }

    const customEntriesById = new Map<string, AppCustomPluginMarketplaceEntry>();
    for (const marketplace of state.customMarketplaces ?? []) {
      for (const entry of marketplace.entries) {
        const key = entry.id.toLowerCase();
        const existing = customEntriesById.get(key);
        if (existing === undefined) {
          customEntriesById.set(key, entry);
        } else {
          const nextIconUrl = nonEmptyString(existing.iconUrl) ?? nonEmptyString(entry.iconUrl);
          const nextShareUrl =
            resolvePluginShareUrl(existing.shareUrl) ?? resolvePluginShareUrl(entry.shareUrl);
          const nextMaintainers = resolvePluginMaintainerData(existing, entry);
          if (
            nextIconUrl !== existing.iconUrl ||
            nextShareUrl !== existing.shareUrl ||
            nextMaintainers !== undefined
          ) {
            customEntriesById.set(key, {
              ...existing,
              ...(nextIconUrl !== undefined ? { iconUrl: nextIconUrl } : {}),
              ...(nextShareUrl !== undefined ? { shareUrl: nextShareUrl } : {}),
              ...(nextMaintainers !== undefined
                ? {
                    maintainers: nextMaintainers.maintainers,
                    maintainerProfiles: nextMaintainers.maintainerProfiles,
                  }
                : {}),
            });
          }
        }
      }
    }
    for (const installedPlugin of state.installed) {
      if (claimedInstalled.has(installedPlugin.id)) continue;
      const customEntry =
        installedPlugin.origin !== 'marketplace'
          ? customEntriesById.get(installedPlugin.id.toLowerCase())
          : undefined;
      result.push(makeRow({ installedPlugin, customEntry }, currentLocale));
    }
    return result;
  });

  const marketplaceRows = computed(() =>
    rows.value.filter((row) => row.catalogEntry !== undefined || row.capability !== undefined),
  );
  const officialRows = computed(() => marketplaceRows.value.filter((row) => row.official));
  const curatedRows = computed(() => marketplaceRows.value.filter((row) => !row.official));
  const capabilityRows = computed(() =>
    marketplaceRows.value.filter((row) => row.capabilityRequired),
  );
  const customMarketplaceGroups = computed<PluginCustomMarketplaceGroup[]>(() => {
    const installedById = new Map(
      state.installed.map((plugin) => [plugin.id.toLowerCase(), plugin]),
    );
    return (state.customMarketplaces ?? []).map((marketplace) => {
      const key = `custom:${marketplace.pluginId}:${marketplace.id}`;
      return {
        key,
        id: marketplace.id,
        pluginId: marketplace.pluginId,
        title: marketplace.title,
        ...(marketplace.error !== undefined ? { error: marketplace.error } : {}),
        rows: marketplace.entries.map((entry) =>
          makeCustomRow(entry, marketplace, key, installedById.get(entry.id.toLowerCase())),
        ),
      };
    });
  });
  const customMarketplaceRows = computed(() =>
    customMarketplaceGroups.value.flatMap((group) => group.rows),
  );
  const installedRows = computed(() =>
    rows.value
      .filter((row) => row.installedPlugin !== undefined)
      .slice()
      .sort(compareInstalledRows),
  );
  const installedGroups = computed<PluginInstalledGroups>(() => ({
    custom: installedRows.value.filter((row) => installedGroup(row) === 'custom'),
    managed: installedRows.value.filter((row) => installedGroup(row) === 'managed'),
    marketplace: installedRows.value.filter((row) => installedGroup(row) === 'marketplace'),
  }));

  return {
    state,
    rows,
    marketplaceRows,
    officialRows,
    curatedRows,
    capabilityRows,
    customMarketplaceGroups,
    customMarketplaceRows,
    installedRows,
    installedGroups,
    probeSupport,
    clearRowErrors: () => {
      capabilityReconcileErrors.clear();
      state.rowErrors = {};
    },
    refresh,
    refreshCustomMarketplaces,
    refreshInstalledOnly,
    setPluginListLocale,
    previewSource: async (source: string) => {
      const api = getClientApi();
      return typeof api.previewPlugin === 'function'
        ? api.previewPlugin({ source })
        : undefined;
    },
    refreshCapability,
    requestCapabilityPermissions,
    loadPluginCapabilities: (
      row: PluginViewModel,
      sourceView: PluginSourceView,
    ) => loadPluginCapabilities(row, sourceView, locale()),
    install: installEntry,
    installRow: async (row: PluginViewModel, options?: PluginInstallOptions): Promise<PluginInstallResult> => {
      if (row.customInstallSource !== undefined) {
        return installCustomRow({ ...row, customInstallSource: row.customInstallSource }, options);
      }
      if (row.catalogEntry === undefined) return 'failed';
      return installEntry(row.catalogEntry, options);
    },
    installSource: installFromSource,
    reinstallPlugin: async (
      id: string,
      opts?: { grantPermissions?: boolean; trustLocalProcess?: boolean },
    ): Promise<AppPluginSummary | undefined> => {
      const existing = state.installed.find((candidate) => candidate.id === id);
      const source = existing?.originalSource;
      if (!source) return undefined;
      let installed: AppPluginSummary | undefined;
      const completed = await run(id, 'install', async () => {
        installed = await getClientApi().installPlugin({
          source,
          ...(opts?.grantPermissions !== undefined
            ? { grantPermissions: opts.grantPermissions }
            : {}),
          ...(opts?.trustLocalProcess !== undefined
            ? { trustLocalProcess: opts.trustLocalProcess }
            : {}),
        }, { overwrite: true });
        applyInstalledLocally(installed);
      });
      if (completed && installed !== undefined) {
        emitPluginsShelfMutated({ kind: 'install', pluginId: installed.id });
      }
      return completed ? installed : undefined;
    },
    reloadLocalPlugin: async (id: string): Promise<AppPluginSummary | undefined> => {
      const existing = state.installed.find((candidate) => candidate.id === id);
      if (existing?.source !== 'local-path' || !existing.originalSource) return undefined;
      const source = existing.originalSource;
      let installed: AppPluginSummary | undefined;
      const completed = await run(
        id,
        'reload',
        async () => {
          installed = await getClientApi().installPlugin(
            { source, grantPermissions: true },
            { overwrite: true },
          );
          applyInstalledLocally(installed);
        },
        { fullRefresh: false },
      );
      if (completed && installed !== undefined) {
        emitPluginsShelfMutated({ kind: 'reload', pluginId: installed.id });
      }
      return completed ? installed : undefined;
    },
    getGovernance: async (pluginId: string): Promise<AppPluginUiGovernance | undefined> => {
      try {
        const governance = await getClientApi().getPluginGovernance(pluginId);
        applyGovernanceLocally(pluginId, governance);
        return governance;
      } catch {
        return undefined;
      }
    },
    approvePendingPermissions: async (
      pluginId: string,
      opts?: { localProcessTrusted?: boolean },
    ): Promise<AppPluginUiGovernance | undefined> => {
      let updated: AppPluginUiGovernance | undefined;
      const ok = await run(
        pluginId,
        'governance',
        async () => {
          updated = await getClientApi().updatePluginGovernance(pluginId, {
            approvePermissions: true,
            ...(opts?.localProcessTrusted !== undefined
              ? { localProcessTrusted: opts.localProcessTrusted }
              : {}),
          });
          applyGovernanceLocally(pluginId, updated);
        },
        { fullRefresh: false },
      );
      if (ok && updated !== undefined) {
        emitPluginsShelfMutated({ kind: 'governance', pluginId });
      }
      return ok ? updated : undefined;
    },
    updateWorkspaceScope: async (
      pluginId: string,
      scopeMode: 'all' | 'workspace',
      enabledWorkspaceIds?: string[],
    ): Promise<AppPluginUiGovernance | undefined> => {
      let updated: AppPluginUiGovernance | undefined;
      const ok = await run(
        pluginId,
        'governance',
        async () => {
          updated = await getClientApi().updatePluginGovernance(pluginId, {
            scopeMode,
            ...(enabledWorkspaceIds !== undefined ? { enabledWorkspaceIds } : {}),
          });
          applyGovernanceLocally(pluginId, updated);
        },
        { fullRefresh: false },
      );
      if (ok && updated !== undefined) {
        emitPluginsShelfMutated({ kind: 'governance', pluginId });
      }
      return ok ? updated : undefined;
    },
    updateDisabledCapabilities: async (
      pluginId: string,
      disabledCapabilities: string[],
    ): Promise<AppPluginUiGovernance | undefined> => {
      let updated: AppPluginUiGovernance | undefined;
      const ok = await run(
        pluginId,
        'governance',
        async () => {
          updated = await getClientApi().updatePluginGovernance(pluginId, {
            disabledCapabilities,
          });
          applyGovernanceLocally(pluginId, updated);
        },
        { fullRefresh: false },
      );
      if (ok && updated !== undefined) {
        emitPluginsShelfMutated({ kind: 'governance', pluginId });
      }
      return ok ? updated : undefined;
    },
    updatePluginSettings: async (
      pluginId: string,
      values: Record<string, unknown>,
    ): Promise<AppPluginUiGovernance | undefined> => {
      let updated: AppPluginUiGovernance | undefined;
      const ok = await run(
        pluginId,
        'settings',
        async () => {
          updated = await getClientApi().updatePluginSettings(pluginId, values);
          applyGovernanceLocally(pluginId, updated);
        },
        { fullRefresh: false },
      );
      if (ok && updated !== undefined) {
        emitPluginsShelfMutated({ kind: 'settings', pluginId });
      }
      return ok ? updated : undefined;
    },
    lastErrorFor: (id: string) => lastRowErrors.get(id),
    lastConflictFor: (id: string) => lastInstallConflicts.get(id),
    lastInstalledFor: (id: string) => lastInstalledSources.get(id),
    setupCapability,
    remove: async (id: string, opts?: { deleteData?: boolean }) => {
      const capability = state.capabilities.find(
        (candidate) => candidate.id === id || candidate.pluginId === id,
      );
      const ok = await run(id, 'remove', async () => {
        try {
          if (opts === undefined) {
            await getClientApi().removePlugin(id);
          } else {
            await getClientApi().removePlugin(id, opts);
          }
        } catch (error) {
          if (!isPluginNotFound(error)) throw error;
        }
        applyRemoveLocally(id);
        if (capability?.state === 'ready') capability.state = 'partial';
      });
      if (ok) emitPluginsShelfMutated({ kind: 'remove', pluginId: id });
    },
    setEnabled: async (id: string, enabled: boolean) => {
      const revert = applyEnabledLocally(id, enabled);
      const ok = await run(
        id,
        'toggle',
        async () => {
          try {
            await getClientApi().setPluginEnabled(id, enabled);
          } catch (error) {
            if (isPluginNotFound(error)) {
              applyRemoveLocally(id);
              const capability = state.capabilities.find(
                (candidate) => candidate.id === id || candidate.pluginId === id,
              );
              if (capability?.state === 'ready') capability.state = 'partial';
              void refresh(true);
              return;
            }
            revert();
            throw error;
          }
        },
        { fullRefresh: false },
      );
      if (ok) emitPluginsShelfMutated({ kind: 'toggle', pluginId: id });
    },
    reloadPlugins: async () => {
      await getClientApi().reloadPlugins();
      await refresh(true);
    },
    busyKey,
  };
}
