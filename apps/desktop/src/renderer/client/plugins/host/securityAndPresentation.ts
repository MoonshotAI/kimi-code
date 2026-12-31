import type {
  AppPluginDiagnosticLogKind,
  AppPluginPermissionScope,
  AppPluginSandboxPermission,
  AppPluginSummary,
  AppPluginUiGovernance,
  AppPluginUiManifest,
  AppPluginUiPermissions,
  GitStatusEntry,
  KimiWebApi,
} from '../../../core/api';
import {
  doesPluginHavePendingApproval,
  isOriginAllowedByPluginNetwork,
  isPluginLoopbackHostname,
  isSafePluginDataImageUri,
  isSafePluginSvgDataImageUri,
  isUrlAllowedByPluginNetwork,
  normalizePluginLocaleTag,
  normalizePluginOriginPattern,
  rankPluginLocaleEntries,
} from '../../../core/lib';
import type { ToastTone } from '../../../ui';
import { resolveBuiltinIconName } from '../../../ui/icons/icons';
import { getClientApi } from '../../client/api';
import { toast as showHostToast } from '../../client/toast';
import { usePlugins } from '../../composables/plugins/usePlugins';
import { useWorkspaceViews } from '../../composables/useWorkspaceViews';
import { approvalsStore } from '../../stores/approvals';
import { filesStore } from '../../stores/files';
import { modelsStore } from '../../stores/models';
import { sessionInfoStore } from '../../stores/sessionInfo';
import { sessionsStore } from '../../stores/sessions';
import { workspacesStore } from '../../stores/workspaces';
import {
  hostLifecycleHooks,
  hostState,
  recordPluginDiagnostic,
  SESSION_CARD_MAX_HEADER_ACTIONS,
  unwrapReactiveForClone,
  type PluginSandboxInstance,
  type PluginSessionCardHeaderActionItem,
  type PluginTitleSpec,
  type RedactedInstalledPluginEntry,
  type ResolvedPluginContributionIcon,
} from './stateAndTypes';

export const hasSandboxPermission = (
  perms: AppPluginUiPermissions | undefined,
  required: AppPluginSandboxPermission,
): boolean => perms?.sandbox?.includes(required) === true;

export const hasScopePermission = (
  perms: AppPluginUiPermissions | undefined,
  required: AppPluginPermissionScope,
): boolean => perms?.scopes?.includes(required) === true;

export function buildPluginIframeSandbox(
  perms: AppPluginUiPermissions | undefined,
  mode: 'host' | 'remoteUrl' = 'host',
): string {
  const tokens = mode === 'remoteUrl' ? ['allow-scripts', 'allow-same-origin', 'allow-forms'] : ['allow-scripts'];
  if (hasSandboxPermission(perms, 'downloads')) tokens.push('allow-downloads');
  return tokens.join(' ');
}

export function buildPluginIframeAllow(perms: AppPluginUiPermissions | undefined): string {
  const directives: string[] = [];
  if (hasSandboxPermission(perms, 'clipboardRead')) directives.push('clipboard-read');
  if (hasSandboxPermission(perms, 'clipboardWrite')) directives.push('clipboard-write');
  if (hasSandboxPermission(perms, 'media')) directives.push('microphone; camera');
  return directives.join('; ');
}

export function generateHandshakeNonce(): string {
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}_${Math.random().toString(36).slice(2)}`;
}

const isScopeDeclaredInManifest = (
  declared: AppPluginUiPermissions | undefined,
  required: AppPluginPermissionScope,
): boolean =>
  hasScopePermission(declared, required) ||
  ((required === 'workspace:read' || required === 'workspace:sessions') &&
    hasScopePermission(declared, 'workspace:all'));

function throwPermissionDenied(
  instance: PluginSandboxInstance,
  label: string,
  declared: boolean,
  noun: 'Scope' | 'Sandbox permission',
  field: 'scopes' | 'sandbox',
  method?: string,
): never {
  const logKind: AppPluginDiagnosticLogKind = declared ? 'permission-unapproved' : 'permission-undeclared';
  const diagMessage = declared
    ? `${noun} "${label}" is declared in kimi.plugin.json but not yet approved by the user in plugin settings`
    : `${noun} "${label}" is missing from kimi.plugin.json permissions.${field}`;
  recordPluginDiagnostic(instance.pluginId, 'permission-denied', diagMessage, method, logKind);
  throw Object.assign(
    new Error(`Plugin "${instance.pluginId}" lacks ${noun === 'Scope' ? 'permission scope' : 'sandbox permission'} "${label}"`),
    { code: 'PERMISSION_DENIED' },
  );
}

export function assertScopePermission(
  instance: PluginSandboxInstance,
  required: AppPluginPermissionScope,
  method?: string,
): void {
  if (!hasScopePermission(instance.effectivePermissions, required)) {
    throwPermissionDenied(instance, required, isScopeDeclaredInManifest(instance.declaredPermissions, required), 'Scope', 'scopes', method);
  }
}

export function assertAnyScopePermission(
  instance: PluginSandboxInstance,
  candidates: readonly AppPluginPermissionScope[],
  method?: string,
): void {
  for (const scope of candidates) {
    if (hasScopePermission(instance.effectivePermissions, scope)) return;
  }
  const declaredMatch = candidates.find((scope) => isScopeDeclaredInManifest(instance.declaredPermissions, scope));
  throwPermissionDenied(instance, declaredMatch ?? candidates[0] ?? 'workspace:read', declaredMatch !== undefined, 'Scope', 'scopes', method);
}

export function assertSandboxPermission(
  instance: PluginSandboxInstance,
  required: AppPluginSandboxPermission,
  method?: string,
): void {
  if (!hasSandboxPermission(instance.effectivePermissions, required)) {
    throwPermissionDenied(instance, required, hasSandboxPermission(instance.declaredPermissions, required), 'Sandbox permission', 'sandbox', method);
  }
}

const effectiveHttpPort = (url: URL): string => (url.port !== '' ? url.port : url.protocol === 'https:' ? '443' : '80');

function collectProtectedHostUrls(): URL[] {
  const out: URL[] = [];
  if (typeof window !== 'undefined' && window.location?.href) {
    try {
      const winUrl = new URL(window.location.href);
      if (winUrl.protocol === 'http:' || winUrl.protocol === 'https:' || winUrl.port !== '') out.push(winUrl);
    } catch {}
  }
  try {
    const probe = getClientApi().getPluginAssetUrl('probe', 'probe');
    if (typeof probe === 'string' && probe.length > 0) {
      const base =
        typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
          ? window.location.origin
          : undefined;
      const apiUrl = probe.includes('://') ? new URL(probe) : base !== undefined ? new URL(probe, base) : null;
      if (apiUrl !== null && (apiUrl.protocol === 'http:' || apiUrl.protocol === 'https:')) out.push(apiUrl);
    }
  } catch {}
  return out;
}

const PROTECTED_HOST_LOOPBACK_PORTS: ReadonlySet<string> = new Set(['10086']);

export function targetsProtectedHostOrLoopbackAlias(parsed: URL): boolean {
  const hostOrigin =
    typeof window !== 'undefined' && window.location?.origin ? window.location.origin.toLowerCase() : null;
  if (hostOrigin !== null && parsed.origin.toLowerCase() === hostOrigin) return true;
  const candidateIsLoopback = isPluginLoopbackHostname(parsed.hostname);
  const candidatePort = effectiveHttpPort(parsed);
  if (candidateIsLoopback && PROTECTED_HOST_LOOPBACK_PORTS.has(candidatePort)) return true;
  for (const protectedUrl of collectProtectedHostUrls()) {
    if (parsed.origin.toLowerCase() === protectedUrl.origin.toLowerCase()) return true;
    if (candidateIsLoopback && candidatePort === effectiveHttpPort(protectedUrl)) return true;
  }
  return false;
}

function throwNetworkDenied(pluginId: string, message: string, method: string): never {
  recordPluginDiagnostic(pluginId, 'network-denied', message, method);
  throw Object.assign(new Error(message), { code: 'NETWORK_ORIGIN_DENIED' });
}

export function assertPluginRuntimeUrlAllowed(
  instance: PluginSandboxInstance,
  url: string,
  parsed: URL,
  method: string,
  protectedLabel: string,
): void {
  if (targetsProtectedHostOrLoopbackAlias(parsed)) {
    throwNetworkDenied(instance.pluginId, `URL "${url}" ${protectedLabel} "${instance.pluginId}"`, method);
  }
  if (!isUrlAllowedByPluginNetwork(url, instance.effectivePermissions.network)) {
    throwNetworkDenied(instance.pluginId, `URL "${url}" is not permitted by plugin "${instance.pluginId}" network permissions`, method);
  }
}

const FORBIDDEN_RELATIVE_URL_CHARS = /[\u0000-\u001F\u007F\\?#]/;
const FORBIDDEN_ASSET_TOP_DIRS = new Set([
  'backend', 'mcp', 'mcp-server', 'mcp-servers', 'mcp_servers', 'server', 'hooks',
]);

export function resolveHostAssetUrl(assetToken: string, relPath: string): string {
  try {
    return getClientApi().getPluginAssetUrl(assetToken, relPath);
  } catch {
    return `/api/v1/plugin-assets/${encodeURIComponent(assetToken)}/${relPath.replace(/^\/+/, '')}`;
  }
}

export function resolvePluginViewUrl(input: {
  pluginId: string;
  effectivePermissions: AppPluginUiPermissions;
  rawUrl: string | undefined;
  assetToken: string | undefined;
  bootNonce?: number;
}): { resolvedUrl?: string; isLocalAsset: boolean } {
  const { pluginId, effectivePermissions, rawUrl, assetToken, bootNonce } = input;
  if (rawUrl === undefined || rawUrl === '') return { resolvedUrl: undefined, isLocalAsset: false };
  if (/[\u0000-\u001F\u007F]/.test(rawUrl) || rawUrl !== rawUrl.trim()) {
    throw new Error(`Invalid view URL "${rawUrl}"`);
  }
  if (!rawUrl.includes('://')) {
    if (rawUrl.startsWith('/') || FORBIDDEN_RELATIVE_URL_CHARS.test(rawUrl)) {
      throw new Error(`Invalid relative plugin view URL "${rawUrl}"`);
    }
    const stripped = rawUrl.startsWith('./') ? rawUrl.slice(2) : rawUrl;
    if (stripped.length === 0 || stripped.includes('//')) {
      throw new Error(`Invalid relative plugin view URL "${rawUrl}"`);
    }
    const segments = stripped.split('/');
    for (const seg of segments) {
      if (seg.length === 0 || seg === '.' || seg === '..' || seg.startsWith('.')) {
        throw new Error(`Invalid relative plugin view URL "${rawUrl}"`);
      }
    }
    const first = segments[0]!.toLowerCase();
    if (first === 'kimi.plugin.json' || FORBIDDEN_ASSET_TOP_DIRS.has(first)) {
      throw new Error(`Restricted plugin view URL "${rawUrl}"`);
    }
    if (!assetToken) return { resolvedUrl: undefined, isLocalAsset: true };
    const baseAssetUrl = getClientApi().getPluginAssetUrl(
      assetToken,
      `${encodeURIComponent(pluginId)}/${segments.join('/')}`,
    );
    return {
      resolvedUrl: bootNonce !== undefined ? `${baseAssetUrl}${baseAssetUrl.includes('?') ? '&' : '?'}v=${bootNonce}` : baseAssetUrl,
      isLocalAsset: true,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid external view URL "${rawUrl}"`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`External plugin view URL must use http(s): "${rawUrl}"`);
  }
  if (targetsProtectedHostOrLoopbackAlias(parsed)) {
    throw new Error('Plugin remote view URL cannot target the host origin');
  }
  if (!isUrlAllowedByPluginNetwork(rawUrl, effectivePermissions.network ?? [])) {
    throwNetworkDenied(pluginId, `URL "${rawUrl}" is not permitted by plugin "${pluginId}" network permissions`, 'ui.resolveViewUrl');
  }
  return { resolvedUrl: rawUrl, isLocalAsset: false };
}

const SUPPORTED_PLUGIN_LOCAL_ICON_EXT_RE = /\.(?:svg|png|jpe?g|webp|gif|ico|avif)$/i;

export function resolvePluginContributionIcon(input: {
  pluginId: string;
  rawIcon?: string;
  fallbackPluginIcon?: string;
  assetToken?: string;
  bootNonce?: number;
  effectivePermissions?: AppPluginUiPermissions;
}): ResolvedPluginContributionIcon {
  const explicit = typeof input.rawIcon === 'string' ? input.rawIcon.trim() : '';
  const fallback = typeof input.fallbackPluginIcon === 'string' ? input.fallbackPluginIcon.trim() : '';
  const candidate = explicit || fallback;
  if (!candidate) return { icon: undefined, iconName: 'plugin' };
  const resolvedBuiltin = resolveBuiltinIconName(candidate);
  if (resolvedBuiltin !== null) return { icon: candidate, iconName: resolvedBuiltin };
  if (candidate.startsWith('data:')) {
    return isSafePluginDataImageUri(candidate)
      ? { icon: candidate, iconName: 'plugin', iconUrl: candidate }
      : { icon: undefined, iconName: 'plugin' };
  }
  if (candidate.startsWith('./')) {
    if (!SUPPORTED_PLUGIN_LOCAL_ICON_EXT_RE.test(candidate)) return { icon: undefined, iconName: 'plugin' };
    try {
      const resolved = resolvePluginViewUrl({
        pluginId: input.pluginId,
        effectivePermissions: input.effectivePermissions ?? {},
        rawUrl: candidate,
        assetToken: input.assetToken,
        bootNonce: input.bootNonce,
      });
      if (resolved.isLocalAsset && resolved.resolvedUrl) {
        return { icon: resolved.resolvedUrl, iconName: 'plugin', iconUrl: resolved.resolvedUrl };
      }
    } catch {}
    return { icon: undefined, iconName: 'plugin' };
  }
  if (candidate.startsWith('https://')) {
    try {
      const parsed = new URL(candidate);
      if (
        parsed.protocol === 'https:' &&
        !targetsProtectedHostOrLoopbackAlias(parsed) &&
        isUrlAllowedByPluginNetwork(candidate, input.effectivePermissions?.network ?? [])
      ) {
        return { icon: candidate, iconName: 'plugin', iconUrl: candidate };
      }
    } catch {}
    return { icon: undefined, iconName: 'plugin' };
  }
  if (/^[A-Za-z0-9_-]{1,64}$/.test(candidate)) return { icon: candidate, iconName: 'plugin' };
  return { icon: undefined, iconName: 'plugin' };
}

export function parseSessionCardHeaderActions(
  instance: PluginSandboxInstance,
  rawActions: unknown,
): PluginSessionCardHeaderActionItem[] {
  if (!Array.isArray(rawActions)) return [];
  const items: PluginSessionCardHeaderActionItem[] = [];
  const seenIds = new Set<string>();
  for (let index = 0; index < rawActions.length; index += 1) {
    const raw: unknown = rawActions[index];
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    const id = typeof obj['id'] === 'string' && obj['id'].trim() ? obj['id'].trim() : `header_action_${index}`;
    const title = typeof obj['title'] === 'string' ? obj['title'].trim() : '';
    const rawIcon = typeof obj['icon'] === 'string' ? obj['icon'].trim() : '';
    const targetId = typeof obj['targetId'] === 'string' ? obj['targetId'].trim() : '';
    if (!title || !rawIcon || !targetId || seenIds.has(id)) continue;
    const iconName = resolveBuiltinIconName(rawIcon) ?? undefined;
    const iconUrl =
      iconName === undefined &&
      ((rawIcon.startsWith('./') && /\.svg$/i.test(rawIcon)) || isSafePluginSvgDataImageUri(rawIcon))
        ? resolvePluginContributionIcon({
            pluginId: instance.pluginId,
            rawIcon,
            assetToken: instance.assetToken,
            bootNonce: instance.bootNonce,
            effectivePermissions: instance.effectivePermissions,
          }).iconUrl
        : undefined;
    if (!iconName && !iconUrl) continue;
    seenIds.add(id);
    items.push({
      id,
      title,
      targetId,
      ...(iconName !== undefined ? { iconName } : {}),
      ...(iconUrl !== undefined ? { iconUrl } : {}),
      ...(obj['disabled'] === true ? { disabled: true } : {}),
      ...(obj['loading'] === true ? { loading: true } : {}),
    });
    if (items.length >= SESSION_CARD_MAX_HEADER_ACTIONS) break;
  }
  return items;
}

export const effectivePermissionsFor = (summary: AppPluginSummary): AppPluginUiPermissions =>
  summary.uiGovernance !== undefined ? summary.uiGovernance.effectivePermissions : {};

export const declaredPermissionsFor = (summary: AppPluginSummary): AppPluginUiPermissions =>
  summary.uiGovernance?.declaredPermissions ?? summary.ui?.permissions ?? {};

export const doesPluginNeedPermissionApproval = (summary: AppPluginSummary): boolean =>
  doesPluginHavePendingApproval(summary);

export function isPluginEnabledInActiveWorkspace(summary: AppPluginSummary): boolean {
  const gov = summary.uiGovernance;
  if (!gov || gov.scopeMode !== 'workspace') return true;
  const activeWsId = useWorkspaceViews().activeWorkspaceId.value ?? workspacesStore().storedActiveWorkspaceId ?? '';
  return Boolean(activeWsId) && gov.enabledWorkspaceIds.includes(activeWsId);
}

export const isPluginEligibleForActivation = (summary: AppPluginSummary): boolean =>
  summary.enabled &&
  summary.state === 'ok' &&
  summary.ui !== undefined &&
  summary.engineCompatible !== false &&
  isPluginEnabledInActiveWorkspace(summary);

export const hasDeclaredActivationEvent = (
  manifest: AppPluginUiManifest,
  pred: (ev: string) => boolean,
): boolean =>
  Boolean(
    manifest.main &&
      Array.isArray(manifest.activationEvents) &&
      manifest.activationEvents.some((raw) => typeof raw === 'string' && pred(raw.trim())),
  );

export function matchesToolCallActivationEvent(event: string, toolName?: string): boolean {
  if (event === 'onToolCall' || event === 'onToolCall:*') return true;
  if (!event.startsWith('onToolCall:')) return false;
  const target = event.slice('onToolCall:'.length).trim();
  return Boolean(target && typeof toolName === 'string' && toolName.trim() === target);
}

function hasPendingMatchingToolApproval(manifest: AppPluginUiManifest): boolean {
  if (!hasDeclaredActivationEvent(manifest, (ev) => ev === 'onToolCall' || ev.startsWith('onToolCall:'))) return false;
  for (const list of Object.values(approvalsStore().approvalsBySession)) {
    for (const a of list ?? []) {
      if (hasDeclaredActivationEvent(manifest, (ev) => matchesToolCallActivationEvent(ev, a.toolName))) return true;
    }
  }
  return false;
}

export function shouldEagerBootInstance(instance: PluginSandboxInstance): boolean {
  const perms = instance.effectivePermissions;
  const hasBackgroundScope =
    hasScopePermission(perms, 'commands:register') ||
    hasScopePermission(perms, 'mentions:register') ||
    hasScopePermission(perms, 'tools:register') ||
    hasScopePermission(perms, 'hooks:register') ||
    hasScopePermission(perms, 'providers:register');
  const hasMarketplace =
    Boolean(instance.manifest.main) &&
    (instance.manifest.marketplaces?.length ?? 0) > 0 &&
    !instance.disabledCapabilities.has('marketplaces') &&
    hasScopePermission(perms, 'plugins:manage');
  return (
    hasBackgroundScope ||
    hasMarketplace ||
    hasDeclaredActivationEvent(instance.manifest, (ev) => ev === 'onStartup') ||
    (Boolean(sessionsStore().activeSessionId) && hasDeclaredActivationEvent(instance.manifest, (ev) => ev === 'onSessionOpen')) ||
    hasPendingMatchingToolApproval(instance.manifest)
  );
}

export function hasPendingToolCallActivationPlugins(): boolean {
  if (hostState.registryVersion.value < 0) return false;
  for (const inst of Object.values(hostState.instances)) {
    if (
      inst &&
      !inst.needsPermissionApproval &&
      !inst.booted &&
      hasDeclaredActivationEvent(inst.manifest, (ev) => ev === 'onToolCall' || ev.startsWith('onToolCall:'))
    ) {
      return true;
    }
  }
  return false;
}

export function activatePluginsForSessionOpen(): void {
  for (const inst of Object.values(hostState.instances)) {
    if (inst && !inst.needsPermissionApproval && !inst.booted && hasDeclaredActivationEvent(inst.manifest, (ev) => ev === 'onSessionOpen')) {
      void hostLifecycleHooks.ensureSandboxBooted(inst.pluginId);
    }
  }
}

export function activatePluginsForToolCall(toolName?: string): void {
  for (const inst of Object.values(hostState.instances)) {
    if (
      inst &&
      !inst.needsPermissionApproval &&
      !inst.booted &&
      hasDeclaredActivationEvent(inst.manifest, (ev) => matchesToolCallActivationEvent(ev, toolName))
    ) {
      void hostLifecycleHooks.ensureSandboxBooted(inst.pluginId);
    }
  }
}

export function activateSessionHookAndToolPlugins(): void {
  for (const inst of Object.values(hostState.instances)) {
    if (inst && !inst.needsPermissionApproval && shouldEagerBootInstance(inst)) {
      void hostLifecycleHooks.ensureSandboxBooted(inst.pluginId);
    }
  }
}

export function detectDefaultHostEnvironment(): {
  hostKind: 'desktop' | 'web';
  uriScheme: 'kimi-code' | 'kimi-code-canary';
} {
  if (typeof window === 'undefined') return { hostKind: 'desktop', uriScheme: 'kimi-code' };
  const desktop = (window as { kimiDesktop?: { isCanary?: boolean; channel?: string; uriScheme?: string } }).kimiDesktop;
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const isCanary =
    desktop?.uriScheme === 'kimi-code-canary' ||
    desktop?.isCanary === true ||
    desktop?.channel === 'canary' ||
    /KimiCodeCanary|kimi-code-canary/i.test(ua);
  return { hostKind: desktop !== undefined ? 'desktop' : 'web', uriScheme: isCanary ? 'kimi-code-canary' : 'kimi-code' };
}

export function parsePluginTitleSpec(raw: unknown): PluginTitleSpec | undefined {
  if (typeof raw === 'string') return raw.trim() ? raw : undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string' && v.trim()) out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function extractTitleOverride(section: unknown, id: string): string | undefined {
  if (!section || typeof section !== 'object' || Array.isArray(section) || !Object.hasOwn(section, id)) return undefined;
  const val = (section as Record<string, unknown>)[id];
  if (typeof val === 'string' && val.trim()) return val.trim();
  const nested = val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>)['title'] : undefined;
  return typeof nested === 'string' && nested.trim() ? nested.trim() : undefined;
}

export function resolveEffectiveContributionTitle(
  instance: PluginSandboxInstance,
  kind: 'pages' | 'panels' | 'sessionCards' | 'selectionActions' | 'marketplaces',
  id: string,
  titleSpec: PluginTitleSpec | undefined,
  fallback?: string,
): string {
  if (typeof titleSpec === 'string') return titleSpec;
  const locale = hostState.currentLocale.value;
  if (titleSpec !== undefined) {
    const entries = Object.entries(titleSpec).map(([k, v]) => [normalizePluginLocaleTag(k), v] as const);
    const mapped =
      rankPluginLocaleEntries(entries, locale)[0] ??
      entries.find(([k]) => k === 'en' || k === 'en-us')?.[1] ??
      entries.find(([k]) => k.split('-')[0] === 'en')?.[1] ??
      entries[0]?.[1];
    if (mapped !== undefined) return mapped;
  }
  if (instance.interfaceLocales) {
    const entries = Object.entries(instance.interfaceLocales)
      .filter(([, d]) => typeof d === 'object' && d !== null && !Array.isArray(d))
      .map(([k, d]) => [normalizePluginLocaleTag(k), d] as const);
    for (const dict of rankPluginLocaleEntries(entries, locale)) {
      const uiObj = dict['ui'];
      const hit =
        extractTitleOverride(dict[kind], id) ??
        (uiObj && typeof uiObj === 'object' && !Array.isArray(uiObj)
          ? extractTitleOverride((uiObj as Record<string, unknown>)[kind], id)
          : undefined);
      if (hit !== undefined) return hit;
    }
  }
  const matched = (instance.manifest[kind] as ReadonlyArray<{ id: string; title: string }> | undefined)?.find((it) => it.id === id);
  return matched && matched.title.trim() ? matched.title : (fallback ?? id);
}

export function refreshReactiveContributionTitles(instance: PluginSandboxInstance): boolean {
  let changed = false;
  const syncMap = <T extends { title: string }>(
    map: Map<string, T>,
    specs: Map<string, PluginTitleSpec | undefined>,
    kind: 'pages' | 'panels' | 'sessionCards' | 'marketplaces',
  ) => {
    for (const [id, entry] of map) {
      const spec = specs.get(id);
      if (typeof spec === 'string') continue;
      const nextTitle = resolveEffectiveContributionTitle(instance, kind, id, spec);
      if (entry.title !== nextTitle) {
        map.set(id, { ...entry, title: nextTitle });
        changed = true;
      }
    }
  };
  syncMap(instance.pages, instance.pageTitleSpecs, 'pages');
  syncMap(instance.panels, instance.panelTitleSpecs, 'panels');
  syncMap(instance.sessionCards, instance.sessionCardTitleSpecs, 'sessionCards');
  syncMap(instance.marketplacePages, instance.marketplaceTitleSpecs, 'marketplaces');
  return changed;
}

const UNSAFE_TOOL_TEMPLATE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function renderHostToolTitleTemplate(template: string, args: Readonly<Record<string, unknown>>): string {
  return template
    .replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_m, rawPath: string) => {
      if (UNSAFE_TOOL_TEMPLATE_KEYS.has(rawPath)) return '';
      let val: unknown = Object.hasOwn(args, rawPath) ? args[rawPath] : args;
      if (!Object.hasOwn(args, rawPath)) {
        for (const part of rawPath.split('.')) {
          if (!part || UNSAFE_TOOL_TEMPLATE_KEYS.has(part) || typeof val !== 'object' || val === null || Array.isArray(val) || !Object.hasOwn(val, part)) {
            val = undefined;
            break;
          }
          val = (val as Record<string, unknown>)[part];
        }
      }
      if (val === undefined || val === null) return '';
      const text = typeof val === 'string' ? val : typeof val === 'number' || typeof val === 'boolean' ? String(val) : (JSON.stringify(val) ?? '');
      return text.replace(/[\u0000-\u001F\u007F]+/g, ' ').trim();
    })
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildEnvPayload(instance: PluginSandboxInstance): Record<string, unknown> {
  const { state: shelfState } = usePlugins();
  return unwrapReactiveForClone({
    pluginId: instance.pluginId,
    version: instance.version,
    hostVersion: shelfState.hostVersion ?? '0.0.0',
    sdkVersion: '1.0',
    theme: hostState.currentTheme.value,
    locale: hostState.currentLocale.value,
    hostKind: hostState.currentHostKind.value,
    uriScheme: hostState.currentUriScheme.value,
    effectiveScopes: [...(instance.effectivePermissions.scopes ?? [])],
    declaredMarketplaceIds: (instance.manifest.marketplaces ?? []).map((m) => m.id),
    ...(instance.interfaceLocales !== undefined ? { interfaceLocales: instance.interfaceLocales } : {}),
  }) as Record<string, unknown>;
}

export function parsePermissionQuery(rawQuery: unknown): AppPluginUiPermissions {
  if (!rawQuery || typeof rawQuery !== 'object') return {};
  const q = rawQuery as Record<string, unknown>;
  const scopes = Array.isArray(q['scopes']) ? q['scopes'].filter((item): item is AppPluginPermissionScope => typeof item === 'string') : undefined;
  const sandbox = Array.isArray(q['sandbox']) ? q['sandbox'].filter((item): item is AppPluginSandboxPermission => typeof item === 'string') : undefined;
  const network = Array.isArray(q['network'])
    ? q['network'].filter((item): item is string => typeof item === 'string').map((item) => normalizePluginOriginPattern(item)).filter((item): item is string => item !== null)
    : undefined;
  return {
    ...(scopes && scopes.length > 0 ? { scopes } : {}),
    ...(sandbox && sandbox.length > 0 ? { sandbox } : {}),
    ...(network && network.length > 0 ? { network } : {}),
  };
}

export function permissionsContainAll(held: AppPluginUiPermissions, query: AppPluginUiPermissions): boolean {
  for (const scope of query.scopes ?? []) if (!held.scopes?.includes(scope)) return false;
  for (const sb of query.sandbox ?? []) if (!held.sandbox?.includes(sb)) return false;
  for (const net of query.network ?? []) {
    if (held.network?.includes(net)) continue;
    let blockedHost = false;
    try {
      blockedHost = targetsProtectedHostOrLoopbackAlias(new URL(net));
    } catch {}
    if (blockedHost || !isOriginAllowedByPluginNetwork(net, held.network)) return false;
  }
  return true;
}

export const sanitizeInstalledPluginEntry = (item: AppPluginSummary): RedactedInstalledPluginEntry => ({
  id: item.id,
  displayName: item.displayName || item.id,
  version: item.version ?? '',
  enabled: item.enabled,
  sourceKind: item.source,
  ...(item.locallyModified === true ? { locallyModified: true } : {}),
});

export async function loadInstalledPluginsForManage(api: KimiWebApi): Promise<AppPluginSummary[]> {
  const { state: shelfState } = usePlugins();
  const listed = await api.listPlugins();
  return listed.length > 0 || shelfState.installed.length === 0 ? listed : [...shelfState.installed];
}

export function upsertShelfInstalledSummary(summary: AppPluginSummary): void {
  const { state: shelfState } = usePlugins();
  const idx = shelfState.installed.findIndex((item) => item.id === summary.id);
  if (idx >= 0) shelfState.installed.splice(idx, 1, summary);
  else shelfState.installed.push(summary);
}

export function updateShelfGovernanceMetrics(
  pluginId: string,
  patch: Partial<Pick<AppPluginUiGovernance, 'dataDirBytes'>>,
): void {
  const { state: shelfState } = usePlugins();
  const idx = shelfState.installed.findIndex((p) => p.id === pluginId);
  const existing = idx >= 0 ? shelfState.installed[idx] : undefined;
  if (!existing?.uiGovernance) return;
  shelfState.installed[idx] = {
    ...existing,
    uiGovernance: {
      ...existing.uiGovernance,
      ...(patch.dataDirBytes !== undefined ? { dataDirBytes: patch.dataDirBytes } : {}),
    },
  };
}

export function refreshClientModelCatalogQuietly(api: KimiWebApi): void {
  try {
    void api.listModels().then((list) => modelsStore().setModels(list)).catch(() => {});
  } catch {}
  try {
    if (typeof api.listProviders === 'function') {
      void api.listProviders().then((list) => modelsStore().setProviders(list)).catch(() => {});
    }
  } catch {}
}

export async function openExternalHttpUrl(url: string): Promise<void> {
  if (hostState.delegates.openExternal) return hostState.delegates.openExternal(url);
  if (typeof window === 'undefined') return;
  const desktop = (window as { kimiDesktop?: { openExternal?: (t: string) => Promise<void> } }).kimiDesktop;
  if (typeof desktop?.openExternal === 'function') await desktop.openExternal(url);
  else window.open(url, '_blank', 'noopener,noreferrer');
}

const PLUGIN_TOAST_MAX_CHARS = 200;
const PLUGIN_TOAST_RATE_WINDOW_MS = 2_000;
const PLUGIN_TOAST_RATE_MAX = 4;

const truncateToastText = (s: string): string => {
  const chars = Array.from(s);
  return chars.length > PLUGIN_TOAST_MAX_CHARS ? `${chars.slice(0, PLUGIN_TOAST_MAX_CHARS - 1).join('')}…` : s;
};

export function emitPluginToast(
  instance: PluginSandboxInstance,
  input: { title: string; message?: string; tone: ToastTone; bypassRateLimit?: boolean },
): void {
  if (!input.bypassRateLimit) {
    const now = Date.now();
    const recent = (hostState.pluginToastTimestamps.get(instance.pluginId) ?? []).filter((ts) => now - ts < PLUGIN_TOAST_RATE_WINDOW_MS);
    if (recent.length >= PLUGIN_TOAST_RATE_MAX) {
      hostState.pluginToastTimestamps.set(instance.pluginId, recent);
      return;
    }
    hostState.pluginToastTimestamps.set(instance.pluginId, [...recent, now]);
  }
  const shelfIcon = usePlugins().rows.value.find(
    (r) => r.installedPlugin?.id === instance.pluginId || r.id === instance.pluginId,
  )?.iconUrl;
  const resolved = resolvePluginContributionIcon({
    pluginId: instance.pluginId,
    rawIcon: instance.pluginIcon ?? instance.manifest.icon ?? shelfIcon,
    assetToken: instance.assetToken,
    bootNonce: instance.bootNonce,
    effectivePermissions: instance.effectivePermissions,
  });
  let sourceIconUrl = resolved.iconUrl;
  if (sourceIconUrl === undefined && typeof shelfIcon === 'string' && shelfIcon.startsWith('https://')) {
    try {
      const u = new URL(shelfIcon);
      if (u.protocol === 'https:' && !targetsProtectedHostOrLoopbackAlias(u)) sourceIconUrl = shelfIcon;
    } catch {}
  }
  const safeMsg = input.message?.trim() ? truncateToastText(input.message.trim()) : undefined;
  showHostToast({
    layout: safeMsg !== undefined ? 'card' : 'bar',
    mode: 'stack',
    tone: input.tone,
    title: truncateToastText(input.title.trim()),
    ...(safeMsg !== undefined ? { message: safeMsg } : {}),
    ...(sourceIconUrl !== undefined ? { sourceIconUrl } : {}),
    sourceIconName: resolved.iconName,
    sourceTitle: instance.displayName || instance.pluginId,
  });
}

export function resolveRequestedPluginWorkspace(
  instance: PluginSandboxInstance,
  params: Record<string, unknown>,
  method: string,
) {
  const { activeWorkspaceId, mergedWorkspaces } = useWorkspaceViews();
  const currentWsId = activeWorkspaceId.value ?? workspacesStore().storedActiveWorkspaceId ?? undefined;
  const rawWsId = params['workspaceId'];
  const requestedWsId = typeof rawWsId === 'string' && rawWsId ? rawWsId : currentWsId;
  if (requestedWsId !== undefined && requestedWsId !== currentWsId) {
    assertScopePermission(instance, 'workspace:all', method);
  }
  return { requestedWsId, ws: mergedWorkspaces.value.find((w) => w.id === requestedWsId) };
}

export const isDisallowedRelativeWorkspaceInput = (rawPath: string, allowDot: boolean): boolean =>
  rawPath.includes('\0') ||
  rawPath.startsWith('/') ||
  rawPath.startsWith('\\') ||
  /^[A-Za-z]:/.test(rawPath) ||
  (!allowDot && rawPath === '.') ||
  rawPath.split(/[/\\]+/).some((seg) => seg === '..' || ['.git', '.hg', '.svn', '.ssh', '.gnupg'].includes(seg.toLowerCase()));

export function normalizePluginWorkspaceRpcError(
  instance: PluginSandboxInstance,
  method: string,
  error: unknown,
): Error {
  const rawCode = (error as { code?: unknown })?.code;
  const rawStatus = (error as { status?: unknown })?.status;
  const msg = error instanceof Error ? error.message : String(error);
  if (rawCode === 'PERMISSION_DENIED' || rawCode === 40301 || rawCode === 40305 || rawCode === 41304 || rawStatus === 403) {
    recordPluginDiagnostic(instance.pluginId, 'permission-denied', msg, method);
    return Object.assign(new Error(msg), { code: 'PERMISSION_DENIED' });
  }
  if (rawCode === 'FILE_TOO_LARGE' || rawCode === 41302 || rawStatus === 413) {
    return Object.assign(new Error(msg), { code: 'FILE_TOO_LARGE' });
  }
  return error instanceof Error ? error : new Error(msg);
}

export async function resolveOrCreateActiveWorkspaceSession(api: KimiWebApi): Promise<string | undefined> {
  const { activeWorkspaceId, visibleWorkspace, mergedWorkspaces } = useWorkspaceViews();
  const ws =
    visibleWorkspace.value ??
    mergedWorkspaces.value.find((item) => item.id === activeWorkspaceId.value) ??
    mergedWorkspaces.value[0];
  const wsId = ws?.id ?? activeWorkspaceId.value ?? workspacesStore().storedActiveWorkspaceId ?? undefined;

  const matchingLocal = sessionsStore()
    .sessions.filter((s) => !s.archived && (wsId === undefined || workspacesStore().sessionBelongsToWorkspace(s, wsId)))
    .toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  if (matchingLocal[0]) return matchingLocal[0].id;

  try {
    const listed = await api.listSessions({ workspaceId: wsId, pageSize: 10, archived: false });
    const recent = listed.items.find((s) => !s.archived);
    if (recent) {
      if (!sessionsStore().sessions.some((s) => s.id === recent.id)) sessionsStore().upsertSessionSorted(recent);
      return recent.id;
    }
  } catch {}

  try {
    const created = await api.createSession({ workspaceId: wsId, cwd: ws?.root });
    if (!sessionsStore().sessions.some((s) => s.id === created.id)) sessionsStore().upsertSessionSorted(created);
    return created.id;
  } catch {
    return undefined;
  }
}

export type SessionWithOptionalGitFields = {
  cwd?: string;
  branch?: string;
  pullRequest?: GitStatusEntry['pullRequest'];
  worktree?: { path?: string; branch?: string };
  git?: { branch?: string; pullRequest?: GitStatusEntry['pullRequest'] };
};

function lookupCachedGitForRoots(sessionId: string, roots: readonly string[]): GitStatusEntry | undefined {
  const files = filesStore();
  const info = sessionInfoStore();
  for (const root of roots) {
    const fromFiles = files.gitStatusForRoot(sessionId, root);
    if (fromFiles) return fromFiles;
    const folderState = info.folderState(sessionId, root);
    if (folderState?.status === 'ready') return folderState.value;
  }
  return files.gitStatusBySession[sessionId];
}

function extractSessionGitFallback(session: SessionWithOptionalGitFields | null | undefined): {
  branch?: string;
  pullRequest?: GitStatusEntry['pullRequest'];
} {
  if (!session) return {};
  const branch = session.worktree?.branch || session.branch || session.git?.branch || undefined;
  const pullRequest = session.pullRequest ?? session.git?.pullRequest;
  return {
    ...(typeof branch === 'string' && branch.length > 0 ? { branch } : {}),
    ...(pullRequest !== undefined ? { pullRequest } : {}),
  };
}

export async function resolveWorkspaceGitSnapshot(
  api: KimiWebApi,
  wsRoot: string,
  activeSid: string | undefined,
): Promise<{ branch?: string; pullRequest?: GitStatusEntry['pullRequest'] } | undefined> {
  if (!activeSid) return undefined;
  const localSession = sessionsStore().sessions.find((s) => s.id === activeSid) as SessionWithOptionalGitFields | undefined;
  const roots = [localSession?.cwd, localSession?.worktree?.path, wsRoot].filter(
    (item): item is string => typeof item === 'string' && item.length > 0,
  );
  const cached = lookupCachedGitForRoots(activeSid, roots);
  const localFallback = extractSessionGitFallback(localSession);
  let branch = cached?.branch || localFallback.branch;
  let pullRequest = cached?.pullRequest ?? localFallback.pullRequest;

  if (!branch) {
    const fetchedSession = (await api.getSession(activeSid, { background: true }).catch(() => null)) as SessionWithOptionalGitFields | null;
    if (fetchedSession) {
      const fetchedRoots = [fetchedSession.cwd, fetchedSession.worktree?.path, wsRoot].filter(
        (item): item is string => typeof item === 'string' && item.length > 0,
      );
      const cachedAfterFetch = lookupCachedGitForRoots(activeSid, fetchedRoots);
      const fetchedFallback = extractSessionGitFallback(fetchedSession);
      branch = cachedAfterFetch?.branch || fetchedFallback.branch || branch;
      pullRequest = pullRequest ?? cachedAfterFetch?.pullRequest ?? fetchedFallback.pullRequest;
    }
    const targetRoot = fetchedSession?.cwd || localSession?.cwd || wsRoot;
    if (!branch && targetRoot) {
      const liveGit = await api.getGitStatus(activeSid, { root: targetRoot, includeUntracked: false }, { background: true }).catch(() => null);
      if (liveGit) {
        filesStore().setSessionRootGitStatus(activeSid, targetRoot, liveGit);
        branch = liveGit.branch || branch;
        pullRequest = pullRequest ?? liveGit.pullRequest;
      }
    }
  }

  if (!branch && (pullRequest === null || pullRequest === undefined)) return undefined;
  return {
    ...(branch ? { branch } : {}),
    ...(pullRequest !== null && pullRequest !== undefined ? { pullRequest } : {}),
  };
}
