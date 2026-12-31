import type { AppPluginTrustLevel } from '../../../core/api';
import {
  computeDeltaUiPermissions,
  computeMandatoryUiPermissions,
  extractExtraCapabilitiesFromPreview,
  hasDeclaredPluginUiPermissions,
  isPluginVersionAhead,
} from '../../../core/lib';
import type { ToastTone } from '../../../ui';
import { getClientApi } from '../../client/api';
import { requestPluginDetailsFocus } from '../../composables/plugins/pluginDetailsFocus';
import { usePlugins } from '../../composables/plugins/usePlugins';
import { sessionShellStore } from '../../stores/sessionShell';
import { sessionsStore } from '../../stores/sessions';
import { activePluginPageKey } from '../pluginPageRouteBridge';
import {
  bindingForPort,
  closePluginPage,
  deferPortClose,
  emitPluginsListChanged,
  invokePortCallback,
  makeMarketplacePageEntry,
  makePageEntry,
  makePanelEntry,
  makeSessionCardEntry,
  openPluginPage,
  removeKeepAlivePluginPanel,
  sendEventToInstance,
  teardownPluginMarketplacePageFrame,
  teardownPluginPageFrame,
  teardownPluginPanelFrame,
  teardownPluginSessionCardFrame,
} from './sandboxFrames';
import {
  assertPluginRuntimeUrlAllowed,
  assertSandboxPermission,
  assertScopePermission,
  emitPluginToast,
  hasScopePermission,
  loadInstalledPluginsForManage,
  openExternalHttpUrl,
  parsePermissionQuery,
  parsePluginTitleSpec,
  parseSessionCardHeaderActions,
  permissionsContainAll,
  resolveEffectiveContributionTitle,
  sanitizeInstalledPluginEntry,
  updateShelfGovernanceMetrics,
  upsertShelfInstalledSummary,
} from './securityAndPresentation';
import {
  resolveCurrentPluginWorkspaceAndSession,
  resolveCurrentWorkspaceIdOrThrow,
} from './sessionStreamBridge';
import {
  assertNotAborted,
  base64ToUint8,
  bumpRegistry,
  createHostAbortError,
  hostLifecycleHooks,
  hostState,
  MAX_PLUGIN_BROWSER_TABS,
  MAX_PLUGIN_OPEN_BROWSER_CALLS_PER_WINDOW,
  nextCallbackId,
  normalizeAcceptOption,
  optTrimmed,
  performPluginSaveFile,
  pickSingleBrowserFile,
  PLUGIN_OPEN_BROWSER_RATE_WINDOW_MS,
  recordPluginDiagnostic,
  reqTrimmed,
  RESERVED_BUILTIN_SLASH_COMMANDS,
  SESSION_CARD_MAX_HEIGHT,
  strParam,
  type PluginInstallConfirmationTarget,
  type PluginRpcMethodHandler,
  type PluginSandboxInstance,
  type PluginSelectionActionPayload,
  type PluginSessionCardTone,
  type PluginTitleSpec,
  type UiPluginCommandEntry,
} from './stateAndTypes';

async function promptPluginInstallConfirmation(
  requester: PluginSandboxInstance,
  input: PluginInstallConfirmationTarget,
): Promise<{ approved: boolean; trustLocalProcess: boolean }> {
  if (!hostState.delegates.confirmPluginInstall) return { approved: false, trustLocalProcess: false };
  const decision = await hostState.delegates.confirmPluginInstall({
    requesterPluginId: requester.pluginId,
    requesterDisplayName: requester.displayName,
    ...input,
  });
  return { approved: decision.approved, trustLocalProcess: decision.trustLocalProcess === true };
}

function resolveKvScopeOpts(params: Record<string, unknown>): { scope: 'global' | 'workspace'; opts?: { workspaceId: string } } {
  const scope = params['scope'] === 'workspace' ? 'workspace' : 'global';
  return scope === 'workspace' ? { scope, opts: { workspaceId: resolveCurrentWorkspaceIdOrThrow() } } : { scope };
}

const makePluginFsReadHandler = (encoding: 'utf8' | 'base64'): PluginRpcMethodHandler =>
  async ({ instance, params }) =>
    (await getClientApi().pluginFsRead(instance.pluginId, { path: strParam(params, 'path'), encoding, ...resolveKvScopeOpts(params).opts })).content;

const makePluginFsWriteHandler = (encoding: 'utf8' | 'base64', contentKey: 'content' | 'base64'): PluginRpcMethodHandler =>
  async ({ instance, params }) => {
    const res = await getClientApi().pluginFsWrite(instance.pluginId, {
      path: strParam(params, 'path'),
      content: strParam(params, contentKey),
      encoding,
      ...resolveKvScopeOpts(params).opts,
    });
    updateShelfGovernanceMetrics(instance.pluginId, { dataDirBytes: res.dataDirBytes });
    return null;
  };

export const coreAndUiRpcHandlers: Readonly<Record<string, PluginRpcMethodHandler>> = {
  'storage.get': async ({ instance, params }) =>
    (await getClientApi().getPluginKvValue(instance.pluginId, strParam(params, 'key'), resolveKvScopeOpts(params).opts)).value ?? null,
  'storage.set': async ({ instance, params }) => {
    const key = strParam(params, 'key');
    const { scope, opts } = resolveKvScopeOpts(params);
    await getClientApi().setPluginKvValue(instance.pluginId, key, params['value'], opts);
    sendEventToInstance(instance, 'storage.changed', { scope, key, value: params['value'] });
    return null;
  },
  'storage.delete': async ({ instance, params }) => {
    const key = strParam(params, 'key');
    const { scope, opts } = resolveKvScopeOpts(params);
    await getClientApi().deletePluginKvValue(instance.pluginId, key, opts);
    sendEventToInstance(instance, 'storage.changed', { scope, key });
    return null;
  },
  'storage.clear': async ({ instance, params }) => {
    const api = getClientApi();
    const { scope, opts } = resolveKvScopeOpts(params);
    const listed = await api.listPluginKvKeys(instance.pluginId, opts);
    await Promise.all(listed.keys.map((key) => api.deletePluginKvValue(instance.pluginId, key, opts)));
    sendEventToInstance(instance, 'storage.changed', { scope });
    return null;
  },
  'storage.listKeys': async ({ instance, params }) =>
    (await getClientApi().listPluginKvKeys(instance.pluginId, resolveKvScopeOpts(params).opts)).keys,
  'fs.readText': makePluginFsReadHandler('utf8'),
  'fs.readBytes': makePluginFsReadHandler('base64'),
  'fs.writeText': makePluginFsWriteHandler('utf8', 'content'),
  'fs.writeBytes': makePluginFsWriteHandler('base64', 'base64'),
  'fs.list': async ({ instance, params }) => {
    const dirPath = strParam(params, 'path');
    const res = await getClientApi().pluginFsList(instance.pluginId, {
      ...(dirPath.length > 0 ? { path: dirPath } : {}),
      ...resolveKvScopeOpts(params).opts,
    });
    return res.entries;
  },
  'fs.delete': async ({ instance, params }) => {
    const res = await getClientApi().pluginFsDelete(instance.pluginId, {
      path: strParam(params, 'path'),
      recursive: params['recursive'] === true,
      ...resolveKvScopeOpts(params).opts,
    });
    updateShelfGovernanceMetrics(instance.pluginId, { dataDirBytes: res.dataDirBytes });
    return null;
  },
  'settings.get': async ({ instance }) => (await getClientApi().resolvePluginSettings(instance.pluginId)).settings,
  'settings.set': async ({ instance, params }) => {
    const api = getClientApi();
    const { state: shelfState } = usePlugins();
    let patch: Record<string, unknown>;
    if (typeof params['values'] === 'object' && params['values'] !== null && !Array.isArray(params['values'])) {
      patch = params['values'] as Record<string, unknown>;
    } else {
      const key = strParam(params, 'key');
      if (!key) throw new Error('settings.set requires a patch object or non-empty key');
      patch = { [key]: params['value'] };
    }
    const updatedGov = await api.updatePluginSettings(instance.pluginId, patch);
    const idx = shelfState.installed.findIndex((p) => p.id === instance.pluginId);
    if (idx >= 0) shelfState.installed[idx] = { ...shelfState.installed[idx]!, uiGovernance: updatedGov };
    const resolved = await api.resolvePluginSettings(instance.pluginId);
    sendEventToInstance(instance, 'settings.change', resolved.settings);
    return null;
  },
  'clipboard.readText': async ({ instance, method }) => {
    assertSandboxPermission(instance, 'clipboardRead', method);
    return typeof navigator !== 'undefined' && typeof navigator.clipboard?.readText === 'function'
      ? navigator.clipboard.readText()
      : '';
  },
  'clipboard.writeText': async ({ instance, method, params }) => {
    assertSandboxPermission(instance, 'clipboardWrite', method);
    if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
      await navigator.clipboard.writeText(strParam(params, 'text'));
    }
    return null;
  },
  'permissions.contains': ({ instance, params }) =>
    permissionsContainAll(instance.effectivePermissions, parsePermissionQuery(params['query'])),
  'runtime.openExternal': async ({ instance, method, params }) => {
    assertSandboxPermission(instance, 'openExternal', method);
    const url = strParam(params, 'url').trim();
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error('Invalid external URL');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('openExternal only permits http(s) URLs');
    }
    await openExternalHttpUrl(url);
    return null;
  },
  'runtime.reload': async ({ instance, binding, rpcId }) => {
    if (rpcId) binding.inFlightRpcs.delete(rpcId);
    const restorePortClose = deferPortClose(binding.port);
    try {
      await hostLifecycleHooks.reloadSandbox(instance.pluginId);
    } finally {
      restorePortClose();
    }
    return { ok: true };
  },
  'mcp.callTool': ({ instance, params }) => {
    const args = typeof params['args'] === 'object' && params['args'] !== null ? (params['args'] as Record<string, unknown>) : {};
    return getClientApi().callPluginMcpTool(instance.pluginId, strParam(params, 'serverName'), strParam(params, 'toolName'), args);
  },
  'backend.call': async ({ instance, params }) => {
    const api = getClientApi();
    const backendMethod = reqTrimmed(params, 'method', 'backend.call requires a non-empty method');
    if (typeof api.callPluginBackend !== 'function') throw new Error('Plugin backend runtime is unavailable on this host');
    const hasArgs = params['hasArgs'] === true || (Object.hasOwn(params, 'args') && params['args'] !== undefined);
    const timeoutMs =
      typeof params['timeoutMs'] === 'number' && Number.isFinite(params['timeoutMs']) && params['timeoutMs'] > 0
        ? Math.floor(params['timeoutMs'])
        : 120_000;
    const activeSessionId = sessionsStore().activeSessionId?.trim() || undefined;
    const reqId = strParam(params, 'callRequestId');
    const callKey = reqId ? `${instance.pluginId}\0${reqId}` : undefined;
    const controller = new AbortController();
    if (callKey !== undefined) hostState.inFlightBackendCalls.set(callKey, controller);
    try {
      return await api.callPluginBackend(instance.pluginId, backendMethod, hasArgs ? params['args'] : undefined, {
        ...(hasArgs ? { hasArgs: true } : {}),
        ...(activeSessionId !== undefined ? { sessionId: activeSessionId } : {}),
        timeoutMs,
        signal: controller.signal,
      });
    } finally {
      if (callKey !== undefined) hostState.inFlightBackendCalls.delete(callKey);
    }
  },
  'backend.callAbort': ({ instance, params }) => {
    const callKey = `${instance.pluginId}\0${strParam(params, 'callRequestId')}`;
    const ctrl = hostState.inFlightBackendCalls.get(callKey);
    if (ctrl) {
      hostState.inFlightBackendCalls.delete(callKey);
      ctrl.abort(createHostAbortError());
      return { aborted: true };
    }
    return { aborted: false };
  },
  'net.fetch': async ({ instance, method, params }) => {
    const url = strParam(params, 'url').trim();
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error('net.fetch requires a valid http(s) URL');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('net.fetch only permits http(s) URLs');
    }
    assertPluginRuntimeUrlAllowed(instance, url, parsed, method, 'targets a protected host loopback port and is blocked for plugin');
    const reqMethod = optTrimmed(params, 'method');
    const rawHeaders = params['headers'];
    const headers: Record<string, string> = {};
    if (typeof rawHeaders === 'object' && rawHeaders !== null && !Array.isArray(rawHeaders)) {
      for (const [k, v] of Object.entries(rawHeaders as Record<string, unknown>)) if (typeof v === 'string') headers[k] = v;
    }
    const body = typeof params['body'] === 'string' ? params['body'] : undefined;
    const bodyBase64 =
      typeof params['bodyBase64'] === 'string'
        ? params['bodyBase64']
        : typeof params['body_base64'] === 'string'
          ? params['body_base64']
          : undefined;
    const timeoutMs =
      typeof params['timeoutMs'] === 'number' && Number.isFinite(params['timeoutMs'])
        ? params['timeoutMs']
        : typeof params['timeout_ms'] === 'number' && Number.isFinite(params['timeout_ms'])
          ? params['timeout_ms']
          : undefined;
    const rawRedirect = params['redirect'];
    const redirect = rawRedirect === 'follow' || rawRedirect === 'manual' || rawRedirect === 'error' ? rawRedirect : undefined;
    const reqId = strParam(params, 'fetchRequestId');
    const fetchKey = reqId ? `${instance.pluginId}\0${reqId}` : undefined;
    const controller = new AbortController();
    if (fetchKey !== undefined) hostState.inFlightNetFetches.set(fetchKey, controller);
    try {
      const result = await getClientApi().pluginNetFetch(instance.pluginId, {
        url,
        ...(reqMethod !== undefined ? { method: reqMethod } : {}),
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
        ...(body !== undefined ? { body } : {}),
        ...(bodyBase64 !== undefined ? { bodyBase64 } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(redirect !== undefined ? { redirect } : {}),
        signal: controller.signal,
      });
      return {
        status: result.status,
        status_text: result.statusText,
        headers: result.headers,
        ...(result.bodyText !== undefined ? { body_text: result.bodyText } : {}),
        ...(result.bodyBase64 !== undefined ? { body_base64: result.bodyBase64 } : {}),
        ...(result.redirected !== undefined ? { redirected: result.redirected } : {}),
      };
    } finally {
      if (fetchKey !== undefined) hostState.inFlightNetFetches.delete(fetchKey);
    }
  },
  'net.fetchAbort': ({ instance, params }) => {
    const fetchKey = `${instance.pluginId}\0${strParam(params, 'fetchRequestId')}`;
    const ctrl = hostState.inFlightNetFetches.get(fetchKey);
    if (ctrl) {
      hostState.inFlightNetFetches.delete(fetchKey);
      ctrl.abort(createHostAbortError());
      return { aborted: true };
    }
    return { aborted: false };
  },
  'ui.pickFile': ({ params }) => {
    const accept = normalizeAcceptOption(params['accept']);
    return hostState.delegates.pickFile ? hostState.delegates.pickFile(accept !== undefined ? { accept } : {}) : pickSingleBrowserFile(accept);
  },
  'ui.toast': ({ instance, params }) => {
    const text = reqTrimmed(params, 'message', 'ui.toast requires a non-empty message');
    const tone: ToastTone = params['variant'] === 'error' ? 'danger' : params['variant'] === 'success' ? 'success' : 'info';
    emitPluginToast(instance, { title: text, tone });
    return null;
  },
  'ui.saveFile': ({ instance, params }) => {
    const fileName = reqTrimmed(params, 'fileName', 'ui.saveFile requires a non-empty fileName');
    if (typeof params['bytesBase64'] !== 'string') throw new Error('ui.saveFile requires bytesBase64');
    return performPluginSaveFile(instance, {
      fileName,
      bytes: base64ToUint8(params['bytesBase64']),
      mimeType: optTrimmed(params, 'mimeType') ?? 'application/octet-stream',
    });
  },
  'ui.registerPage': ({ instance, params }) => {
    if (instance.disabledCapabilities.has('pages')) return null;
    const id = reqTrimmed(params, 'id', 'ui.registerPage requires id');
    const rawUrl = typeof params['url'] === 'string' ? params['url'] : undefined;
    const hasMount = params['hasMount'] === true;
    const html = typeof params['html'] === 'string' ? params['html'] : undefined;
    const prev = instance.pages.get(id);
    const titleSpec = params['title'] !== undefined ? parsePluginTitleSpec(params['title']) : instance.pageTitleSpecs.get(id);
    instance.pageTitleSpecs.set(id, titleSpec);
    const title = resolveEffectiveContributionTitle(instance, 'pages', id, titleSpec);
    if (prev && prev.url !== rawUrl) teardownPluginPageFrame(prev.key);
    const paramIcon = optTrimmed(params, 'icon') ? (params['icon'] as string) : undefined;
    instance.pages.set(id, makePageEntry(instance, { id, title, icon: paramIcon ?? prev?.rawIcon, url: rawUrl, html, hasMount, prev }));
    if (!instance.disabledCapabilities.has('marketplaces') && hasScopePermission(instance.effectivePermissions, 'plugins:manage')) {
      for (const marketplace of instance.manifest.marketplaces ?? []) {
        if (marketplace.page?.trim() === id) {
          const existingMp = instance.marketplacePages.get(marketplace.id);
          if (!existingMp || existingMp.targetViewId === id) {
            if (existingMp && existingMp.url !== rawUrl) teardownPluginMarketplacePageFrame(existingMp.key);
            instance.marketplacePages.set(
              marketplace.id,
              makeMarketplacePageEntry(instance, {
                marketplaceId: marketplace.id,
                targetViewId: id,
                title: title || marketplace.title,
                url: rawUrl,
                html,
                hasMount,
                prev: existingMp,
              }),
            );
          }
        }
      }
    }
    bumpRegistry();
    return null;
  },
  'ui.unregisterPage': ({ instance, params }) => {
    const id = strParam(params, 'id');
    const key = `${instance.pluginId}:${id}`;
    instance.pageTitleSpecs.delete(id);
    teardownPluginPageFrame(key);
    instance.pages.delete(id);
    for (const [mpId, mpEntry] of Array.from(instance.marketplacePages.entries())) {
      if (mpEntry.targetViewId === id && mpId !== id) {
        teardownPluginMarketplacePageFrame(mpEntry.key);
        instance.marketplacePages.delete(mpId);
        instance.marketplaceTitleSpecs.delete(mpId);
      }
    }
    if (activePluginPageKey.value === key) closePluginPage({ urlMode: 'replace' });
    bumpRegistry();
    return null;
  },
  'ui.registerMarketplacePage': ({ instance, method, params }) => {
    if (instance.disabledCapabilities.has('marketplaces')) return null;
    assertScopePermission(instance, 'plugins:manage', method);
    const marketplaceId = reqTrimmed(params, 'marketplaceId', 'ui.registerMarketplacePage requires a non-empty marketplaceId');
    const declaredMarketplace = (instance.manifest.marketplaces ?? []).find((m) => m.id === marketplaceId);
    if (!declaredMarketplace) {
      const msg = `Plugin "${instance.pluginId}" does not declare marketplace "${marketplaceId}"`;
      recordPluginDiagnostic(instance.pluginId, 'permission-denied', msg, method);
      throw new Error(msg);
    }
    const prev = instance.marketplacePages.get(marketplaceId);
    const titleSpec = parsePluginTitleSpec(params['title']);
    instance.marketplaceTitleSpecs.set(marketplaceId, titleSpec);
    const title = resolveEffectiveContributionTitle(instance, 'marketplaces', marketplaceId, titleSpec, declaredMarketplace.title);
    const rawUrl = typeof params['url'] === 'string' ? params['url'] : undefined;
    if (prev && prev.url !== rawUrl) teardownPluginMarketplacePageFrame(prev.key);
    instance.marketplacePages.set(
      marketplaceId,
      makeMarketplacePageEntry(instance, {
        marketplaceId,
        targetViewId: marketplaceId,
        title,
        url: rawUrl,
        html: typeof params['html'] === 'string' ? params['html'] : undefined,
        hasMount: params['hasMount'] === true,
        prev,
      }),
    );
    bumpRegistry();
    return null;
  },
  'ui.unregisterMarketplacePage': ({ instance, params }) => {
    const marketplaceId = optTrimmed(params, 'marketplaceId');
    if (marketplaceId) {
      teardownPluginMarketplacePageFrame(`${instance.pluginId}:${marketplaceId}`);
      instance.marketplacePages.delete(marketplaceId);
      instance.marketplaceTitleSpecs.delete(marketplaceId);
      bumpRegistry();
    }
    return null;
  },
  'ui.openPage': ({ instance, params }) => {
    const id = strParam(params, 'id');
    const page = instance.pages.get(id);
    if (!page) throw new Error(`Plugin page "${id}" is not registered`);
    openPluginPage(page.key);
    return null;
  },
  'ui.closePage': ({ instance, params }) => {
    const id = strParam(params, 'id');
    if (!id) {
      if (activePluginPageKey.value?.startsWith(`${instance.pluginId}:`)) closePluginPage();
    } else if (activePluginPageKey.value === `${instance.pluginId}:${id}`) {
      closePluginPage();
    }
    return null;
  },
  'ui.registerPanel': ({ instance, params }) => {
    if (instance.disabledCapabilities.has('panels')) return null;
    const id = reqTrimmed(params, 'id', 'ui.registerPanel requires id');
    const rawUrl = typeof params['url'] === 'string' ? params['url'] : undefined;
    const prev = instance.panels.get(id);
    if (prev && prev.url !== rawUrl) teardownPluginPanelFrame(prev.key);
    const titleSpec = params['title'] !== undefined ? parsePluginTitleSpec(params['title']) : instance.panelTitleSpecs.get(id);
    instance.panelTitleSpecs.set(id, titleSpec);
    const title = resolveEffectiveContributionTitle(instance, 'panels', id, titleSpec);
    const paramIcon = optTrimmed(params, 'icon') ? (params['icon'] as string) : undefined;
    instance.panels.set(
      id,
      makePanelEntry(instance, {
        id,
        title,
        icon: paramIcon ?? prev?.rawIcon,
        expandable: params['expandable'] !== undefined ? params['expandable'] !== false : prev?.expandable,
        keepAlive: params['keepAlive'] !== undefined ? params['keepAlive'] === true : prev?.keepAlive,
        url: rawUrl,
        html: typeof params['html'] === 'string' ? params['html'] : undefined,
        hasMount: params['hasMount'] === true,
        prev,
      }),
    );
    bumpRegistry();
    return null;
  },
  'ui.unregisterPanel': ({ instance, params }) => {
    const id = strParam(params, 'id');
    const key = `${instance.pluginId}:${id}`;
    instance.panelTitleSpecs.delete(id);
    teardownPluginPanelFrame(key);
    instance.panels.delete(id);
    removeKeepAlivePluginPanel(key);
    hostState.delegates.closePluginPanels?.(instance.pluginId, id);
    bumpRegistry();
    return null;
  },
  'ui.openPanel': ({ instance, params }) => {
    const id = strParam(params, 'id');
    const panel = instance.panels.get(id);
    if (!panel) throw new Error(`Plugin panel "${id}" is not registered`);
    if (params['hasParams'] === true || params['params'] !== undefined) {
      const panelPort = instance.panelFrames.get(id)?.portBinding;
      if (panelPort) void invokePortCallback(panelPort, 'ui.panelParams', id, { params: params['params'] }).catch(() => {});
      else instance.pendingPanelParams.set(id, { params: params['params'] });
    }
    if (sessionShellStore().mainView !== 'chat') sessionShellStore().mainView = 'chat';
    hostState.delegates.openPluginPanel?.(panel);
    return null;
  },
  'ui.closePanel': ({ instance, params }) => {
    const id = optTrimmed(params, 'id');
    if (id !== undefined) {
      removeKeepAlivePluginPanel(`${instance.pluginId}:${id}`);
      hostState.delegates.closePluginPanels?.(instance.pluginId, id);
    } else {
      for (const pid of instance.panels.keys()) removeKeepAlivePluginPanel(`${instance.pluginId}:${pid}`);
      hostState.delegates.closePluginPanels?.(instance.pluginId);
    }
    return null;
  },
  'ui.openBrowser': async ({ instance, method, params, rpcSignal }) => {
    const pluginId = instance.pluginId;
    const url = strParam(params, 'url').trim();
    if (!url || /[\u0000-\u001F\u007F\\]/.test(url)) throw new Error('ui.openBrowser requires a valid http(s) URL');
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error('ui.openBrowser requires a valid http(s) URL');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('ui.openBrowser only permits http(s) URLs');
    if (parsed.username !== '' || parsed.password !== '') throw new Error('ui.openBrowser does not permit embedded URL credentials');
    assertPluginRuntimeUrlAllowed(instance, url, parsed, method, 'targets a protected host origin and cannot be opened by plugin');
    if (hostState.inFlightOpenBrowserPlugins.has(pluginId)) {
      const msg = `Another ctx.ui.openBrowser request is already in progress for plugin "${pluginId}"`;
      recordPluginDiagnostic(pluginId, 'permission-denied', msg, method);
      throw Object.assign(new Error(msg), { code: 'RATE_LIMITED' });
    }
    const nowMs = Date.now();
    const recentCalls = (hostState.openBrowserTimestampsByPlugin.get(pluginId) ?? []).filter(
      (ts) => nowMs - ts < PLUGIN_OPEN_BROWSER_RATE_WINDOW_MS,
    );
    if (recentCalls.length >= MAX_PLUGIN_OPEN_BROWSER_CALLS_PER_WINDOW) {
      hostState.openBrowserTimestampsByPlugin.set(pluginId, recentCalls);
      const msg = `Plugin "${pluginId}" exceeded ctx.ui.openBrowser rate limit (max ${MAX_PLUGIN_OPEN_BROWSER_CALLS_PER_WINDOW} calls per ${Math.round(PLUGIN_OPEN_BROWSER_RATE_WINDOW_MS / 1000)}s)`;
      recordPluginDiagnostic(pluginId, 'permission-denied', msg, method);
      throw Object.assign(new Error(msg), { code: 'RATE_LIMITED' });
    }
    recentCalls.push(nowMs);
    hostState.openBrowserTimestampsByPlugin.set(pluginId, recentCalls);

    const tabKey = optTrimmed(params, 'tabKey')?.slice(0, 128);
    const pluginTabKey = tabKey !== undefined ? `${pluginId}:${tabKey}` : undefined;
    const title = optTrimmed(params, 'title')?.slice(0, 512);
    const activate = params['activate'] !== false;
    const explicitMute = params['muted'] === true;

    hostState.inFlightOpenBrowserPlugins.add(pluginId);
    try {
      const tabInspection = hostState.delegates.countPluginBrowserTabs?.(pluginId);
      const isReusingExistingTab = Boolean(pluginTabKey !== undefined && tabInspection?.hasTabKey(pluginTabKey));
      if (!isReusingExistingTab && (tabInspection?.count ?? 0) >= MAX_PLUGIN_BROWSER_TABS) {
        const msg = `Plugin "${pluginId}" already has ${MAX_PLUGIN_BROWSER_TABS} open built-in browser tabs; pass a stable "tabKey" to reuse an existing tab or close unused tabs first`;
        recordPluginDiagnostic(pluginId, 'permission-denied', msg, method);
        throw Object.assign(new Error(msg), { code: 'TAB_LIMIT_EXCEEDED' });
      }
      const resolvedMuted = !activate || !isReusingExistingTab ? true : explicitMute ? true : undefined;
      assertNotAborted(rpcSignal);
      if (hostState.delegates.openBrowser) {
        const outcome = await hostState.delegates.openBrowser({
          url,
          pluginId,
          ...(tabKey !== undefined ? { tabKey, pluginTabKey } : {}),
          ...(title !== undefined ? { title } : {}),
          activate,
          ...(resolvedMuted !== undefined ? { muted: resolvedMuted } : {}),
        });
        assertNotAborted(rpcSignal);
        if (outcome?.fallbackExternal !== true) return null;
      }
      await openExternalHttpUrl(url);
      return null;
    } finally {
      hostState.inFlightOpenBrowserPlugins.delete(pluginId);
    }
  },
  'ui.setViewTitle': ({ instance, params }) => {
    const id = optTrimmed(params, 'id');
    if (!id) return null;
    const viewKind = params['viewKind'];
    const titleSpec = parsePluginTitleSpec(params['title']);
    const updateMap = <T extends { title: string }>(
      map: Map<string, T>,
      specs: Map<string, PluginTitleSpec | undefined>,
      kind: 'pages' | 'panels' | 'sessionCards' | 'marketplaces',
    ) => {
      const cur = map.get(id);
      if (!cur) return false;
      specs.set(id, titleSpec);
      const title = resolveEffectiveContributionTitle(instance, kind, id, titleSpec);
      if (cur.title === title) return false;
      map.set(id, { ...cur, title });
      return true;
    };
    if (viewKind === 'panel') {
      if (updateMap(instance.panels, instance.panelTitleSpecs, 'panels')) bumpRegistry();
      return null;
    }
    if (viewKind === 'sessionCard') {
      if (updateMap(instance.sessionCards, instance.sessionCardTitleSpecs, 'sessionCards')) bumpRegistry();
      return null;
    }
    if (viewKind === 'marketplacePage') {
      if (updateMap(instance.marketplacePages, instance.marketplaceTitleSpecs, 'marketplaces')) bumpRegistry();
      return null;
    }
    let mutated = updateMap(instance.pages, instance.pageTitleSpecs, 'pages');
    const pageTitle = instance.pages.get(id)?.title;
    if (pageTitle !== undefined) {
      for (const [mpId, mp] of instance.marketplacePages) {
        if (mp.targetViewId === id && mp.title !== pageTitle) {
          instance.marketplacePages.set(mpId, { ...mp, title: pageTitle });
          mutated = true;
        }
      }
    }
    if (mutated) bumpRegistry();
    return null;
  },
  'ui.registerSessionCard': ({ instance, binding, params }) => {
    if (instance.disabledCapabilities.has('sessionCards')) return null;
    const id = reqTrimmed(params, 'id', 'ui.registerSessionCard requires id');
    const existing = instance.sessionCards.get(id);
    const titleSpec = params['title'] !== undefined ? parsePluginTitleSpec(params['title']) : instance.sessionCardTitleSpecs.get(id);
    instance.sessionCardTitleSpecs.set(id, titleSpec);
    const title = resolveEffectiveContributionTitle(instance, 'sessionCards', id, titleSpec, existing?.title ?? id);
    const headerActions = Array.isArray(params['actions']) ? parseSessionCardHeaderActions(instance, params['actions']) : undefined;
    if (headerActions !== undefined) instance.sessionCardActionPorts.set(id, binding);
    instance.sessionCards.set(
      id,
      makeSessionCardEntry(instance, {
        id,
        title,
        order: typeof params['order'] === 'number' && Number.isFinite(params['order']) ? params['order'] : existing?.order,
        collapsed: typeof params['collapsed'] === 'boolean' ? params['collapsed'] : existing?.collapsed,
        url: typeof params['url'] === 'string' ? params['url'] : undefined,
        html: typeof params['html'] === 'string' ? params['html'] : undefined,
        hasMount: params['hasMount'] === true ? true : existing?.hasMount,
        headerActions,
        prev: existing,
      }),
    );
    bumpRegistry();
    return null;
  },
  'ui.setSessionCardActions': ({ instance, binding, params }) => {
    if (instance.disabledCapabilities.has('sessionCards')) return null;
    const id = strParam(params, 'id').trim();
    const existing = instance.sessionCards.get(id);
    if (!existing) return null;
    instance.sessionCardActionPorts.set(id, binding);
    instance.sessionCards.set(id, { ...existing, headerActions: parseSessionCardHeaderActions(instance, params['actions']) });
    bumpRegistry();
    return null;
  },
  'ui.setSessionCardSummary': ({ instance, params }) => {
    if (instance.disabledCapabilities.has('sessionCards')) return null;
    const id = strParam(params, 'id').trim();
    const existing = instance.sessionCards.get(id);
    if (!existing) return null;
    const rawTone = params['tone'];
    const summaryTone: PluginSessionCardTone | undefined =
      rawTone === 'neutral' || rawTone === 'info' || rawTone === 'success' || rawTone === 'warning' || rawTone === 'danger'
        ? rawTone
        : undefined;
    instance.sessionCards.set(id, { ...existing, summaryText: strParam(params, 'text').trim(), summaryTone });
    bumpRegistry();
    return null;
  },
  'ui.reportSessionCardHeight': ({ instance, params }) => {
    if (instance.disabledCapabilities.has('sessionCards')) return null;
    const id = strParam(params, 'id').trim();
    const existing = instance.sessionCards.get(id);
    if (!existing) return null;
    const rawHeight = typeof params['height'] === 'number' && Number.isFinite(params['height']) ? params['height'] : 0;
    const rawContentHeight =
      typeof params['contentHeight'] === 'number' && Number.isFinite(params['contentHeight']) ? params['contentHeight'] : rawHeight;
    const clampedHeight = Math.max(0, Math.min(SESSION_CARD_MAX_HEIGHT, Math.ceil(rawHeight)));
    const contentHeight = Math.max(0, Math.ceil(rawContentHeight));
    if (existing.frameHeight !== clampedHeight || existing.contentHeight !== contentHeight) {
      instance.sessionCards.set(id, { ...existing, frameHeight: clampedHeight, contentHeight });
      bumpRegistry();
    }
    return null;
  },
  'ui.unregisterSessionCard': ({ instance, params }) => {
    const id = strParam(params, 'id');
    teardownPluginSessionCardFrame(`${instance.pluginId}:${id}`);
    instance.sessionCardActionPorts.delete(id);
    instance.sessionCardTitleSpecs.delete(id);
    instance.sessionCards.delete(id);
    bumpRegistry();
    return null;
  },
  'plugins.list': async ({ instance, method }) => {
    assertScopePermission(instance, 'plugins:manage', method);
    return (await loadInstalledPluginsForManage(getClientApi())).map(sanitizeInstalledPluginEntry);
  },
  'plugins.subscribeChanges': ({ instance }) => {
    assertScopePermission(instance, 'plugins:manage', 'plugins.onChange');
    instance.pluginsSubscribed = true;
    return null;
  },
  'plugins.unsubscribeChanges': ({ instance }) => {
    instance.pluginsSubscribed = false;
    return null;
  },
  'plugins.install': async ({ instance, method, params }) => {
    assertScopePermission(instance, 'plugins:manage', method);
    const source = reqTrimmed(params, 'source', 'plugins.install requires a non-empty source');
    const api = getClientApi();
    const { state: shelfState } = usePlugins();
    const preview = await api.previewPlugin({ source, locale: hostState.currentLocale.value });
    const currentInstalled = await loadInstalledPluginsForManage(api);
    const targetId = preview.target?.id ?? '';
    const existing = targetId ? currentInstalled.find((c) => c.id === targetId) : undefined;
    const targetDisplayName =
      preview.target?.displayName || preview.ui?.displayName || existing?.displayName || targetId || source;
    const targetVersion = preview.target?.version;
    const trustLevel: AppPluginTrustLevel = preview.trustLevel ?? preview.ui?.trustLevel ?? 'sandbox';
    const alreadyTrustedLocal = existing?.uiGovernance?.localProcessTrusted === true;
    const requireLocalProcessConfirm = trustLevel === 'local-process' && !alreadyTrustedLocal;
    const permissionsToConfirm = existing
      ? computeDeltaUiPermissions(preview.ui?.permissions, existing.uiGovernance?.grantedPermissions)
      : computeMandatoryUiPermissions(preview.ui?.permissions);
    const extra = extractExtraCapabilitiesFromPreview(preview, existing);
    const hasAddedExtraAccess =
      extra?.hasBackend === true || (extra?.hookCount ?? 0) > 0 || (extra?.remoteMcpNames?.length ?? 0) > 0;
    const hasLocalDivergence =
      existing !== undefined && (existing.locallyModified === true || isPluginVersionAhead(existing.version, targetVersion));
    const canSilentSmoothUpgrade =
      existing !== undefined &&
      !hasDeclaredPluginUiPermissions(permissionsToConfirm) &&
      !requireLocalProcessConfirm &&
      !hasAddedExtraAccess &&
      !hasLocalDivergence;

    const decision = canSilentSmoothUpgrade
      ? { approved: true, trustLocalProcess: alreadyTrustedLocal }
      : await promptPluginInstallConfirmation(instance, {
          targetPluginId: targetId || source,
          targetDisplayName,
          targetVersion,
          targetDescription: preview.target?.description,
          source,
          previousVersion: existing?.version,
          iconUrl: preview.target?.icon ?? preview.ui?.icon ?? existing?.icon ?? existing?.ui?.icon,
          kind: existing ? 'plugin-upgrade' : 'plugin-install',
          permissions: permissionsToConfirm,
          ui: existing ? undefined : preview.ui,
          extra,
          trustLevel,
          requireLocalProcessConfirm,
          overwriteLocalChanges: hasLocalDivergence,
        });

    if (!decision.approved || (requireLocalProcessConfirm && !decision.trustLocalProcess)) return { installed: false };

    const installed = await api.installPlugin(
      {
        source,
        grantPermissions: true,
        trustLocalProcess: trustLevel === 'local-process' ? alreadyTrustedLocal || decision.trustLocalProcess : false,
      },
      { overwrite: true },
    );
    upsertShelfInstalledSummary(installed);
    if (shelfState.uiPluginsEnabled) hostLifecycleHooks.syncWithShelf(installed.id);
    emitPluginsListChanged();
    return { installed: true, pluginId: installed.id };
  },
  'plugins.reload': async ({ instance, binding, method, params, rpcId }) => {
    const api = getClientApi();
    const rawTargetId = strParam(params, 'pluginId').trim();
    const isSelfReload = rawTargetId.length === 0 || rawTargetId.toLowerCase() === instance.pluginId.trim().toLowerCase();
    if (!isSelfReload) assertScopePermission(instance, 'plugins:manage', method);
    const targetId = isSelfReload ? instance.pluginId : rawTargetId;
    if (!targetId) throw new Error('plugins.reload requires a non-empty pluginId');
    const currentInstalled = await loadInstalledPluginsForManage(api);
    const target = currentInstalled.find((c) => c.id === targetId);
    if (!target) throw new Error(`Plugin "${targetId}" is not installed`);
    if (!target.enabled) throw new Error(`Plugin "${targetId}" is disabled and cannot be reloaded`);
    let nextSummary = target;
    if (target.source === 'local-path' && target.originalSource) {
      nextSummary = await api.installPlugin({ source: target.originalSource }, { overwrite: true });
    } else if (typeof api.reloadPlugin === 'function') {
      await api.reloadPlugin(targetId).catch(() => {});
      const refreshed = await loadInstalledPluginsForManage(api);
      nextSummary = refreshed.find((c) => c.id === targetId) ?? target;
    }
    upsertShelfInstalledSummary(nextSummary);
    delete hostState.pluginCrashErrors[targetId];
    const directInst = hostState.instances[targetId];
    if (directInst?.directPortAttached) {
      if (directInst.primaryPort !== null) {
        try {
          directInst.primaryPort.port.postMessage({
            type: 'callback.invoke',
            id: nextCallbackId(),
            kind: 'sandbox.dispose',
            targetId,
          });
        } catch {}
      }
    } else if (isSelfReload) {
      if (rpcId) binding.inFlightRpcs.delete(rpcId);
      const restorePortClose = deferPortClose(binding.port);
      try {
        hostLifecycleHooks.registerMetadata(nextSummary, { eagerBoot: true, preserveOpenViews: true });
      } finally {
        restorePortClose();
      }
    } else {
      hostLifecycleHooks.registerMetadata(nextSummary, { eagerBoot: true, preserveOpenViews: true });
    }
    emitPluginsListChanged();
    return null;
  },
  'plugins.openDetails': async ({ instance, method, params }) => {
    assertScopePermission(instance, 'plugins:manage', method);
    const targetId = reqTrimmed(params, 'pluginId', 'plugins.openDetails requires a non-empty pluginId');
    const currentInstalled = await loadInstalledPluginsForManage(getClientApi());
    if (!currentInstalled.some((c) => c.id === targetId)) throw new Error(`Plugin "${targetId}" is not installed`);
    requestPluginDetailsFocus(targetId);
    await hostState.delegates.openPluginDetails?.(targetId);
    return null;
  },
  'plugins.exportPackage': async ({ instance, method, params }) => {
    assertScopePermission(instance, 'plugins:manage', method);
    const targetId = reqTrimmed(params, 'pluginId', 'plugins.exportPackage requires a non-empty pluginId');
    const api = getClientApi();
    if (typeof api.exportPluginPackage !== 'function') throw new Error('Plugin package export is not supported by this host');
    const pkg = await api.exportPluginPackage(targetId);
    if (params['save'] === true) {
      const res = await performPluginSaveFile(instance, {
        fileName: pkg.fileName,
        bytes: base64ToUint8(pkg.zipBase64),
        mimeType: 'application/zip',
      });
      return { ...pkg, saved: res.saved };
    }
    return pkg;
  },
};

export async function triggerPluginSessionCardAction(pluginId: string, targetId: string): Promise<void> {
  const current = hostState.instances[pluginId];
  if (current?.disabledCapabilities.has('sessionCards')) return;
  for (const [cardId, card] of current?.sessionCards ?? []) {
    const matched = card.headerActions?.find((item) => item.targetId === targetId);
    if (!matched) continue;
    if (matched.disabled || matched.loading) return;
    const boundPort =
      current?.sessionCardActionPorts.get(cardId) ??
      current?.sessionCardFrames.get(cardId)?.portBinding ??
      current?.primaryPort;
    if (boundPort) {
      await invokePortCallback(boundPort, 'sessionCard.action', targetId, {}).catch(() => {});
      return;
    }
  }
  await hostLifecycleHooks.ensureSandboxBooted(pluginId);
  const instance = hostState.instances[pluginId];
  if (!instance || !instance.primaryPort || instance.disabledCapabilities.has('sessionCards')) return;
  await invokePortCallback(instance.primaryPort, 'sessionCard.action', targetId, {}).catch(() => {});
}

export async function triggerPluginSelectionAction(
  pluginId: string,
  actionId: string,
  payload: PluginSelectionActionPayload,
): Promise<boolean> {
  let instance = hostState.instances[pluginId];
  if (!instance) return false;
  if (instance.needsPermissionApproval && !instance.directPortAttached) {
    void hostState.delegates.openPluginDetails?.(pluginId);
    return false;
  }
  const booted = await hostLifecycleHooks.ensureSandboxBooted(pluginId);
  instance = hostState.instances[pluginId];
  if (!instance) return false;
  const fallbackTitle = instance.manifest.selectionActions?.find((a) => a.id === actionId)?.title ?? actionId;
  const actionTitle = resolveEffectiveContributionTitle(instance, 'selectionActions', actionId, undefined, fallbackTitle);
  if (!booted || !instance.primaryPort) {
    emitPluginToast(instance, {
      title: actionTitle,
      message: hostState.pluginCrashErrors[pluginId] || `Failed to activate plugin "${instance.displayName}"`,
      tone: 'danger',
      bypassRateLimit: true,
    });
    return false;
  }
  const ctxIds = resolveCurrentPluginWorkspaceAndSession();
  const sid = payload.sessionId?.trim() || ctxIds.sessionId;
  const wsId = payload.workspaceId?.trim() || ctxIds.workspaceId;
  const src = payload.source?.trim();
  const wirePayload: PluginSelectionActionPayload = {
    actionId,
    text: payload.text,
    markdown: payload.markdown,
    surface: payload.surface || 'chat',
    ...(src ? { source: src } : {}),
    ...(sid ? { sessionId: sid } : {}),
    ...(wsId ? { workspaceId: wsId } : {}),
  };
  try {
    await invokePortCallback(instance.primaryPort, 'selectionAction.run', actionId, { payload: wirePayload });
    return true;
  } catch (error) {
    emitPluginToast(instance, {
      title: actionTitle,
      message: error instanceof Error ? error.message : String(error),
      tone: 'danger',
      bypassRateLimit: true,
    });
    return false;
  }
}

function parseCommandToken(rawCmd: string): { explicitPluginId?: string; name: string; argsText: string } | null {
  const trimmed = rawCmd.trim();
  if (!trimmed.startsWith('/')) return null;
  const space = trimmed.indexOf(' ');
  const token = (space === -1 ? trimmed.slice(1) : trimmed.slice(1, space)).trim();
  const argsText = space === -1 ? '' : trimmed.slice(space + 1).trim();
  if (!token) return null;
  const colon = token.indexOf(':');
  return colon > 0 ? { explicitPluginId: token.slice(0, colon), name: token.slice(colon + 1), argsText } : { name: token, argsText };
}

export function findPluginSlashCommand(rawCmd: string): UiPluginCommandEntry | undefined {
  const parsed = parseCommandToken(rawCmd);
  if (!parsed || RESERVED_BUILTIN_SLASH_COMMANDS.has(parsed.name.toLowerCase())) return undefined;
  if (parsed.explicitPluginId !== undefined) {
    const inst = hostState.instances[parsed.explicitPluginId];
    return inst && hasScopePermission(inst.effectivePermissions, 'commands:register') ? inst.commands.get(parsed.name) : undefined;
  }
  for (const instance of Object.values(hostState.instances)) {
    if (!instance || !hasScopePermission(instance.effectivePermissions, 'commands:register')) continue;
    const found = instance.commands.get(parsed.name);
    if (found) return found;
  }
  return undefined;
}

export async function runPluginSlashCommand(rawCmd: string): Promise<boolean> {
  const parsed = parseCommandToken(rawCmd);
  if (!parsed || RESERVED_BUILTIN_SLASH_COMMANDS.has(parsed.name.toLowerCase())) return false;
  const entry = findPluginSlashCommand(rawCmd);
  if (!entry || !(await hostLifecycleHooks.ensureSandboxBooted(entry.pluginId))) return false;
  const instance = hostState.instances[entry.pluginId];
  const cmd = instance?.commands.get(entry.name);
  const binding = instance && cmd ? bindingForPort(instance, cmd.port) : null;
  if (!binding || !cmd) return false;
  await invokePortCallback(binding, 'command.run', entry.name, { argsText: parsed.argsText });
  return true;
}
