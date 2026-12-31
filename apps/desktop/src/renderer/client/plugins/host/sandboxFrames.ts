import type { AppPluginUiManifest } from '../../../core/api';
import {
  parsePluginDeepLink,
  parseWebPluginCallbackLocation,
  resolveWebPluginCallbackReplaceUrl,
  type ParsedPluginDeepLink,
  type SessionUrlMode,
} from '../../../core/lib';
import { sessionShellStore } from '../../stores/sessionShell';
import {
  activePluginPageKey,
  isCurrentlyOnPluginPageRoute,
  notifyPluginPageUrlWrite,
  registerPluginPageHostCallbacks,
  restoreSessionFromPluginPageRoute,
  type PluginPageAvailability,
} from '../pluginPageRouteBridge';
import {
  buildEnvPayload,
  buildPluginIframeAllow,
  buildPluginIframeSandbox,
  generateHandshakeNonce,
  hasScopePermission,
  resolveEffectiveContributionTitle,
  resolveHostAssetUrl,
  resolvePluginContributionIcon,
  resolvePluginViewUrl,
  shouldEagerBootInstance,
} from './securityAndPresentation';
import { releaseWatchedSession, syncInstanceSessionWatchState } from './sessionStreamBridge';
import {
  bumpRegistry,
  createHostAbortError,
  hostLifecycleHooks,
  hostState,
  isAbortLikeError,
  MAX_KEEP_ALIVE_PLUGIN_PANELS,
  nextBootNonce,
  nextCallbackId,
  nextPluginEventId,
  recordPluginDiagnostic,
  reportPluginSandboxCrash,
  unwrapReactiveForClone,
  type AuxiliaryFrameState,
  type ClosePluginPageOptions,
  type OpenPluginPageOptions,
  type PendingCallback,
  type PluginMessagePortLike,
  type PluginRpcMethodHandler,
  type PluginSandboxInstance,
  type PluginSessionCardHeaderActionItem,
  type PortBinding,
  type UiPluginFrameViewFields,
  type UiPluginMarketplacePageEntry,
  type UiPluginPageEntry,
  type UiPluginPanelEntry,
  type UiPluginSessionCardEntry,
} from './stateAndTypes';

let rpcDispatcher: PluginRpcMethodHandler = () => {
  throw new Error('Plugin RPC dispatcher is not initialized');
};

export const setPortRpcDispatcher = (dispatcher: PluginRpcMethodHandler): void => {
  rpcDispatcher = dispatcher;
};

export function settleActivationWaiters(instance: PluginSandboxInstance, activated: boolean): void {
  for (const waiter of instance.activationWaiters) {
    clearTimeout(waiter.timer);
    waiter.resolve(activated);
  }
  instance.activationWaiters.clear();
}

function attachPortListener(port: PluginMessagePortLike, onMessage: (data: unknown) => void): () => void {
  if (typeof port.addEventListener === 'function') {
    const handler = (event: { data: unknown }) => {
      onMessage(event && typeof event === 'object' && 'data' in event ? event.data : event);
    };
    port.addEventListener('message', handler);
    port.start?.();
    return () => port.removeEventListener?.('message', handler);
  }
  if (typeof port.on === 'function') {
    const handler = (data: unknown) => {
      onMessage(data && typeof data === 'object' && 'data' in data ? (data as { data: unknown }).data : data);
    };
    port.on('message', handler);
    port.start?.();
    return () => port.off?.('message', handler);
  }
  return () => {};
}

export function sendEventToInstance(instance: PluginSandboxInstance, channel: string, payload: unknown): void {
  const frame = { type: 'event', channel, eventId: nextPluginEventId(), payload: unwrapReactiveForClone(payload) };
  instance.primaryPort?.port.postMessage(frame);
  for (const aux of instance.auxiliaryPorts) aux.port.postMessage(frame);
}

export function emitPluginsListChanged(): void {
  for (const candidate of Object.values(hostState.instances)) {
    if (candidate?.pluginsSubscribed && hasScopePermission(candidate.effectivePermissions, 'plugins:manage')) {
      sendEventToInstance(candidate, 'plugins.change', null);
    }
  }
}

export function invokePortCallback(
  binding: PortBinding,
  kind: string,
  targetId: string,
  args?: Record<string, unknown>,
  context?: Record<string, unknown>,
  timeoutMs?: number,
): Promise<unknown> {
  const id = nextCallbackId();
  return new Promise((resolve, reject) => {
    const timer =
      timeoutMs !== undefined && timeoutMs > 0
        ? setTimeout(() => {
            if (binding.pendingCallbacks.delete(id)) {
              reject(new Error(`Plugin callback "${kind}" timed out after ${timeoutMs}ms`));
            }
          }, timeoutMs)
        : undefined;
    binding.pendingCallbacks.set(id, { resolve, reject, timer });
    binding.port.postMessage({ type: 'callback.invoke', id, kind, targetId, args, context });
  });
}

export function closePortBinding(binding: PortBinding): void {
  binding.detach();
  for (const [, pending] of binding.pendingCallbacks) {
    if (pending.timer !== undefined) clearTimeout(pending.timer);
    pending.reject(new Error('Plugin sandbox port closed'));
  }
  binding.pendingCallbacks.clear();
  for (const ctrl of binding.inFlightRpcs.values()) ctrl.abort(createHostAbortError());
  binding.inFlightRpcs.clear();
  for (const sid of Array.from(binding.watchedSessionIds)) releaseWatchedSession(binding.instance, binding, sid);
  if (binding.sessionSubscribed) {
    binding.sessionSubscribed = false;
    syncInstanceSessionWatchState(binding.instance);
  }
  try {
    binding.port.close?.();
  } catch {}
}

export function deferPortClose(port: PluginMessagePortLike): () => void {
  const hadOwnClose = Object.hasOwn(port, 'close');
  const origClose = Reflect.get(port, 'close') as (() => void) | undefined;
  let closeRequested = false;
  port.close = () => {
    closeRequested = true;
  };
  return () => {
    if (hadOwnClose && origClose !== undefined) port.close = origClose;
    else delete port.close;
    if (closeRequested && typeof origClose === 'function') {
      void Promise.resolve()
        .then(() => Promise.resolve())
        .then(() => {
          try {
            origClose.call(port);
          } catch {}
        });
    }
  };
}

export function flushPendingDeepLinks(instance: PluginSandboxInstance): void {
  const queued = hostState.pendingDeepLinksByPlugin.get(instance.pluginId);
  if (!queued?.length) return;
  hostState.pendingDeepLinksByPlugin.delete(instance.pluginId);
  for (const link of queued) {
    sendEventToInstance(instance, 'runtime.deepLink', { path: link.path, query: link.query, rawUrl: link.rawUrl });
  }
}

export function bindPortToInstance(
  instance: PluginSandboxInstance,
  port: PluginMessagePortLike,
  isPrimary: boolean,
): PortBinding {
  const pendingCallbacks = new Map<string, PendingCallback>();
  const clientCancelledRpcs = new Set<string>();
  const binding: PortBinding = {
    instance,
    port,
    detach: () => {},
    pendingCallbacks,
    inFlightRpcs: new Map(),
    sessionSubscribed: false,
    watchedSessionIds: new Set(),
  };

  binding.detach = attachPortListener(port, (raw) => {
    if (!raw || typeof raw !== 'object') return;
    const msg = raw as Record<string, unknown>;
    const type = msg['type'];
    if (
      type === 'kimi.plugin.card.activated' ||
      type === 'kimi.plugin.page.activated' ||
      type === 'kimi.plugin.panel.activated' ||
      type === 'kimi.plugin.marketplace.activated'
    ) {
      delete hostState.pluginCrashErrors[instance.pluginId];
      bumpRegistry();
      return;
    }
    if (type === 'kimi.plugin.activated') {
      instance.activated = true;
      delete hostState.pluginCrashErrors[instance.pluginId];
      settleActivationWaiters(instance, true);
      flushPendingDeepLinks(instance);
      bumpRegistry();
      return;
    }
    if (type === 'kimi.plugin.runtimeError') {
      const message = typeof msg['message'] === 'string' && msg['message'].length > 0 ? msg['message'] : 'Uncaught sandbox runtime error';
      recordPluginDiagnostic(instance.pluginId, 'runtime-error', message);
      return;
    }
    if (type === 'kimi.plugin.error') {
      const message = typeof msg['message'] === 'string' && msg['message'].length > 0 ? msg['message'] : 'Plugin activation failed';
      reportPluginSandboxCrash(instance.pluginId, message);
      settleActivationWaiters(instance, false);
      return;
    }
    if (type === 'callback.result') {
      const id = typeof msg['id'] === 'string' ? msg['id'] : '';
      const pending = pendingCallbacks.get(id);
      if (!pending) return;
      pendingCallbacks.delete(id);
      if (pending.timer !== undefined) clearTimeout(pending.timer);
      if (msg['ok'] === true) {
        pending.resolve(msg['result']);
      } else {
        const errObj = msg['error'] as { message?: unknown } | undefined;
        const errMsg = typeof errObj?.message === 'string' ? errObj.message : 'Plugin callback failed';
        recordPluginDiagnostic(instance.pluginId, 'callback-error', errMsg);
        pending.reject(new Error(errMsg));
      }
      return;
    }
    if (type === 'rpc.cancel') {
      const id = typeof msg['id'] === 'string' ? msg['id'] : '';
      const ctrl = binding.inFlightRpcs.get(id);
      if (ctrl) {
        binding.inFlightRpcs.delete(id);
        clientCancelledRpcs.add(id);
        ctrl.abort(createHostAbortError());
      }
      return;
    }
    if (type === 'rpc.request') {
      const id = typeof msg['id'] === 'string' ? msg['id'] : '';
      const method = typeof msg['method'] === 'string' ? msg['method'] : '';
      const rawParams = msg['params'];
      const params: Record<string, unknown> =
        typeof rawParams === 'object' && rawParams !== null
          ? (rawParams as Record<string, unknown>)
          : typeof rawParams === 'string'
            ? { text: rawParams }
            : {};
      if (!id || !method) return;
      const rpcCtrl = new AbortController();
      binding.inFlightRpcs.set(id, rpcCtrl);
      void Promise.resolve()
        .then(() => rpcDispatcher({ instance, binding, method, params, rpcSignal: rpcCtrl.signal, rpcId: id }))
        .then(
          (result) => {
            binding.inFlightRpcs.delete(id);
            if (clientCancelledRpcs.delete(id)) return;
            port.postMessage({ type: 'rpc.response', id, ok: true, result: unwrapReactiveForClone(result) });
          },
          (error: unknown) => {
            binding.inFlightRpcs.delete(id);
            if (clientCancelledRpcs.delete(id) || rpcCtrl.signal.aborted) return;
            const rawCode = (error as { code?: unknown })?.code;
            const isAbort = isAbortLikeError(error);
            const code = rawCode ?? (isAbort ? 'ABORT_ERR' : undefined);
            if (!isAbort && code !== 'PERMISSION_DENIED' && code !== 'NETWORK_ORIGIN_DENIED' && code !== 'RESERVED_COMMAND') {
              recordPluginDiagnostic(instance.pluginId, 'runtime-error', error instanceof Error ? error.message : String(error), method);
            }
            port.postMessage({
              type: 'rpc.response',
              id,
              ok: false,
              error: {
                message: error instanceof Error ? error.message : String(error),
                ...(typeof code === 'string' || typeof code === 'number' ? { code } : {}),
              },
            });
          },
        );
    }
  });

  if (isPrimary) {
    if (instance.primaryPort !== null) closePortBinding(instance.primaryPort);
    instance.primaryPort = binding;
  } else {
    instance.auxiliaryPorts.add(binding);
  }
  return binding;
}

export function bindingForPort(instance: PluginSandboxInstance, port: PluginMessagePortLike | null): PortBinding | null {
  if (port !== null) {
    if (instance.primaryPort?.port === port) return instance.primaryPort;
    for (const aux of instance.auxiliaryPorts) if (aux.port === port) return aux;
  }
  return instance.primaryPort;
}

function buildViewFrameConfig(
  instance: PluginSandboxInstance,
  rawUrl: string | undefined,
): Omit<UiPluginFrameViewFields, 'url' | 'html' | 'hasMount' | 'frameSrc' | 'frameBootKey'> {
  if (instance.needsPermissionApproval && !instance.directPortAttached) {
    return {
      resolvedUrl: undefined,
      isLocalAsset: false,
      iframeSandbox: buildPluginIframeSandbox(instance.effectivePermissions, 'host'),
      iframeAllow: buildPluginIframeAllow(instance.effectivePermissions),
      needsPermissionApproval: true,
      bootNonce: instance.bootNonce,
    };
  }
  const resolved = resolvePluginViewUrl({
    pluginId: instance.pluginId,
    effectivePermissions: instance.effectivePermissions,
    rawUrl,
    assetToken: instance.assetToken,
    bootNonce: instance.bootNonce,
  });
  const sandboxMode = resolved.resolvedUrl !== undefined && !resolved.isLocalAsset ? 'remoteUrl' : 'host';
  return {
    resolvedUrl: resolved.resolvedUrl,
    isLocalAsset: resolved.isLocalAsset,
    iframeSandbox: buildPluginIframeSandbox(instance.effectivePermissions, sandboxMode),
    iframeAllow: buildPluginIframeAllow(instance.effectivePermissions),
    needsPermissionApproval: false,
    bootNonce: instance.bootNonce,
  };
}

function preserveFrameFields(
  prev: Pick<UiPluginFrameViewFields, 'url' | 'frameSrc' | 'frameBootKey'> | undefined,
  url: string | undefined,
  frameCfg: ReturnType<typeof buildViewFrameConfig>,
): Pick<UiPluginFrameViewFields, 'frameSrc' | 'frameBootKey'> {
  if (prev === undefined || prev.url !== url || frameCfg.needsPermissionApproval) return {};
  return {
    ...(prev.frameSrc !== undefined ? { frameSrc: frameCfg.resolvedUrl ?? prev.frameSrc } : {}),
    ...(prev.frameBootKey !== undefined ? { frameBootKey: prev.frameBootKey } : {}),
  };
}

export function makePageEntry(
  instance: PluginSandboxInstance,
  input: { id: string; title: string; icon?: string; url?: string; html?: string; hasMount: boolean; prev?: UiPluginPageEntry },
): UiPluginPageEntry {
  const frameCfg = buildViewFrameConfig(instance, input.url);
  const resolvedIcon = resolvePluginContributionIcon({
    pluginId: instance.pluginId,
    rawIcon: input.icon,
    fallbackPluginIcon: instance.pluginIcon ?? instance.manifest.icon,
    assetToken: instance.assetToken,
    bootNonce: instance.bootNonce,
    effectivePermissions: instance.effectivePermissions,
  });
  return {
    key: `${instance.pluginId}:${input.id}`,
    pluginId: instance.pluginId,
    id: input.id,
    title: input.title,
    ...(input.icon !== undefined ? { rawIcon: input.icon } : {}),
    icon: resolvedIcon.icon,
    iconName: resolvedIcon.iconName,
    ...(resolvedIcon.iconUrl !== undefined ? { iconUrl: resolvedIcon.iconUrl } : {}),
    url: input.url,
    html: input.html,
    hasMount: input.hasMount,
    ...frameCfg,
    ...preserveFrameFields(input.prev, input.url, frameCfg),
  };
}

export function makeMarketplacePageEntry(
  instance: PluginSandboxInstance,
  input: {
    marketplaceId: string;
    targetViewId: string;
    title: string;
    url?: string;
    html?: string;
    hasMount: boolean;
    prev?: UiPluginMarketplacePageEntry;
  },
): UiPluginMarketplacePageEntry {
  const frameCfg = buildViewFrameConfig(instance, input.url);
  return {
    key: `${instance.pluginId}:${input.marketplaceId}`,
    pluginId: instance.pluginId,
    marketplaceId: input.marketplaceId,
    targetViewId: input.targetViewId,
    title: input.title,
    url: input.url,
    html: input.html,
    hasMount: input.hasMount,
    ...frameCfg,
    ...preserveFrameFields(input.prev, input.url, frameCfg),
  };
}

export function getBoundMarketplacePageIds(manifest: AppPluginUiManifest): Set<string> {
  const ids = new Set<string>();
  for (const marketplace of manifest.marketplaces ?? []) {
    if (typeof marketplace.page === 'string' && marketplace.page.trim()) ids.add(marketplace.page.trim());
  }
  return ids;
}

export const makePanelEntry = (
  instance: PluginSandboxInstance,
  input: {
    id: string;
    title: string;
    icon?: string;
    expandable?: boolean;
    keepAlive?: boolean;
    url?: string;
    html?: string;
    hasMount: boolean;
    prev?: UiPluginPanelEntry;
  },
): UiPluginPanelEntry => ({
  ...makePageEntry(instance, input),
  expandable: input.expandable !== false,
  keepAlive: input.keepAlive === true,
});

export function makeSessionCardEntry(
  instance: PluginSandboxInstance,
  input: {
    id: string;
    title: string;
    order?: number;
    collapsed?: boolean;
    url?: string;
    html?: string;
    hasMount?: boolean;
    headerActions?: PluginSessionCardHeaderActionItem[];
    prev?: UiPluginSessionCardEntry;
  },
): UiPluginSessionCardEntry {
  const prev = input.prev;
  const effectiveUrl = input.url ?? prev?.url;
  const frameCfg = buildViewFrameConfig(instance, effectiveUrl);
  const headerActions = input.headerActions ?? prev?.headerActions;
  return {
    key: `${instance.pluginId}:${input.id}`,
    pluginId: instance.pluginId,
    id: input.id,
    title: input.title,
    order: input.order ?? prev?.order ?? 0,
    collapsed: input.collapsed ?? prev?.collapsed,
    summaryText: prev?.summaryText,
    summaryTone: prev?.summaryTone,
    ...(headerActions !== undefined ? { headerActions } : {}),
    url: effectiveUrl,
    html: input.html ?? prev?.html,
    hasMount: input.hasMount ?? prev?.hasMount ?? effectiveUrl === undefined,
    ...frameCfg,
    frameSrc: frameCfg.needsPermissionApproval ? undefined : (frameCfg.resolvedUrl ?? prev?.frameSrc),
    frameBootKey: prev?.frameBootKey,
    frameHeight: prev?.frameHeight,
    contentHeight: prev?.contentHeight,
  };
}

export function seedStaticContributions(instance: PluginSandboxInstance): void {
  const manifest = instance.manifest;
  const runSeed = <T>(slot: string, items: readonly T[] | undefined, fn: (item: T) => void) => {
    for (const item of items ?? []) {
      try {
        fn(item);
      } catch (err) {
        recordPluginDiagnostic(instance.pluginId, 'network-denied', err instanceof Error ? err.message : String(err), slot);
      }
    }
  };

  if (!instance.disabledCapabilities.has('pages')) {
    runSeed('pages', manifest.pages, (page) => {
      instance.pageTitleSpecs.set(page.id, undefined);
      instance.pages.set(page.id, makePageEntry(instance, {
        id: page.id,
        title: resolveEffectiveContributionTitle(instance, 'pages', page.id, undefined, page.title),
        icon: page.icon,
        url: page.url,
        hasMount: page.url === undefined,
      }));
    });
  }
  if (!instance.disabledCapabilities.has('panels')) {
    runSeed('panels', manifest.panels, (panel) => {
      instance.panelTitleSpecs.set(panel.id, undefined);
      instance.panels.set(panel.id, makePanelEntry(instance, {
        id: panel.id,
        title: resolveEffectiveContributionTitle(instance, 'panels', panel.id, undefined, panel.title),
        icon: panel.icon,
        expandable: panel.expandable,
        keepAlive: panel.keepAlive,
        url: panel.url,
        hasMount: panel.url === undefined,
      }));
    });
  }
  if (!instance.disabledCapabilities.has('sessionCards')) {
    runSeed('sessionCards', manifest.sessionCards, (card) => {
      instance.sessionCardTitleSpecs.set(card.id, undefined);
      instance.sessionCards.set(card.id, makeSessionCardEntry(instance, {
        id: card.id,
        title: resolveEffectiveContributionTitle(instance, 'sessionCards', card.id, undefined, card.title),
        order: card.order,
        collapsed: card.collapsed,
        url: card.url,
        hasMount: card.url === undefined,
      }));
    });
  }
  if (
    !instance.disabledCapabilities.has('marketplaces') &&
    (hasScopePermission(instance.effectivePermissions, 'plugins:manage') ||
      (instance.needsPermissionApproval && hasScopePermission(instance.declaredPermissions, 'plugins:manage')))
  ) {
    runSeed('marketplaces', manifest.marketplaces, (marketplace) => {
      const boundPageId = typeof marketplace.page === 'string' ? marketplace.page.trim() : '';
      if (!boundPageId) return;
      const matchedPage = (manifest.pages ?? []).find((p) => p.id === boundPageId);
      instance.marketplacePages.set(marketplace.id, makeMarketplacePageEntry(instance, {
        marketplaceId: marketplace.id,
        targetViewId: boundPageId,
        title: matchedPage?.title ?? marketplace.title,
        url: matchedPage?.url,
        hasMount: matchedPage?.url === undefined,
      }));
    });
  }
}

export function splitCompositeKey(compositeKey: string): { pluginId: string; viewId: string; instance: PluginSandboxInstance } | null {
  const sep = compositeKey.indexOf(':');
  if (sep <= 0) return null;
  const pluginId = compositeKey.slice(0, sep);
  const instance = hostState.instances[pluginId];
  return instance ? { pluginId, viewId: compositeKey.slice(sep + 1), instance } : null;
}

function teardownAuxiliaryViewFrame(
  instance: PluginSandboxInstance,
  frameMap: Map<string, AuxiliaryFrameState>,
  viewId: string,
  entry: { resolvedUrl?: string; frameSrc?: string; frameBootKey?: string } | undefined,
): void {
  const frame = frameMap.get(viewId);
  let mutated = false;
  if (frame) {
    frameMap.delete(viewId);
    if (frame.portBinding) {
      try {
        frame.portBinding.port.postMessage({ type: 'callback.invoke', id: nextCallbackId(), kind: 'sandbox.dispose', targetId: instance.pluginId });
      } catch {}
      instance.auxiliaryPorts.delete(frame.portBinding);
      closePortBinding(frame.portBinding);
    }
    frame.iframeWindow = null;
    mutated = true;
  }
  if (entry && entry.resolvedUrl === undefined && entry.frameSrc !== undefined) {
    entry.frameSrc = undefined;
    entry.frameBootKey = undefined;
    mutated = true;
  }
  if (mutated) bumpRegistry();
}

function createAuxiliaryFrameController<
  TEntry extends { resolvedUrl?: string; isLocalAsset?: boolean; frameSrc?: string; frameBootKey?: string },
>(spec: {
  capability: 'pages' | 'panels' | 'sessionCards' | 'marketplaces';
  allowDirectPortWhenUnapproved: boolean;
  bootKeyPrefix: string;
  entryOf: (inst: PluginSandboxInstance, id: string) => TEntry | undefined;
  framesOf: (inst: PluginSandboxInstance) => Map<string, AuxiliaryFrameState>;
  buildRelQuery: (pluginId: string, id: string, nonce: string, v: number, entry: TEntry) => string;
  beforeCreate?: (inst: PluginSandboxInstance) => void;
  afterTeardown?: (inst: PluginSandboxInstance, id: string, prevPort: PortBinding | null) => void;
}) {
  return {
    ensure: (compositeKey: string): string | undefined => {
      const parsed = splitCompositeKey(compositeKey);
      if (!parsed) return undefined;
      const { pluginId, viewId, instance } = parsed;
      const blocked = spec.allowDirectPortWhenUnapproved
        ? instance.needsPermissionApproval && !instance.directPortAttached
        : instance.needsPermissionApproval;
      const entry = spec.entryOf(instance, viewId);
      if (blocked || instance.disabledCapabilities.has(spec.capability) || !entry) return undefined;
      if (entry.resolvedUrl !== undefined) {
        if (entry.frameSrc !== entry.resolvedUrl) {
          entry.frameSrc = entry.resolvedUrl;
          bumpRegistry();
        }
        return entry.resolvedUrl;
      }
      if (!instance.assetToken) return undefined;
      spec.beforeCreate?.(instance);
      const frameMap = spec.framesOf(instance);
      let frame = frameMap.get(viewId);
      if (!frame) {
        const bootNonce = nextBootNonce();
        const handshakeNonce = generateHandshakeNonce();
        const src = resolveHostAssetUrl(instance.assetToken, spec.buildRelQuery(pluginId, viewId, handshakeNonce, bootNonce, entry));
        frame = { id: viewId, bootNonce, bootKey: `${spec.bootKeyPrefix}${compositeKey}:${bootNonce}`, handshakeNonce, handshakeConsumed: false, src, iframeWindow: null, portBinding: null };
        frameMap.set(viewId, frame);
        entry.frameSrc = frame.src;
        entry.frameBootKey = frame.bootKey;
        bumpRegistry();
      }
      return frame.src;
    },
    teardown: (compositeKey: string): void => {
      const parsed = splitCompositeKey(compositeKey);
      if (!parsed) return;
      const frameMap = spec.framesOf(parsed.instance);
      const prevPort = frameMap.get(parsed.viewId)?.portBinding ?? null;
      teardownAuxiliaryViewFrame(parsed.instance, frameMap, parsed.viewId, spec.entryOf(parsed.instance, parsed.viewId));
      spec.afterTeardown?.(parsed.instance, parsed.viewId, prevPort);
    },
    registerWindow: (compositeKey: string, win: Window | null): void => {
      const parsed = splitCompositeKey(compositeKey);
      if (!parsed) return;
      const entry = spec.entryOf(parsed.instance, parsed.viewId);
      if (entry?.resolvedUrl !== undefined && entry.isLocalAsset === false) return;
      const frame = spec.framesOf(parsed.instance).get(parsed.viewId);
      if (frame) frame.iframeWindow = win;
    },
  };
}

const sessionCardFrameCtrl = createAuxiliaryFrameController({
  capability: 'sessionCards',
  allowDirectPortWhenUnapproved: false,
  bootKeyPrefix: '',
  entryOf: (inst, id) => inst.sessionCards.get(id),
  framesOf: (inst) => inst.sessionCardFrames,
  buildRelQuery: (pluginId, cardId, nonce, v) =>
    `_runtime/host.html?pluginId=${encodeURIComponent(pluginId)}&mode=sessionCard&cardId=${encodeURIComponent(cardId)}&nonce=${encodeURIComponent(nonce)}&theme=${hostState.currentTheme.value}&v=${v}`,
  afterTeardown: (inst, cardId, prevPort) => {
    if (prevPort && inst.sessionCardActionPorts.get(cardId) === prevPort) inst.sessionCardActionPorts.delete(cardId);
  },
});

const pageFrameCtrl = createAuxiliaryFrameController({
  capability: 'pages',
  allowDirectPortWhenUnapproved: false,
  bootKeyPrefix: 'page:',
  entryOf: (inst, id) => inst.pages.get(id),
  framesOf: (inst) => inst.pageFrames,
  beforeCreate: (inst) => void hostLifecycleHooks.ensureSandboxBooted(inst.pluginId),
  buildRelQuery: (pluginId, pageId, nonce, v) =>
    `_runtime/host.html?pluginId=${encodeURIComponent(pluginId)}&mode=page&pageId=${encodeURIComponent(pageId)}&nonce=${encodeURIComponent(nonce)}&theme=${hostState.currentTheme.value}&v=${v}`,
});

const panelFrameCtrl = createAuxiliaryFrameController({
  capability: 'panels',
  allowDirectPortWhenUnapproved: true,
  bootKeyPrefix: 'panel:',
  entryOf: (inst, id) => inst.panels.get(id),
  framesOf: (inst) => inst.panelFrames,
  beforeCreate: (inst) => {
    if (shouldEagerBootInstance(inst) && !inst.booted && !inst.directPortAttached) void hostLifecycleHooks.ensureSandboxBooted(inst.pluginId);
  },
  buildRelQuery: (pluginId, panelId, nonce, v) =>
    `_runtime/host.html?pluginId=${encodeURIComponent(pluginId)}&mode=panel&panelId=${encodeURIComponent(panelId)}&nonce=${encodeURIComponent(nonce)}&theme=${hostState.currentTheme.value}&v=${v}`,
});

const marketplaceFrameCtrl = createAuxiliaryFrameController({
  capability: 'marketplaces',
  allowDirectPortWhenUnapproved: true,
  bootKeyPrefix: 'marketplace:',
  entryOf: (inst, id) => inst.marketplacePages.get(id),
  framesOf: (inst) => inst.marketplaceFrames,
  buildRelQuery: (pluginId, marketplaceId, nonce, v, entry) => {
    const pageQuery = entry.targetViewId && entry.targetViewId !== marketplaceId ? `&pageId=${encodeURIComponent(entry.targetViewId)}` : '';
    return `_runtime/host.html?pluginId=${encodeURIComponent(pluginId)}&mode=marketplacePage&marketplaceId=${encodeURIComponent(marketplaceId)}${pageQuery}&nonce=${encodeURIComponent(nonce)}&theme=${hostState.currentTheme.value}&v=${v}`;
  },
});

export const ensurePluginSessionCardFrame = sessionCardFrameCtrl.ensure;
export const teardownPluginSessionCardFrame = sessionCardFrameCtrl.teardown;
export const registerSessionCardIframeWindow = sessionCardFrameCtrl.registerWindow;
export const ensurePluginPageFrame = pageFrameCtrl.ensure;
export const teardownPluginPageFrame = pageFrameCtrl.teardown;
export const registerPageIframeWindow = pageFrameCtrl.registerWindow;
export const ensurePluginPanelFrame = panelFrameCtrl.ensure;
export const teardownPluginPanelFrame = panelFrameCtrl.teardown;
export const registerPanelIframeWindow = panelFrameCtrl.registerWindow;
export const ensurePluginMarketplacePageFrame = marketplaceFrameCtrl.ensure;
export const teardownPluginMarketplacePageFrame = marketplaceFrameCtrl.teardown;
export const registerMarketplacePageIframeWindow = marketplaceFrameCtrl.registerWindow;

export function disposeAllAuxiliaryFrames(instance: PluginSandboxInstance): void {
  for (const frameMap of [instance.sessionCardFrames, instance.pageFrames, instance.panelFrames, instance.marketplaceFrames]) {
    for (const frame of frameMap.values()) {
      if (frame.portBinding) {
        try {
          frame.portBinding.port.postMessage({ type: 'callback.invoke', id: nextCallbackId(), kind: 'sandbox.dispose', targetId: instance.pluginId });
        } catch {}
      }
      frame.iframeWindow = null;
    }
    frameMap.clear();
  }
  instance.sessionCardActionPorts.clear();
  instance.pendingPanelParams.clear();
}

export function bootPluginsWithSessionCardsIfVisible(): void {
  if (!hostState.sessionInfoPanelOpen.value) return;
  for (const instance of Object.values(hostState.instances)) {
    if (!instance || instance.needsPermissionApproval || instance.disabledCapabilities.has('sessionCards')) continue;
    if (Array.from(instance.sessionCards.values()).some((card) => card.collapsed !== true)) {
      void hostLifecycleHooks.ensureSandboxBooted(instance.pluginId);
    }
  }
}

export const setSessionInfoPanelOpen = (open: boolean): void => {
  hostState.sessionInfoPanelOpen.value = open;
  if (open) bootPluginsWithSessionCardsIfVisible();
};

function unmountKeptAlivePanelKey(panelKey: string): void {
  const parsed = splitCompositeKey(panelKey);
  if (!parsed) return;
  parsed.instance.pendingPanelParams.delete(parsed.viewId);
  teardownPluginPanelFrame(panelKey);
}

export function touchKeepAlivePluginPanel(panelKey: string, isActive: boolean): string | null {
  const parsed = splitCompositeKey(panelKey);
  if (!parsed) return null;
  const panel = parsed.instance.panels.get(parsed.viewId);
  const without = hostState.keepAliveHiddenPanelsLru.value.filter((k) => k !== panelKey);
  if (!panel?.keepAlive || isActive) {
    hostState.keepAliveHiddenPanelsLru.value = without;
    return null;
  }
  without.push(panelKey);
  let evicted: string | null = null;
  while (without.length > MAX_KEEP_ALIVE_PLUGIN_PANELS) {
    evicted = without.shift() ?? null;
    if (evicted !== null) unmountKeptAlivePanelKey(evicted);
  }
  hostState.keepAliveHiddenPanelsLru.value = without;
  return evicted;
}

export const removeKeepAlivePluginPanel = (panelKey: string): void => {
  hostState.keepAliveHiddenPanelsLru.value = hostState.keepAliveHiddenPanelsLru.value.filter((k) => k !== panelKey);
  unmountKeptAlivePanelKey(panelKey);
};

export const isPluginPanelKeptAlive = (panelKey: string): boolean =>
  hostState.keepAliveHiddenPanelsLru.value.includes(panelKey);

export function registerHostIframeWindow(pluginId: string, win: Window | null): void {
  const instance = hostState.instances[pluginId];
  if (instance) instance.iframeWindow = win;
}

function acceptHandshakeFrame(
  pluginId: string,
  readyLabel: string,
  sourceWindow: Window,
  msgNonce: string,
  isRetry: boolean,
  target: { handshakeNonce: string; handshakeConsumed: boolean; iframeWindow: Window | null },
): boolean {
  if (target.handshakeConsumed && isRetry && target.iframeWindow === sourceWindow && msgNonce && msgNonce === target.handshakeNonce) {
    return false;
  }
  if (target.handshakeConsumed || !msgNonce || msgNonce !== target.handshakeNonce) {
    recordPluginDiagnostic(pluginId, 'handshake-denied', `Rejected ${readyLabel} with invalid or replayed handshake nonce`);
    return false;
  }
  if (target.iframeWindow === null) target.iframeWindow = sourceWindow;
  target.handshakeConsumed = true;
  return true;
}

function handleAuxiliaryViewReadyMessage(
  sourceWindow: Window | null,
  msg: Record<string, unknown>,
  isRetry: boolean,
  readyType: 'kimi.plugin.page.ready' | 'kimi.plugin.card.ready' | 'kimi.plugin.panel.ready' | 'kimi.plugin.marketplace.ready',
  idField: 'pageId' | 'cardId' | 'panelId' | 'marketplaceId',
  viewMode: 'page' | 'sessionCard' | 'panel' | 'marketplacePage',
  targetField: 'targetPageId' | 'targetCardId' | 'targetPanelId' | 'targetMarketplaceId',
  framesOf: (inst: PluginSandboxInstance) => Iterable<AuxiliaryFrameState>,
  extraInitFields?: (inst: PluginSandboxInstance, expectedId: string) => Record<string, unknown>,
): void {
  if (!sourceWindow || typeof MessageChannel === 'undefined') return;
  const msgNonce = typeof msg['nonce'] === 'string' ? msg['nonce'] : '';
  let inst: PluginSandboxInstance | undefined;
  let frame: AuxiliaryFrameState | undefined;
  for (const matchByWin of [true, false]) {
    if (frame || (!matchByWin && !msgNonce)) break;
    for (const c of Object.values(hostState.instances)) {
      if (!c) continue;
      for (const f of framesOf(c)) {
        if (matchByWin ? f.iframeWindow === sourceWindow : (f.iframeWindow === null && !f.handshakeConsumed && f.handshakeNonce === msgNonce)) {
          inst = c;
          frame = f;
          break;
        }
      }
      if (frame) break;
    }
  }
  if (!inst || !frame) return;
  const expectedId = frame.id;
  if ((msg['pluginId'] !== undefined && msg['pluginId'] !== inst.pluginId) || msg[idField] !== expectedId) {
    recordPluginDiagnostic(inst.pluginId, 'handshake-denied', `Rejected ${readyType} with mismatched pluginId or ${idField}`);
    return;
  }
  if (!acceptHandshakeFrame(inst.pluginId, readyType, sourceWindow, msgNonce, isRetry, frame)) return;
  if (frame.portBinding) {
    inst.auxiliaryPorts.delete(frame.portBinding);
    closePortBinding(frame.portBinding);
  }
  const channel = new MessageChannel();
  frame.portBinding = bindPortToInstance(inst, channel.port1, false);
  const extra = extraInitFields ? extraInitFields(inst, expectedId) : {};
  sourceWindow.postMessage(
    { type: 'kimi.plugin.init', viewMode, [targetField]: expectedId, ...extra, ...buildEnvPayload(inst) },
    '*',
    [channel.port2],
  );
}

export function handleWindowMessage(event: MessageEvent<unknown>): void {
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  const msg = data as Record<string, unknown>;
  const type = msg['type'];
  const isRetry = msg['retry'] === true;
  const sourceWindow = event.source as Window | null;

  if (type === 'kimi.plugin.page.ready') {
    handleAuxiliaryViewReadyMessage(sourceWindow, msg, isRetry, 'kimi.plugin.page.ready', 'pageId', 'page', 'targetPageId', (c) => c.pageFrames.values());
    return;
  }
  if (type === 'kimi.plugin.card.ready') {
    handleAuxiliaryViewReadyMessage(sourceWindow, msg, isRetry, 'kimi.plugin.card.ready', 'cardId', 'sessionCard', 'targetCardId', (c) => c.sessionCardFrames.values());
    return;
  }
  if (type === 'kimi.plugin.panel.ready') {
    handleAuxiliaryViewReadyMessage(
      sourceWindow, msg, isRetry, 'kimi.plugin.panel.ready', 'panelId', 'panel', 'targetPanelId', (c) => c.panelFrames.values(),
      (inst, panelId) => {
        const pending = inst.pendingPanelParams.get(panelId);
        if (pending === undefined) return {};
        inst.pendingPanelParams.delete(panelId);
        return { hasInitialPanelParams: true, initialPanelParams: unwrapReactiveForClone(pending.params) };
      },
    );
    return;
  }
  if (type === 'kimi.plugin.marketplace.ready') {
    handleAuxiliaryViewReadyMessage(
      sourceWindow, msg, isRetry, 'kimi.plugin.marketplace.ready', 'marketplaceId', 'marketplacePage', 'targetMarketplaceId', (c) => c.marketplaceFrames.values(),
      (inst, mpId) => {
        const targetViewId = inst.marketplacePages.get(mpId)?.targetViewId;
        return targetViewId ? { targetPageId: targetViewId } : {};
      },
    );
    return;
  }
  if (type === 'kimi.plugin.ready') {
    if (!sourceWindow || typeof MessageChannel === 'undefined') return;
    const msgNonce = typeof msg['nonce'] === 'string' ? msg['nonce'] : '';
    const instance =
      Object.values(hostState.instances).find((c) => c?.booted && c.iframeWindow === sourceWindow) ??
      (msgNonce
        ? Object.values(hostState.instances).find((c) => c?.booted && c.iframeWindow === null && !c.handshakeConsumed && c.handshakeNonce === msgNonce)
        : undefined);
    if (!instance) return;
    if (msg['pluginId'] !== undefined && msg['pluginId'] !== instance.pluginId) {
      recordPluginDiagnostic(instance.pluginId, 'handshake-denied', 'Rejected kimi.plugin.ready with mismatched pluginId');
      return;
    }
    if (!acceptHandshakeFrame(instance.pluginId, 'kimi.plugin.ready', sourceWindow, msgNonce, isRetry, instance)) return;
    instance.activated = false;
    const channel = new MessageChannel();
    bindPortToInstance(instance, channel.port1, true);
    sourceWindow.postMessage({ type: 'kimi.plugin.init', ...buildEnvPayload(instance) }, '*', [channel.port2]);
  }
}

export function checkLocalPluginPageAvailability(pageKey: string): PluginPageAvailability {
  const sep = pageKey.indexOf(':');
  if (sep <= 0 || sep === pageKey.length - 1) return 'unavailable';
  const inst = hostState.instances[pageKey.slice(0, sep)];
  const pageId = pageKey.slice(sep + 1);
  if (inst !== undefined) {
    if (inst.disabledCapabilities.has('pages')) return 'unavailable';
    if (inst.pages.has(pageId)) return 'available';
    if (!inst.activated && !inst.needsPermissionApproval && Boolean(inst.assetToken)) return 'pending';
    return 'unavailable';
  }
  return hostState.hostStarted && !hostState.initialShelfSynced ? 'pending' : 'unavailable';
}

export function openPluginPage(pageKey: string, options?: OpenPluginPageOptions): void {
  const prevKey = activePluginPageKey.value;
  if (prevKey !== null && prevKey !== pageKey) teardownPluginPageFrame(prevKey);
  const urlMode: SessionUrlMode = options?.fromRoute === true ? 'none' : (options?.urlMode ?? 'push');
  if (urlMode !== 'none' && sessionShellStore().mainView !== 'chat') sessionShellStore().mainView = 'chat';
  activePluginPageKey.value = pageKey;
  const parsed = splitCompositeKey(pageKey);
  if (parsed && !(parsed.instance.needsPermissionApproval && !parsed.instance.directPortAttached)) {
    const page = parsed.instance.pages.get(parsed.viewId);
    if (!page || page.resolvedUrl === undefined) {
      void hostLifecycleHooks.ensureSandboxBooted(parsed.pluginId).then(() => {
        if (activePluginPageKey.value === pageKey && checkLocalPluginPageAvailability(pageKey) === 'unavailable') {
          closePluginPage({ urlMode: 'replace' });
        }
      });
    }
  }
  if (urlMode !== 'none') notifyPluginPageUrlWrite(pageKey, urlMode);
}

export function closePluginPage(options?: ClosePluginPageOptions): void {
  const prevKey = activePluginPageKey.value;
  const wasActive = prevKey !== null;
  const onPluginRoute = isCurrentlyOnPluginPageRoute();
  activePluginPageKey.value = null;
  if (prevKey !== null) teardownPluginPageFrame(prevKey);
  if (options?.fromRoute === true || options?.syncUrl === false) return;
  if (!wasActive && !onPluginRoute) return;
  restoreSessionFromPluginPageRoute(options?.urlMode ?? 'push');
}

registerPluginPageHostCallbacks({
  checkAvailability: checkLocalPluginPageAvailability,
  openFromRoute: (pageKey) => openPluginPage(pageKey, { fromRoute: true }),
});

export function dispatchPluginDeepLink(input: string | ParsedPluginDeepLink): boolean {
  const parsed = typeof input === 'string' ? parsePluginDeepLink(input) : input;
  if (!parsed) return false;
  const instance = hostState.instances[parsed.pluginId];
  if (instance?.activated && (instance.primaryPort || instance.auxiliaryPorts.size > 0)) {
    sendEventToInstance(instance, 'runtime.deepLink', { path: parsed.path, query: parsed.query, rawUrl: parsed.rawUrl });
  } else {
    const queue = hostState.pendingDeepLinksByPlugin.get(parsed.pluginId) ?? [];
    queue.push(parsed);
    hostState.pendingDeepLinksByPlugin.set(parsed.pluginId, queue);
    if (instance) void hostLifecycleHooks.ensureSandboxBooted(parsed.pluginId);
  }
  return true;
}

export function consumeWebPluginCallbackLocation(): ParsedPluginDeepLink | null {
  if (typeof window === 'undefined') return null;
  const parsed = parseWebPluginCallbackLocation(window.location);
  if (!parsed) return null;
  try {
    window.history.replaceState(window.history.state, '', resolveWebPluginCallbackReplaceUrl(window.location));
  } catch {}
  dispatchPluginDeepLink(parsed);
  return parsed;
}
