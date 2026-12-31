import { computed, watch, type ComputedRef } from 'vue';
import type {
  AppPluginSummary, AppPluginUiGovernance, AppPluginUiManifest, AppPluginUiPermissions,
  KimiWebApi, PluginWsHookInvokeFrame, PluginWsToolCallFrame,
} from '../../core/api';
import { hasDeclaredPluginUiPermissions, type SlashCommand } from '../../core/lib';
import { getClientApi } from '../client/api';
import { onPluginGovernanceUpdated, onPluginsShelfMutated, usePlugins } from '../composables/plugins/usePlugins';
import { useSessionModes } from '../composables/useSessionModes';
import { useWorkspaceViews } from '../composables/useWorkspaceViews';
import { configStore } from '../stores/config';
import { connectionStore, getEventConn } from '../stores/connection';
import {
  findPluginSlashCommand, runPluginSlashCommand,
  triggerPluginSelectionAction, triggerPluginSessionCardAction,
} from './host/rpcCoreAndUi';
import {
  dispatchPluginRpc, resolvePluginMentionItemContext,
  resolvePluginToolPresentation, searchPluginMentionSource,
} from './host/rpcSessionWorkspaceAndAgent';
import {
  bindingForPort, bindPortToInstance, bootPluginsWithSessionCardsIfVisible,
  checkLocalPluginPageAvailability, closePluginPage, closePortBinding,
  consumeWebPluginCallbackLocation, dispatchPluginDeepLink, disposeAllAuxiliaryFrames,
  emitPluginsListChanged, ensurePluginMarketplacePageFrame, ensurePluginPageFrame,
  ensurePluginPanelFrame, ensurePluginSessionCardFrame, flushPendingDeepLinks,
  getBoundMarketplacePageIds, handleWindowMessage, invokePortCallback, isPluginPanelKeptAlive,
  openPluginPage, registerMarketplacePageIframeWindow,
  registerPageIframeWindow, registerPanelIframeWindow, registerSessionCardIframeWindow,
  removeKeepAlivePluginPanel, seedStaticContributions, sendEventToInstance, setPortRpcDispatcher,
  setSessionInfoPanelOpen, settleActivationWaiters, teardownPluginMarketplacePageFrame,
  teardownPluginPageFrame, teardownPluginPanelFrame, teardownPluginSessionCardFrame,
  touchKeepAlivePluginPanel,
} from './host/sandboxFrames';
import {
  activateSessionHookAndToolPlugins, buildEnvPayload, buildPluginIframeAllow,
  buildPluginIframeSandbox, declaredPermissionsFor, detectDefaultHostEnvironment,
  doesPluginNeedPermissionApproval, effectivePermissionsFor, generateHandshakeNonce,
  hasScopePermission, isPluginEligibleForActivation, refreshClientModelCatalogQuietly,
  refreshReactiveContributionTitles, resolveEffectiveContributionTitle,
  resolvePluginContributionIcon, shouldEagerBootInstance, upsertShelfInstalledSummary,
} from './host/securityAndPresentation';
import {
  attachPluginSessionWatchers, releaseAllWatchedSessions, resetPluginStreamTracking,
} from './host/sessionStreamBridge';
import {
  bumpRegistry, clearPluginDiagnostics, createHostAbortError, dismissPluginCrashError,
  hostLifecycleHooks, hostState, nextBootNonce, nextCallbackId, PLUGIN_HOOK_INVOKE_TIMEOUT_MS,
  recordPluginDiagnostic, reportPluginSandboxCrash,
  type ActivationWaiter, type PluginMessagePortLike, type PluginSandboxInstance,
  type RegisteredCommandInternal, type UiPluginHostDelegates, type UiPluginHostFrameDescriptor,
  type UiPluginMarketplacePageEntry, type UiPluginMentionSourceEntry, type UiPluginPageEntry,
  type UiPluginPanelEntry, type UiPluginSelectionActionEntry, type UiPluginSessionCardEntry,
} from './host/stateAndTypes';
import { activePluginPageKey } from './pluginPageRouteBridge';

export {
  activatePluginsForToolCall, activateSessionHookAndToolPlugins, buildPluginIframeAllow,
  buildPluginIframeSandbox, doesPluginNeedPermissionApproval, matchesToolCallActivationEvent,
  resolvePluginContributionIcon, resolvePluginViewUrl,
} from './host/securityAndPresentation';
export { emitPluginSessionEvent, handlePluginConversationFrame } from './host/sessionStreamBridge';
export {
  closePluginPage, consumeWebPluginCallbackLocation, dispatchPluginDeepLink,
  ensurePluginMarketplacePageFrame, ensurePluginPageFrame, ensurePluginPanelFrame,
  ensurePluginSessionCardFrame, isPluginPanelKeptAlive, openPluginPage, registerHostIframeWindow,
  registerMarketplacePageIframeWindow, registerPageIframeWindow, registerPanelIframeWindow,
  registerSessionCardIframeWindow, removeKeepAlivePluginPanel, setSessionInfoPanelOpen,
  teardownPluginMarketplacePageFrame, teardownPluginPageFrame, teardownPluginPanelFrame,
  teardownPluginSessionCardFrame, touchKeepAlivePluginPanel,
} from './host/sandboxFrames';
export {
  findPluginSlashCommand, runPluginSlashCommand,
  triggerPluginSelectionAction, triggerPluginSessionCardAction,
} from './host/rpcCoreAndUi';
export {
  resolvePluginMentionItemContext, resolvePluginToolPresentation, searchPluginMentionSource,
} from './host/rpcSessionWorkspaceAndAgent';
export {
  MAX_KEEP_ALIVE_PLUGIN_PANELS, MAX_PLUGIN_BROWSER_TABS, MAX_PLUGIN_DIAGNOSTICS,
  MAX_PLUGIN_OPEN_BROWSER_CALLS_PER_WINDOW, PLUGIN_HOOK_INVOKE_TIMEOUT_MS,
  PLUGIN_OPEN_BROWSER_RATE_WINDOW_MS, RESERVED_BUILTIN_SLASH_COMMANDS,
  SESSION_CARD_MAX_HEADER_ACTIONS, SESSION_CARD_MAX_HEIGHT,
  clearPluginDiagnostics, dismissPluginCrashError, recordPluginDiagnostic, reportPluginSandboxCrash,
  type ClosePluginPageOptions, type OpenPluginPageOptions, type PluginInstallConfirmationTarget,
  type PluginLocalizedTitleMap, type PluginMessagePortLike, type PluginOpenBrowserOptions,
  type PluginSelectionActionPayload, type PluginSessionCardHeaderActionItem,
  type PluginSessionCardTone, type PluginTitleSpec, type RedactedInstalledPluginEntry,
  type ResolvedPluginContributionIcon, type SessionCardHeaderAction,
  type UiPluginBrowserTabInspection, type UiPluginCommandEntry, type UiPluginDiagnosticEntry,
  type UiPluginHostDelegates, type UiPluginHostFrameDescriptor, type UiPluginMarketplacePageEntry,
  type UiPluginMentionSearchItem, type UiPluginMentionSourceEntry, type UiPluginOpenBrowserInput,
  type UiPluginPageEntry, type UiPluginPanelEntry, type UiPluginPickedFilePayload,
  type UiPluginSavedFilePayload, type UiPluginSelectionActionEntry, type UiPluginSessionCardEntry,
  type UiPluginToolPresentation,
} from './host/stateAndTypes';

setPortRpcDispatcher(dispatchPluginRpc);

function fingerprintFor(summary: AppPluginSummary): string {
  const eff = effectivePermissionsFor(summary);
  const gov = summary.uiGovernance;
  const ui = summary.ui;
  return JSON.stringify([
    summary.version ?? '',
    summary.installedAt,
    summary.updatedAt ?? '',
    summary.assetToken ?? '',
    summary.icon ?? '',
    ui?.icon ?? '',
    ui?.main ?? '',
    doesPluginNeedPermissionApproval(summary),
    gov?.localProcessTrusted === true,
    gov?.disabledCapabilities ?? [],
    eff.network ?? [],
    eff.sandbox ?? [],
    eff.scopes ?? [],
    ui?.activationEvents ?? [],
    (ui?.pages ?? []).map((p) => [p.id, p.icon ?? '', p.url ?? '']),
    (ui?.panels ?? []).map((p) => [p.id, p.icon ?? '', p.url ?? '', p.expandable !== false, p.keepAlive === true]),
    (ui?.sessionCards ?? []).map((c) => [c.id, c.url ?? '', c.order ?? 0, c.collapsed ?? null]),
    (ui?.marketplaces ?? []).map((m) => [m.id, m.url, m.page ?? '']),
  ]);
}

function createSandboxInstanceRecord(init: {
  pluginId: string;
  displayName: string;
  pluginIcon?: string;
  version: string;
  source: AppPluginSummary['source'];
  originalSource?: string;
  assetToken?: string;
  bootNonce: number;
  handshakeNonce: string;
  booted: boolean;
  directPortAttached: boolean;
  manifest: AppPluginUiManifest;
  interfaceLocales?: Record<string, Record<string, unknown>>;
  declaredPermissions: AppPluginUiPermissions;
  effectivePermissions: AppPluginUiPermissions;
  needsPermissionApproval: boolean;
  disabledCapabilities: readonly string[];
  src: string;
  activated: boolean;
}): PluginSandboxInstance {
  const instance: PluginSandboxInstance = {
    pluginId: init.pluginId,
    displayName: init.displayName,
    pluginIcon: init.pluginIcon,
    version: init.version,
    source: init.source,
    originalSource: init.originalSource,
    assetToken: init.assetToken,
    bootNonce: init.bootNonce,
    bootKey: `${init.pluginId}:${init.bootNonce}`,
    handshakeNonce: init.handshakeNonce,
    handshakeConsumed: false,
    booted: init.booted,
    directPortAttached: init.directPortAttached,
    manifest: init.manifest,
    ...(init.interfaceLocales !== undefined ? { interfaceLocales: init.interfaceLocales } : {}),
    declaredPermissions: init.declaredPermissions,
    effectivePermissions: init.effectivePermissions,
    needsPermissionApproval: init.needsPermissionApproval,
    disabledCapabilities: new Set(init.disabledCapabilities),
    src: init.src,
    sandbox: buildPluginIframeSandbox(init.effectivePermissions, 'host'),
    allow: buildPluginIframeAllow(init.effectivePermissions),
    activated: init.activated,
    activationWaiters: new Set(),
    primaryPort: null,
    auxiliaryPorts: new Set(),
    iframeWindow: null,
    pendingPanelParams: new Map(),
    sessionSubscribed: false,
    watchedSessionIds: new Set(),
    pluginsSubscribed: false,
    pages: new Map(),
    pageFrames: new Map(),
    pageTitleSpecs: new Map(),
    marketplacePages: new Map(),
    marketplaceFrames: new Map(),
    marketplaceTitleSpecs: new Map(),
    panels: new Map(),
    panelFrames: new Map(),
    panelTitleSpecs: new Map(),
    sessionCards: new Map(),
    sessionCardFrames: new Map(),
    sessionCardActionPorts: new Map(),
    sessionCardTitleSpecs: new Map(),
    tools: new Map(),
    hooks: new Map(),
    commands: new Map(),
    mentionSources: new Map(),
    providers: new Set(),
  };
  seedStaticContributions(instance);
  return instance;
}

export function ensurePluginSandboxBooted(pluginId: string, timeoutMs = 8000): Promise<boolean> {
  const instance = hostState.instances[pluginId];
  if (!instance) return Promise.resolve(false);
  if (instance.needsPermissionApproval && !instance.directPortAttached) return Promise.resolve(false);
  if (instance.activated || instance.directPortAttached) return Promise.resolve(true);
  if (!instance.booted) {
    if (!instance.assetToken) return Promise.resolve(false);
    let api: KimiWebApi;
    try {
      api = getClientApi();
    } catch {
      return Promise.resolve(false);
    }
    instance.bootNonce = nextBootNonce();
    instance.bootKey = `${pluginId}:${instance.bootNonce}`;
    instance.handshakeNonce = generateHandshakeNonce();
    instance.handshakeConsumed = false;
    instance.src = api.getPluginAssetUrl(
      instance.assetToken,
      `_runtime/host.html?pluginId=${encodeURIComponent(pluginId)}&nonce=${encodeURIComponent(instance.handshakeNonce)}&theme=${hostState.currentTheme.value}&v=${instance.bootNonce}`,
    );
    instance.booted = true;
    delete hostState.pluginCrashErrors[pluginId];
    bumpRegistry();
  }
  return new Promise<boolean>((resolve) => {
    const waiter: ActivationWaiter = {
      resolve,
      timer: setTimeout(() => {
        instance.activationWaiters.delete(waiter);
        resolve(instance.activated);
      }, timeoutMs),
    };
    instance.activationWaiters.add(waiter);
  });
}

export function teardownUiPlugin(
  pluginId: string,
  options?: { preserveOpenViews?: boolean; suppressRouteSync?: boolean },
): void {
  const instance = hostState.instances[pluginId];
  hostState.installedFingerprints.delete(pluginId);
  hostState.pluginToastTimestamps.delete(pluginId);
  if (!instance) return;
  delete hostState.instances[pluginId];

  settleActivationWaiters(instance, false);
  releaseAllWatchedSessions(instance);
  disposeAllAuxiliaryFrames(instance);

  if (instance.primaryPort !== null) {
    try {
      instance.primaryPort.port.postMessage({
        type: 'callback.invoke',
        id: nextCallbackId(),
        kind: 'sandbox.dispose',
        targetId: pluginId,
      });
    } catch {}
  }

  const conn = getEventConn();
  for (const tool of instance.tools.values()) {
    void conn?.unregisterPluginTool?.({ pluginId, name: tool.name }).catch(() => {});
    for (const cacheKey of Object.keys(hostState.toolPresentations)) {
      if (cacheKey.startsWith(`${tool.name}\0`) || cacheKey.includes(`__${tool.name}\0`)) {
        delete hostState.toolPresentations[cacheKey];
      }
    }
  }
  for (const hook of instance.hooks.values()) {
    void conn?.unregisterPluginHook?.({ hookId: hook.hookId }).catch(() => {});
  }

  if (instance.providers.size > 0 && !options?.suppressRouteSync) {
    try {
      const api = getClientApi();
      const ids = Array.from(instance.providers);
      instance.providers.clear();
      if (typeof api.unregisterPluginProvider === 'function') {
        void Promise.allSettled(ids.map((providerId) => api.unregisterPluginProvider!(pluginId, providerId))).then(
          () => refreshClientModelCatalogQuietly(api),
        );
      }
    } catch {}
  } else {
    instance.providers.clear();
  }

  for (const key of Array.from(hostState.mentionItemSourceByKey.keys())) {
    if (key.startsWith(`${pluginId}\0`)) hostState.mentionItemSourceByKey.delete(key);
  }
  hostState.keepAliveHiddenPanelsLru.value = hostState.keepAliveHiddenPanelsLru.value.filter(
    (k) => !k.startsWith(`${pluginId}:`),
  );

  for (const map of [hostState.inFlightNetFetches, hostState.inFlightBackendCalls]) {
    for (const [k, ctrl] of Array.from(map.entries())) {
      if (k.startsWith(`${pluginId}\0`)) {
        map.delete(k);
        ctrl.abort(createHostAbortError());
      }
    }
  }
  hostState.inFlightSaveFilePlugins.delete(pluginId);

  if (!options?.preserveOpenViews) {
    if (activePluginPageKey.value?.startsWith(`${pluginId}:`)) {
      if (options?.suppressRouteSync) activePluginPageKey.value = null;
      else closePluginPage({ urlMode: 'replace' });
    }
    hostState.delegates.closePluginPanels?.(pluginId);
  }

  if (instance.primaryPort !== null) {
    closePortBinding(instance.primaryPort);
    instance.primaryPort = null;
  }
  for (const aux of instance.auxiliaryPorts) closePortBinding(aux);
  instance.auxiliaryPorts.clear();
  instance.iframeWindow = null;

  bumpRegistry();
}

export function registerUiPluginMetadata(
  summary: AppPluginSummary,
  options?: { eagerBoot?: boolean; preserveOpenViews?: boolean },
): PluginSandboxInstance | null {
  if (!isPluginEligibleForActivation(summary) || !summary.ui) {
    teardownUiPlugin(summary.id);
    return null;
  }
  const wasBooted = hostState.instances[summary.id]?.booted === true;
  teardownUiPlugin(summary.id, { preserveOpenViews: options?.preserveOpenViews });

  const needsPermissionApproval = doesPluginNeedPermissionApproval(summary);
  const instance = createSandboxInstanceRecord({
    pluginId: summary.id,
    displayName: summary.displayName || summary.id,
    pluginIcon: summary.icon ?? summary.ui?.icon,
    version: summary.version ?? '0.0.0',
    source: summary.source,
    originalSource: summary.originalSource,
    assetToken: summary.assetToken,
    bootNonce: nextBootNonce(),
    handshakeNonce: generateHandshakeNonce(),
    booted: false,
    directPortAttached: false,
    manifest: summary.ui,
    interfaceLocales: summary.interfaceLocales,
    declaredPermissions: declaredPermissionsFor(summary),
    effectivePermissions: effectivePermissionsFor(summary),
    needsPermissionApproval,
    disabledCapabilities: summary.uiGovernance?.disabledCapabilities ?? [],
    src: '',
    activated: false,
  });

  instance.installedAt = summary.installedAt;
  hostState.instances[summary.id] = instance;
  hostState.installedFingerprints.set(summary.id, fingerprintFor(summary));
  delete hostState.pluginCrashErrors[summary.id];
  bumpRegistry();

  if (needsPermissionApproval) return instance;

  const isCurrentlyTargeted = activePluginPageKey.value?.startsWith(`${summary.id}:`) === true;
  if (options?.eagerBoot === true || isCurrentlyTargeted || wasBooted || shouldEagerBootInstance(instance)) {
    void ensurePluginSandboxBooted(summary.id);
  } else {
    bootPluginsWithSessionCardsIfVisible();
  }
  return instance;
}

export function bootstrapUiPlugin(
  summary: AppPluginSummary,
  explicitAssetToken?: string,
): PluginSandboxInstance | null {
  const withToken: AppPluginSummary =
    explicitAssetToken !== undefined && summary.assetToken === undefined
      ? { ...summary, assetToken: explicitAssetToken }
      : summary;
  return registerUiPluginMetadata(withToken, { eagerBoot: true });
}

export function reloadUiPlugin(pluginId: string): boolean {
  const summary = usePlugins().state.installed.find((p) => p.id === pluginId);
  if (!summary || !isPluginEligibleForActivation(summary) || !summary.ui) return false;
  delete hostState.pluginCrashErrors[pluginId];
  registerUiPluginMetadata(summary, {
    eagerBoot: !doesPluginNeedPermissionApproval(summary),
    preserveOpenViews: true,
  });
  return true;
}

async function approveSandboxPermissionsIfLocalOrModified(
  api: KimiWebApi,
  pluginId: string,
  existing: AppPluginSummary | undefined,
  refreshed: AppPluginSummary | undefined,
): Promise<AppPluginSummary | undefined> {
  if (refreshed === undefined) return undefined;
  const isLocalOrModified =
    existing?.source === 'local-path' ||
    existing?.locallyModified === true ||
    refreshed.source === 'local-path' ||
    refreshed.locallyModified === true;
  if (
    !isLocalOrModified ||
    !hasDeclaredPluginUiPermissions(refreshed.uiGovernance?.pendingPermissions) ||
    typeof api.updatePluginGovernance !== 'function'
  ) {
    return refreshed;
  }
  try {
    const updatedGov = await api.updatePluginGovernance(pluginId, { approvePermissions: true });
    const merged: AppPluginSummary = { ...refreshed, uiGovernance: updatedGov };
    upsertShelfInstalledSummary(merged);
    return merged;
  } catch {
    return refreshed;
  }
}

export async function reloadPluginSandbox(pluginId: string): Promise<boolean> {
  const plugins = usePlugins();
  const existing = plugins.state.installed.find((p) => p.id === pluginId);
  if (!existing) return false;
  delete hostState.pluginCrashErrors[pluginId];
  if (existing.source === 'local-path' && existing.originalSource) {
    const updated = await plugins.reloadLocalPlugin(pluginId);
    if (!updated) return false;
    registerUiPluginMetadata(updated, {
      eagerBoot: !doesPluginNeedPermissionApproval(updated),
      preserveOpenViews: true,
    });
    return true;
  }
  const key = plugins.busyKey(pluginId, 'reload');
  plugins.state.busy[key] = true;
  try {
    const api = getClientApi();
    if (typeof api.reloadPlugin === 'function') {
      await api.reloadPlugin(pluginId).catch(() => {});
      await plugins.refreshInstalledOnly();
      const refreshed = plugins.state.installed.find((p) => p.id === pluginId);
      await approveSandboxPermissionsIfLocalOrModified(api, pluginId, existing, refreshed);
    }
    return reloadUiPlugin(pluginId);
  } finally {
    delete plugins.state.busy[key];
  }
}

export async function syncUiPluginFromDevToolOutput(outputText?: string): Promise<void> {
  let targetPluginId: string | undefined;
  if (typeof outputText === 'string' && outputText.trim()) {
    try {
      const parsed = JSON.parse(outputText) as { pluginId?: unknown };
      if (typeof parsed.pluginId === 'string' && parsed.pluginId.trim()) targetPluginId = parsed.pluginId.trim();
    } catch {}
  }
  await usePlugins().refreshInstalledOnly();
  if (targetPluginId) {
    delete hostState.pluginCrashErrors[targetPluginId];
    syncPluginsWithShelf(targetPluginId, { eagerBootPluginId: targetPluginId, preserveOpenViews: true });
  } else {
    syncPluginsWithShelf();
  }
  emitPluginsListChanged();
}

export function attachUiPluginPort(
  input: {
    pluginId: string;
    displayName?: string;
    icon?: string;
    assetToken?: string;
    version?: string;
    manifest?: AppPluginUiManifest;
    interfaceLocales?: Record<string, Record<string, unknown>>;
    declaredPermissions?: AppPluginUiPermissions;
    effectivePermissions?: AppPluginUiPermissions;
  },
  port: PluginMessagePortLike,
): PluginSandboxInstance {
  const shelfSummary = usePlugins().state.installed.find((p) => p.id === input.pluginId);
  const resolvedAssetToken = input.assetToken ?? shelfSummary?.assetToken ?? `direct-token-${input.pluginId}`;
  const resolvedInterfaceLocales = input.interfaceLocales ?? shelfSummary?.interfaceLocales;
  const resolvedPluginIcon = input.icon ?? input.manifest?.icon ?? shelfSummary?.icon ?? shelfSummary?.ui?.icon;
  let instance = hostState.instances[input.pluginId];
  if (!instance) {
    instance = createSandboxInstanceRecord({
      pluginId: input.pluginId,
      displayName: input.displayName ?? input.pluginId,
      pluginIcon: resolvedPluginIcon,
      version: input.version ?? '0.0.0',
      source: 'local-path',
      assetToken: resolvedAssetToken,
      bootNonce: nextBootNonce(),
      handshakeNonce: generateHandshakeNonce(),
      booted: false,
      directPortAttached: true,
      manifest: input.manifest ?? { main: './dist/index.js', entryPath: 'dist/index.js' },
      interfaceLocales: resolvedInterfaceLocales,
      declaredPermissions: input.declaredPermissions ?? input.effectivePermissions ?? {},
      effectivePermissions: input.effectivePermissions ?? {},
      needsPermissionApproval: false,
      disabledCapabilities: [],
      src: '',
      activated: true,
    });
    instance.installedAt = shelfSummary?.installedAt;
    hostState.instances[input.pluginId] = instance;
  } else {
    instance.directPortAttached = true;
    instance.needsPermissionApproval = false;
    if (resolvedAssetToken !== undefined && instance.assetToken === undefined) instance.assetToken = resolvedAssetToken;
    if (resolvedInterfaceLocales !== undefined) instance.interfaceLocales = resolvedInterfaceLocales;
    if (input.icon !== undefined || input.manifest?.icon !== undefined) instance.pluginIcon = input.icon ?? input.manifest?.icon;
    else if (instance.pluginIcon === undefined && resolvedPluginIcon !== undefined) instance.pluginIcon = resolvedPluginIcon;
    if (input.manifest !== undefined) instance.manifest = input.manifest;
    if (input.effectivePermissions !== undefined) instance.effectivePermissions = input.effectivePermissions;
    if (input.declaredPermissions !== undefined) instance.declaredPermissions = input.declaredPermissions;
    instance.pages.clear();
    instance.pageTitleSpecs.clear();
    instance.marketplacePages.clear();
    instance.marketplaceTitleSpecs.clear();
    instance.panels.clear();
    instance.panelTitleSpecs.clear();
    instance.sessionCards.clear();
    instance.sessionCardTitleSpecs.clear();
    instance.pendingPanelParams.clear();
    seedStaticContributions(instance);
  }
  bindPortToInstance(instance, port, true);
  sendEventToInstance(instance, 'permissions.change', {
    effectiveScopes: [...(instance.effectivePermissions.scopes ?? [])],
    declaredMarketplaceIds: (instance.manifest.marketplaces ?? []).map((m) => m.id),
  });
  instance.activated = true;
  settleActivationWaiters(instance, true);
  flushPendingDeepLinks(instance);
  bumpRegistry();
  return instance;
}

function applySummaryPresentation(instance: PluginSandboxInstance, summary: AppPluginSummary): void {
  const nextUi = summary.ui;
  if (!nextUi) return;
  let changed = false;
  const displayName = summary.displayName || summary.id;
  if (instance.displayName !== displayName) {
    const previousDisplayName = instance.displayName;
    instance.displayName = displayName;
    for (const [name, command] of instance.commands) {
      if (command.pluginDisplayName === previousDisplayName) {
        instance.commands.set(name, { ...command, pluginDisplayName: displayName });
      }
    }
    changed = true;
  }
  const prevActions = instance.manifest.selectionActions ?? [];
  const nextActions = nextUi.selectionActions ?? [];
  if (
    prevActions.length !== nextActions.length ||
    prevActions.some((a, i) => a.id !== nextActions[i]?.id || a.title !== nextActions[i]?.title || a.icon !== nextActions[i]?.icon)
  ) {
    changed = true;
  }
  instance.manifest = nextUi;
  if (summary.interfaceLocales !== undefined) instance.interfaceLocales = summary.interfaceLocales;
  if (refreshReactiveContributionTitles(instance)) changed = true;
  if (changed) bumpRegistry();
}

function syncPluginsWithShelf(
  forcePluginId?: string,
  options?: { eagerBootPluginId?: string; preserveOpenViews?: boolean },
): void {
  const { state: shelfState } = usePlugins();
  if (!shelfState.uiPluginsEnabled) {
    for (const id of Object.keys(hostState.instances)) teardownUiPlugin(id);
    if (shelfState.loaded) {
      hostState.initialShelfSynced = true;
      if (activePluginPageKey.value !== null && checkLocalPluginPageAvailability(activePluginPageKey.value) === 'unavailable') {
        closePluginPage({ urlMode: 'replace' });
      }
    }
    return;
  }
  const desired = new Map<string, AppPluginSummary>();
  for (const summary of shelfState.installed) {
    if (isPluginEligibleForActivation(summary)) desired.set(summary.id, summary);
  }
  for (const existingId of Object.keys(hostState.instances)) {
    if (!desired.has(existingId) && !hostState.instances[existingId]?.directPortAttached) {
      teardownUiPlugin(existingId);
    }
  }
  for (const [id, summary] of desired) {
    if (hostState.instances[id]?.directPortAttached) continue;
    const nextFp = fingerprintFor(summary);
    if (forcePluginId === id || hostState.instances[id] === undefined || hostState.installedFingerprints.get(id) !== nextFp) {
      const hadExistingInstance = hostState.instances[id] !== undefined;
      registerUiPluginMetadata(summary, {
        eagerBoot: options?.eagerBootPluginId === id,
        preserveOpenViews: options?.preserveOpenViews ?? hadExistingInstance,
      });
    } else if (hostState.instances[id] !== undefined) {
      const instance = hostState.instances[id]!;
      if (summary.uiGovernance !== undefined) {
        instance.effectivePermissions = summary.uiGovernance.effectivePermissions;
        instance.declaredPermissions = summary.uiGovernance.declaredPermissions;
      }
      applySummaryPresentation(instance, summary);
    }
  }
  hostState.initialShelfSynced = true;
  if (activePluginPageKey.value !== null && checkLocalPluginPageAvailability(activePluginPageKey.value) === 'unavailable') {
    closePluginPage({ urlMode: 'replace' });
  }
}

function isUiPluginHostEnabled(): boolean {
  return hostState.hostEnabledGetter !== null
    ? hostState.hostEnabledGetter()
    : configStore().experimentalFlags['ui_plugins'] === true;
}

hostLifecycleHooks.ensureSandboxBooted = ensurePluginSandboxBooted;
hostLifecycleHooks.reloadSandbox = reloadPluginSandbox;
hostLifecycleHooks.registerMetadata = registerUiPluginMetadata;
hostLifecycleHooks.syncWithShelf = syncPluginsWithShelf;
hostLifecycleHooks.isHostEnabled = isUiPluginHostEnabled;

async function reRegisterAllWsExtensions(): Promise<void> {
  const conn = getEventConn();
  if (!conn) return;
  for (const instance of Object.values(hostState.instances)) {
    if (!instance) continue;
    if (hasScopePermission(instance.effectivePermissions, 'tools:register')) {
      for (const tool of instance.tools.values()) {
        await conn
          .registerPluginTool?.({
            pluginId: instance.pluginId,
            name: tool.name,
            overwrite: true,
            ...(tool.disclosure !== undefined ? { disclosure: tool.disclosure } : {}),
            description: tool.description,
            parameters: tool.parameters,
            hasPresent: tool.hasPresent,
            hasTitle: tool.hasTitle,
            ...(tool.staticTitle !== undefined ? { title: tool.staticTitle } : {}),
            ...(tool.titleTemplate !== undefined ? { titleTemplate: tool.titleTemplate } : {}),
          })
          .catch(() => {});
      }
    }
    if (hasScopePermission(instance.effectivePermissions, 'hooks:register')) {
      for (const hook of instance.hooks.values()) {
        await conn
          .registerPluginHook?.({ hookId: hook.hookId, pluginId: instance.pluginId, event: hook.event, matcher: hook.matcher })
          .catch(() => {});
      }
    }
  }
  for (const [sid, refs] of hostState.globalWatchedSessionRefs) {
    if (refs > 0) conn.subscribeConversation(sid, 'main');
  }
}

async function handleWsToolCall(frame: PluginWsToolCallFrame): Promise<void> {
  const conn = getEventConn();
  await ensurePluginSandboxBooted(frame.pluginId);
  const instance = hostState.instances[frame.pluginId];
  const tool = instance?.tools.get(frame.toolName);
  if (!instance || !tool || !hasScopePermission(instance.effectivePermissions, 'tools:register')) {
    conn?.sendPluginToolResult?.({ callId: frame.callId, error: `Plugin tool "${frame.toolName}" is not active`, isError: true });
    return;
  }
  const binding = bindingForPort(instance, tool.port);
  if (!binding) {
    conn?.sendPluginToolResult?.({ callId: frame.callId, error: `Plugin "${frame.pluginId}" sandbox port is closed`, isError: true });
    return;
  }
  try {
    const rawResult = await invokePortCallback(binding, 'tool.execute', frame.toolName, frame.args, {
      sessionId: frame.sessionId,
      agentId: frame.agentId,
    });
    if (
      rawResult !== null &&
      typeof rawResult === 'object' &&
      !Array.isArray(rawResult) &&
      ('output' in (rawResult as Record<string, unknown>) || 'isError' in (rawResult as Record<string, unknown>))
    ) {
      const structured = rawResult as { output?: string | Array<Record<string, unknown>>; result?: unknown; isError?: boolean };
      conn?.sendPluginToolResult?.({
        callId: frame.callId,
        output: structured.output,
        result: structured.result,
        isError: structured.isError === true,
      });
    } else {
      conn?.sendPluginToolResult?.({ callId: frame.callId, result: rawResult });
    }
  } catch (error) {
    conn?.sendPluginToolResult?.({ callId: frame.callId, error: error instanceof Error ? error.message : String(error), isError: true });
  }
}

async function handleWsHookInvoke(frame: PluginWsHookInvokeFrame): Promise<void> {
  const conn = getEventConn();
  const instance = hostState.instances[frame.pluginId];
  const hook = instance?.hooks.get(frame.hookId);
  const binding = instance && hook && hasScopePermission(instance.effectivePermissions, 'hooks:register') ? bindingForPort(instance, hook.port) : null;
  if (!instance || !hook || !binding) {
    conn?.sendPluginHookResult?.({ callId: frame.callId, result: null });
    return;
  }
  try {
    const rawResult = await invokePortCallback(binding, 'hook.invoke', frame.hookId, frame.payload, undefined, PLUGIN_HOOK_INVOKE_TIMEOUT_MS);
    const result = rawResult !== null && typeof rawResult === 'object' && !Array.isArray(rawResult) ? (rawResult as Record<string, unknown>) : null;
    conn?.sendPluginHookResult?.({ callId: frame.callId, result });
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    recordPluginDiagnostic(instance.pluginId, 'callback-error', errMsg, `hooks.${frame.event}`, errMsg.includes('timed out after') ? 'timeout' : undefined);
    conn?.sendPluginHookResult?.({ callId: frame.callId, result: null });
  }
}

function ensureWsBridgeAttached(): void {
  const conn = getEventConn();
  if (conn === hostState.attachedEventConn) return;
  hostState.attachedEventConn?.setPluginBridgeHandlers?.(null);
  hostState.attachedEventConn = conn;
  conn?.setPluginBridgeHandlers?.({
    onToolCall: (frame) => void handleWsToolCall(frame),
    onHookInvoke: (frame) => void handleWsHookInvoke(frame),
    onReconnected: () => void reRegisterAllWsExtensions(),
    onPluginsChanged: () => {
      if (!isUiPluginHostEnabled()) return;
      void usePlugins().refreshInstalledOnly().then(() => syncPluginsWithShelf());
    },
  });
}

function refreshLocalizedPluginMetadata(locale: string): void {
  const plugins = usePlugins();
  if (!hostState.hostStarted || !isUiPluginHostEnabled() || plugins.state.installed.length === 0) return;
  void plugins.refreshInstalledOnly(locale).then(() => {
    if (hostState.currentLocale.value === locale) syncPluginsWithShelf();
  });
}

export function updateUiPluginEnvironment(env: {
  theme?: 'light' | 'dark';
  locale?: string;
  hostKind?: 'desktop' | 'web';
  uriScheme?: 'kimi-code' | 'kimi-code-canary';
}): void {
  let changed = false;
  if (env.theme !== undefined && env.theme !== hostState.currentTheme.value) {
    hostState.currentTheme.value = env.theme;
    changed = true;
  }
  let localeChanged = false;
  if (env.locale !== undefined) {
    usePlugins().setPluginListLocale(env.locale);
    if (env.locale !== hostState.currentLocale.value) {
      hostState.currentLocale.value = env.locale;
      changed = true;
      localeChanged = true;
    }
  }
  if (env.hostKind !== undefined && env.hostKind !== hostState.currentHostKind.value) {
    hostState.currentHostKind.value = env.hostKind;
    changed = true;
  }
  if (env.uriScheme !== undefined && env.uriScheme !== hostState.currentUriScheme.value) {
    hostState.currentUriScheme.value = env.uriScheme;
    changed = true;
  }
  if (!changed) return;
  let titlesMutated = false;
  for (const instance of Object.values(hostState.instances)) {
    if (!instance) continue;
    if (localeChanged && refreshReactiveContributionTitles(instance)) titlesMutated = true;
    if (instance.booted || instance.directPortAttached || instance.auxiliaryPorts.size > 0) {
      sendEventToInstance(instance, 'env.change', buildEnvPayload(instance));
    }
  }
  if (titlesMutated) bumpRegistry();
  if (localeChanged && env.locale !== undefined) refreshLocalizedPluginMetadata(env.locale);
}

export function configureUiPluginHostDelegates(next: UiPluginHostDelegates): void {
  hostState.delegates = { ...hostState.delegates, ...next };
}

export function startUiPluginHost(options?: {
  enabled?: () => boolean;
  theme?: () => 'light' | 'dark';
  locale?: () => string;
  hostKind?: 'desktop' | 'web';
  uriScheme?: 'kimi-code' | 'kimi-code-canary';
  delegates?: UiPluginHostDelegates;
}): () => void {
  const detected = detectDefaultHostEnvironment();
  hostState.currentHostKind.value = options?.hostKind ?? detected.hostKind;
  hostState.currentUriScheme.value = options?.uriScheme ?? detected.uriScheme;
  if (options?.enabled !== undefined) hostState.hostEnabledGetter = options.enabled;
  if (options?.delegates) configureUiPluginHostDelegates(options.delegates);

  if (typeof window !== 'undefined' && !hostState.windowListenerAttached) {
    window.addEventListener('message', handleWindowMessage);
    hostState.windowListenerAttached = true;
  }
  if (hostState.hostStarted) {
    if (isUiPluginHostEnabled()) {
      ensureWsBridgeAttached();
      void usePlugins().refreshInstalledOnly();
      syncPluginsWithShelf();
    }
    return () => {};
  }
  hostState.hostStarted = true;
  consumeWebPluginCallbackLocation();

  const stops: Array<() => void> = [];
  if (options?.theme) {
    stops.push(watch(options.theme, (theme) => updateUiPluginEnvironment({ theme }), { immediate: true }));
  }
  if (options?.locale) {
    stops.push(watch(options.locale, (locale) => updateUiPluginEnvironment({ locale }), { immediate: true }));
  }
  stops.push(watch(() => connectionStore().connectionGeneration, ensureWsBridgeAttached, { immediate: true }));
  stops.push(watch(() => useWorkspaceViews().activeWorkspaceId.value, () => syncPluginsWithShelf()));

  let lastPluginsListDigest: string | null = null;
  stops.push(
    watch(
      () => usePlugins().state.installed.map((p) => `${p.id}\0${p.version ?? ''}\0${p.enabled ? '1' : '0'}\0${p.source}`).join('\n'),
      (digest) => {
        if (lastPluginsListDigest !== null && lastPluginsListDigest !== digest) emitPluginsListChanged();
        lastPluginsListDigest = digest;
      },
      { immediate: true },
    ),
  );

  stops.push(
    onPluginsShelfMutated((event) => {
      ensureWsBridgeAttached();
      if (event.kind === 'settings' && event.pluginId !== undefined) {
        const targetPluginId = event.pluginId;
        const instance = hostState.instances[targetPluginId];
        if (instance && (instance.booted || instance.directPortAttached)) {
          void getClientApi()
            .resolvePluginSettings(targetPluginId)
            .then((resolved) => {
              if (hostState.instances[targetPluginId] === instance) {
                sendEventToInstance(instance, 'settings.change', resolved.settings);
              }
            })
            .catch(() => {});
        }
        return;
      }
      if (event.kind === 'reload' && event.pluginId !== undefined) {
        syncPluginsWithShelf(event.pluginId, { eagerBootPluginId: event.pluginId, preserveOpenViews: true });
        emitPluginsListChanged();
        return;
      }
      if (event.kind === 'remove' && event.pluginId !== undefined) {
        hostState.openBrowserTimestampsByPlugin.delete(event.pluginId);
      }
      syncPluginsWithShelf(
        event.kind === 'install' || event.kind === 'reload' || event.kind === 'governance' ? event.pluginId : undefined,
        { preserveOpenViews: true },
      );
      if (event.kind === 'install' || event.kind === 'remove' || event.kind === 'toggle') {
        emitPluginsListChanged();
      }
    }),
  );

  stops.push(
    onPluginGovernanceUpdated((pluginId, governance: AppPluginUiGovernance) => {
      const instance = hostState.instances[pluginId];
      if (!instance) {
        syncPluginsWithShelf(pluginId);
        return;
      }
      instance.effectivePermissions = governance.effectivePermissions;
      instance.declaredPermissions = governance.declaredPermissions;
      sendEventToInstance(instance, 'permissions.change', {
        effectiveScopes: [...(instance.effectivePermissions.scopes ?? [])],
      });
      syncPluginsWithShelf(pluginId);
    }),
  );

  stops.push(...attachPluginSessionWatchers(() => void syncUiPluginFromDevToolOutput()));

  stops.push(
    watch(
      isUiPluginHostEnabled,
      (enabled) => {
        if (!enabled) {
          for (const existingId of Object.keys(hostState.instances)) {
            if (!hostState.instances[existingId]?.directPortAttached) teardownUiPlugin(existingId);
          }
          return;
        }
        ensureWsBridgeAttached();
        void usePlugins().refreshInstalledOnly().then(() => syncPluginsWithShelf());
      },
      { immediate: true },
    ),
  );

  hostState.stopShelfListeners = stops;
  return () => stopUiPluginHost();
}

export function stopUiPluginHost(): void {
  for (const stop of hostState.stopShelfListeners) stop();
  hostState.stopShelfListeners = [];
  hostState.hostStarted = false;
  hostState.initialShelfSynced = false;
  hostState.hostEnabledGetter = null;
  usePlugins().setPluginListLocale(undefined);
  if (typeof window !== 'undefined' && hostState.windowListenerAttached) {
    window.removeEventListener('message', handleWindowMessage);
    hostState.windowListenerAttached = false;
  }
  hostState.attachedEventConn?.setPluginBridgeHandlers?.(null);
  hostState.attachedEventConn = null;
  for (const id of Object.keys(hostState.instances)) {
    teardownUiPlugin(id, { suppressRouteSync: true });
  }
  resetPluginStreamTracking(false);
}

export function __resetUiPluginHostForTests(): void {
  stopUiPluginHost();
  for (const key of Object.keys(hostState.toolPresentations)) delete hostState.toolPresentations[key];
  for (const key of Object.keys(hostState.pluginDiagnostics)) delete hostState.pluginDiagnostics[key];
  for (const key of Object.keys(hostState.pluginCrashErrors)) delete hostState.pluginCrashErrors[key];
  hostState.toolPresentationInFlight.clear();
  hostState.pendingDeepLinksByPlugin.clear();
  hostState.mentionItemSourceByKey.clear();
  hostState.installedFingerprints.clear();
  for (const controller of hostState.inFlightNetFetches.values()) controller.abort();
  hostState.inFlightNetFetches.clear();
  for (const controller of hostState.inFlightBackendCalls.values()) controller.abort();
  hostState.inFlightBackendCalls.clear();
  hostState.inFlightSaveFilePlugins.clear();
  hostState.pluginToastTimestamps.clear();
  hostState.inFlightOpenBrowserPlugins.clear();
  hostState.openBrowserTimestampsByPlugin.clear();
  resetPluginStreamTracking(true);
  hostState.keepAliveHiddenPanelsLru.value = [];
  hostState.sessionInfoPanelOpen.value = false;
  activePluginPageKey.value = null;
  hostState.delegates = {};
  hostState.currentTheme.value = 'light';
  hostState.currentLocale.value = 'en';
  hostState.currentHostKind.value = 'desktop';
  hostState.currentUriScheme.value = 'kimi-code';
  bumpRegistry();
}

function installedAtRank(installedAt: string | undefined): number {
  const ms = installedAt === undefined ? Number.NaN : Date.parse(installedAt);
  return Number.isFinite(ms) ? ms : Number.POSITIVE_INFINITY;
}

function orderedInstances(): PluginSandboxInstance[] {
  return Object.values(hostState.instances)
    .filter((instance): instance is PluginSandboxInstance => Boolean(instance))
    .toSorted((a, b) => {
      const aRank = installedAtRank(a.installedAt);
      const bRank = installedAtRank(b.installedAt);
      return aRank !== bRank ? (aRank < bRank ? -1 : 1) : a.pluginId.localeCompare(b.pluginId);
    });
}

const registeredPages: ComputedRef<UiPluginPageEntry[]> = computed(() => {
  if (hostState.registryVersion.value < 0) return [];
  const list: UiPluginPageEntry[] = [];
  for (const instance of orderedInstances()) {
    if (instance.disabledCapabilities.has('pages')) continue;
    const boundPageIds = getBoundMarketplacePageIds(instance.manifest);
    for (const page of instance.pages.values()) {
      if (!boundPageIds.has(page.id)) list.push(page);
    }
  }
  return list;
});

const registeredMarketplacePages: ComputedRef<UiPluginMarketplacePageEntry[]> = computed(() => {
  if (hostState.registryVersion.value < 0) return [];
  const list: UiPluginMarketplacePageEntry[] = [];
  for (const instance of orderedInstances()) {
    if (instance.disabledCapabilities.has('marketplaces')) continue;
    const allowed =
      hasScopePermission(instance.effectivePermissions, 'plugins:manage') ||
      (instance.needsPermissionApproval && hasScopePermission(instance.declaredPermissions, 'plugins:manage'));
    if (allowed) list.push(...instance.marketplacePages.values());
  }
  return list;
});

const registeredPanels: ComputedRef<UiPluginPanelEntry[]> = computed(() => {
  if (hostState.registryVersion.value < 0) return [];
  const list: UiPluginPanelEntry[] = [];
  for (const instance of orderedInstances()) {
    if (!instance.disabledCapabilities.has('panels')) list.push(...instance.panels.values());
  }
  return list;
});

const registeredSelectionActions: ComputedRef<UiPluginSelectionActionEntry[]> = computed(() => {
  if (hostState.registryVersion.value < 0) return [];
  const list: UiPluginSelectionActionEntry[] = [];
  for (const instance of orderedInstances()) {
    for (const action of instance.manifest.selectionActions ?? []) {
      const icon = resolvePluginContributionIcon({
        pluginId: instance.pluginId,
        rawIcon: action.icon,
        fallbackPluginIcon: instance.pluginIcon ?? instance.manifest.icon,
        assetToken: instance.assetToken,
        bootNonce: instance.bootNonce,
        effectivePermissions: instance.effectivePermissions,
      });
      const title = resolveEffectiveContributionTitle(instance, 'selectionActions', action.id, undefined, action.title);
      list.push({
        key: `${instance.pluginId}:${action.id}`,
        pluginId: instance.pluginId,
        id: action.id,
        title,
        icon: icon.icon,
        iconName: icon.iconName,
        ...(icon.iconUrl !== undefined ? { iconUrl: icon.iconUrl } : {}),
      });
    }
  }
  return list;
});

const registeredSessionCards: ComputedRef<UiPluginSessionCardEntry[]> = computed(() => {
  if (hostState.registryVersion.value < 0) return [];
  const list: Array<{ card: UiPluginSessionCardEntry; instanceIndex: number; declarationIndex: number }> = [];
  orderedInstances().forEach((instance, instanceIndex) => {
    if (instance.disabledCapabilities.has('sessionCards')) return;
    let declarationIndex = 0;
    for (const card of instance.sessionCards.values()) {
      list.push({ card, instanceIndex, declarationIndex });
      declarationIndex += 1;
    }
  });
  return list
    .toSorted((a, b) =>
      a.card.order !== b.card.order
        ? a.card.order - b.card.order
        : a.instanceIndex !== b.instanceIndex
          ? a.instanceIndex - b.instanceIndex
          : a.declarationIndex - b.declarationIndex,
    )
    .map(({ card }) => card);
});

const pluginSlashCommands: ComputedRef<SlashCommand[]> = computed(() => {
  if (hostState.registryVersion.value < 0) return [];
  const allCmds: RegisteredCommandInternal[] = [];
  const countByName = new Map<string, number>();
  for (const instance of Object.values(hostState.instances)) {
    if (
      !instance ||
      instance.disabledCapabilities.has('commands') ||
      !hasScopePermission(instance.effectivePermissions, 'commands:register')
    ) {
      continue;
    }
    for (const cmd of instance.commands.values()) {
      allCmds.push(cmd);
      countByName.set(cmd.name, (countByName.get(cmd.name) ?? 0) + 1);
    }
  }
  return allCmds.map((cmd) =>
    (countByName.get(cmd.name) ?? 0) > 1
      ? { name: `/${cmd.pluginId}:${cmd.name}`, desc: `[${cmd.pluginDisplayName}] ${cmd.description}` }
      : { name: cmd.slashName, desc: cmd.description },
  );
});

const pluginMentionSources: ComputedRef<UiPluginMentionSourceEntry[]> = computed(() => {
  if (hostState.registryVersion.value < 0) return [];
  const list: UiPluginMentionSourceEntry[] = [];
  for (const instance of Object.values(hostState.instances)) {
    if (
      instance &&
      !instance.disabledCapabilities.has('mentions') &&
      hasScopePermission(instance.effectivePermissions, 'mentions:register')
    ) {
      list.push(...instance.mentionSources.values());
    }
  }
  return list;
});

const activeHostFrames: ComputedRef<UiPluginHostFrameDescriptor[]> = computed(() => {
  if (hostState.registryVersion.value < 0) return [];
  const list: UiPluginHostFrameDescriptor[] = [];
  for (const instance of Object.values(hostState.instances)) {
    if (!instance || !instance.booted || !instance.src) continue;
    list.push({
      pluginId: instance.pluginId, version: instance.version, bootKey: instance.bootKey,
      handshakeNonce: instance.handshakeNonce, src: instance.src, main: instance.manifest.main ?? '',
      sandbox: instance.sandbox, allow: instance.allow,
    });
  }
  return list;
});

const keptAlivePanelKeys: ComputedRef<readonly string[]> = computed(() => hostState.keepAliveHiddenPanelsLru.value);
const activePluginDevMode: ComputedRef<boolean> = computed(() => useSessionModes().pluginDevMode.value);

export function useUiPlugins() {
  return {
    pluginDevMode: activePluginDevMode,
    setPluginDevMode: (on: boolean) => useSessionModes().setPluginDevMode(on),
    togglePluginDevMode: () => useSessionModes().togglePluginDevMode(),
    pages: registeredPages, marketplacePages: registeredMarketplacePages, panels: registeredPanels,
    sessionCards: registeredSessionCards, selectionActions: registeredSelectionActions,
    slashCommands: pluginSlashCommands, mentionSources: pluginMentionSources,
    hostFrames: activeHostFrames, keptAlivePanelKeys,
    pluginDiagnostics: hostState.pluginDiagnostics, pluginCrashErrors: hostState.pluginCrashErrors,
    activePluginPageKey, openPluginPage, closePluginPage, setSessionInfoPanelOpen,
    activateSessionHookAndToolPlugins, ensurePluginSandboxBooted, reloadUiPlugin, reloadPluginSandbox,
    touchKeepAlivePluginPanel, removeKeepAlivePluginPanel, isPluginPanelKeptAlive,
    triggerSessionCardAction: triggerPluginSessionCardAction,
    triggerSelectionAction: triggerPluginSelectionAction,
    ensurePageFrame: ensurePluginPageFrame, teardownPageFrame: teardownPluginPageFrame, registerPageIframeWindow,
    ensurePanelFrame: ensurePluginPanelFrame, teardownPanelFrame: teardownPluginPanelFrame, registerPanelIframeWindow,
    ensureMarketplacePageFrame: ensurePluginMarketplacePageFrame,
    teardownMarketplacePageFrame: teardownPluginMarketplacePageFrame, registerMarketplacePageIframeWindow,
    ensureSessionCardFrame: ensurePluginSessionCardFrame,
    teardownSessionCardFrame: teardownPluginSessionCardFrame, registerSessionCardIframeWindow,
    runSlashCommand: runPluginSlashCommand, findSlashCommand: findPluginSlashCommand,
    searchMentionSource: searchPluginMentionSource, resolveMentionContext: resolvePluginMentionItemContext,
    resolveToolPresentation: resolvePluginToolPresentation, dispatchDeepLink: dispatchPluginDeepLink,
    clearPluginDiagnostics, reportPluginSandboxCrash, dismissPluginCrashError,
  };
}
