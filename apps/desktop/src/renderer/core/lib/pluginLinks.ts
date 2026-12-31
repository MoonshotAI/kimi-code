import type {
  AppPluginCapabilities,
  AppPluginSummary,
  AppPluginUiPermissions,
} from '../api';
import { deviceUrl, readDeviceIdFromLocation, stripRcDevicePrefix } from './rcDevices';
import { withRouteQuery } from './sessionRoute';

export const PLUGIN_LINK_PREFIX = 'kimi-code://plugins/';
export const CANARY_PLUGIN_LINK_PREFIX = 'kimi-code-canary://plugins/';

const VALID_PLUGIN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const FORBIDDEN_ORIGIN_CHARS = /[\u0000-\u0020\u007F-\u009F;,'"`\\]/;
const WILDCARD_ORIGIN_PATTERN =
  /^https:\/\/\*\.([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)(?::([1-9]\d{0,4}))?$/;
const LOOPBACK_PORT_WILDCARD_PATTERN = /^(https?):\/\/(127\.0\.0\.1|localhost):\*$/i;
const EXPLICIT_ZERO_PORT_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#]*:0\d*(?:[/?#]|$)/;
const HOME_PREFIX_RE = /^(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)[^/\\]+(?=[/\\]|$)/;

export interface ParsedPluginDeepLink {
  readonly pluginId: string;
  readonly path: string;
  readonly itemId: string;
  readonly query: Record<string, string>;
  readonly rawUrl: string;
}

export interface PluginExtraCapabilitiesInput {
  skillCount?: number;
  mcpServerCount?: number;
  commandCount?: number;
  staticAgentCount?: number;
  hookCount?: number;
  hasBackend?: boolean;
  remoteMcpNames?: readonly string[];
}

function decodeSegment(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw);
    return decoded.includes('\0') ? null : decoded;
  } catch {
    return null;
  }
}

export function redactHomeDirectoryPath(rawPath: string): string {
  return rawPath.replace(HOME_PREFIX_RE, '~');
}

export function normalizePluginLocaleTag(locale: string): string {
  return locale.trim().replaceAll('_', '-').toLowerCase();
}

export function samePluginLocale(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined || b === undefined) return false;
  const normA = normalizePluginLocaleTag(a);
  const normB = normalizePluginLocaleTag(b);
  return normA === normB || normA.split('-')[0] === normB.split('-')[0];
}

export function rankPluginLocaleEntries<T>(
  items: ReadonlyArray<readonly [string, T]>,
  locale: string,
): T[] {
  const norm = normalizePluginLocaleTag(locale);
  const prefix = norm.split('-')[0] ?? '';
  const out: T[] = [];
  const seen = new Set<T>();
  const push = (value: T | undefined) => {
    if (value !== undefined && !seen.has(value)) {
      seen.add(value);
      out.push(value);
    }
  };
  for (const [key, value] of items) {
    if (key === norm) push(value);
  }
  if (prefix) {
    for (const [key, value] of items) {
      if (key === prefix) push(value);
    }
    const variants = items
      .filter(([key]) => key.split('-')[0] === prefix)
      .toSorted(([a], [b]) => a.localeCompare(b));
    for (const [, value] of variants) push(value);
  }
  return out;
}

export function isPluginLoopbackHostname(rawHostname: string): boolean {
  const host = rawHostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host === '0.0.0.0' || host === '::1' || host === '::' || host === '0:0:0:0:0:0:0:1') {
    return true;
  }
  if (/^127(?:\.\d{1,3}){3}$/.test(host)) return true;
  return host.startsWith('::ffff:127.') || host.startsWith('::ffff:7f');
}

export function encodePluginItemUrl(
  pluginId: string,
  itemId: string,
  scheme: 'kimi-code' | 'kimi-code-canary' = 'kimi-code',
): string {
  const prefix = scheme === 'kimi-code-canary' ? CANARY_PLUGIN_LINK_PREFIX : PLUGIN_LINK_PREFIX;
  const encodedPlugin = encodeURIComponent(pluginId);
  const encodedItem = itemId
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `${prefix}${encodedPlugin}/${encodedItem}`;
}

export function parsePluginDeepLink(rawUrl: string): ParsedPluginDeepLink | null {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.includes('\0')) return null;
  const rawMatch = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#]+(\/[^?#]*)?/.exec(rawUrl);
  const rawPathname = rawMatch?.[1] ?? '';
  if (rawPathname === '' || rawPathname.includes('//')) return null;
  for (const rawSeg of rawPathname.split('/').filter((seg) => seg.length > 0)) {
    const decodedSeg = decodeSegment(rawSeg);
    if (decodedSeg === null || decodedSeg === '.' || decodedSeg === '..' || decodedSeg.includes('/')) {
      return null;
    }
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  const proto = parsed.protocol.toLowerCase();
  if (proto !== 'kimi-code:' && proto !== 'kimi-code-canary:') return null;
  if (parsed.host.toLowerCase() !== 'plugins') return null;
  if (parsed.username !== '' || parsed.password !== '') return null;

  const rawSegments = parsed.pathname.split('/').filter((seg) => seg.length > 0);
  if (rawSegments.length === 0) return null;

  const pluginId = decodeSegment(rawSegments[0]!);
  if (pluginId === null || !VALID_PLUGIN_ID.test(pluginId)) return null;

  const restDecoded: string[] = [];
  for (const seg of rawSegments.slice(1)) {
    const decoded = decodeSegment(seg);
    if (decoded === null || decoded === '..' || decoded === '.') return null;
    restDecoded.push(decoded);
  }

  const itemId = restDecoded.join('/');
  const path = restDecoded.length === 0 ? '/' : `/${itemId}`;
  const query: Record<string, string> = {};
  for (const [key, value] of parsed.searchParams.entries()) {
    query[key] = value;
  }

  return { pluginId, path, itemId, query, rawUrl };
}

const WEB_CALLBACK_PREFIX = '/plugin-callback/';

export function parseWebPluginCallbackLocation(
  loc: Pick<Location, 'pathname' | 'search'>,
): ParsedPluginDeepLink | null {
  const strippedPathname = stripRcDevicePrefix(loc.pathname);
  if (!strippedPathname.startsWith(WEB_CALLBACK_PREFIX)) return null;
  const tail = strippedPathname.slice(WEB_CALLBACK_PREFIX.length);
  if (tail.length === 0) return null;
  const slashIdx = tail.indexOf('/');
  const rawPluginId = slashIdx === -1 ? tail : tail.slice(0, slashIdx);
  const rawRest = slashIdx === -1 ? '' : tail.slice(slashIdx);
  return parsePluginDeepLink(`${PLUGIN_LINK_PREFIX}${rawPluginId}${rawRest}${loc.search ?? ''}`);
}

export function resolveWebPluginCallbackReplaceUrl(
  loc: Pick<Location, 'pathname' | 'search'>,
): string {
  const deviceId = readDeviceIdFromLocation(loc);
  const basePath = deviceId !== undefined ? deviceUrl(deviceId) : '/';
  return withRouteQuery(basePath, loc.search ?? '');
}

export function mayContainPluginLink(text: string): boolean {
  return text.includes(PLUGIN_LINK_PREFIX) || text.includes(CANARY_PLUGIN_LINK_PREFIX);
}

export function normalizePluginOriginPattern(raw: string): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || FORBIDDEN_ORIGIN_CHARS.test(raw)) {
    return null;
  }
  if (raw.includes('?') || raw.includes('#') || raw.includes('@') || EXPLICIT_ZERO_PORT_PATTERN.test(raw)) {
    return null;
  }
  const schemeIdx = raw.indexOf('://');
  const firstSlashAfterHost = schemeIdx === -1 ? -1 : raw.indexOf('/', schemeIdx + 3);
  const candidate =
    firstSlashAfterHost !== -1 &&
    (raw.slice(firstSlashAfterHost) === '/*' || raw.slice(firstSlashAfterHost) === '/')
      ? raw.slice(0, firstSlashAfterHost)
      : raw;

  if (candidate.includes('*')) {
    const loopbackWildcard = LOOPBACK_PORT_WILDCARD_PATTERN.exec(candidate);
    if (loopbackWildcard !== null) {
      return `${loopbackWildcard[1]!.toLowerCase()}://${loopbackWildcard[2]!.toLowerCase()}:*`;
    }
    const wildcard = WILDCARD_ORIGIN_PATTERN.exec(candidate);
    if (wildcard === null) return null;
    const baseDomain = wildcard[1]!.toLowerCase();
    const portStr = wildcard[2];
    if (portStr !== undefined) {
      const portNum = Number(portStr);
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return null;
      return portNum === 443 ? `https://*.${baseDomain}` : `https://*.${baseDomain}:${portNum}`;
    }
    return `https://*.${baseDomain}`;
  }
  if (candidate.indexOf('/', candidate.indexOf('://') + 3) !== -1) return null;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username !== '' || parsed.password !== '') return null;
  if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') return null;
  if (parsed.hostname === '' || parsed.hostname.endsWith('.')) return null;
  if (parsed.port !== '') {
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return null;
  }
  return parsed.origin.toLowerCase();
}

export function isOriginAllowedByPluginNetwork(
  candidateOrigin: string,
  allowedOrigins: readonly string[] | undefined,
): boolean {
  if (!allowedOrigins || allowedOrigins.length === 0) return false;
  if (
    typeof candidateOrigin !== 'string' ||
    candidateOrigin.length === 0 ||
    FORBIDDEN_ORIGIN_CHARS.test(candidateOrigin) ||
    EXPLICIT_ZERO_PORT_PATTERN.test(candidateOrigin)
  ) {
    return false;
  }
  let candidate: URL;
  try {
    candidate = new URL(candidateOrigin);
  } catch {
    return false;
  }
  if (candidate.username !== '' || candidate.password !== '') return false;
  const normalizedProtocol =
    candidate.protocol === 'wss:'
      ? 'https:'
      : candidate.protocol === 'ws:'
        ? 'http:'
        : candidate.protocol;
  if (normalizedProtocol !== 'https:' && normalizedProtocol !== 'http:') return false;
  const candidateHost = candidate.hostname.toLowerCase();
  if (candidateHost === '' || candidateHost.includes('*')) return false;
  const candidatePort =
    candidate.port !== '' ? candidate.port : normalizedProtocol === 'https:' ? '443' : '80';
  const candidatePortNum = Number(candidatePort);
  if (!Number.isInteger(candidatePortNum) || candidatePortNum < 1 || candidatePortNum > 65535) {
    return false;
  }
  const normalizedCandidateOrigin =
    (normalizedProtocol === 'https:' && candidatePort === '443') ||
    (normalizedProtocol === 'http:' && candidatePort === '80')
      ? `${normalizedProtocol}//${candidateHost}`
      : `${normalizedProtocol}//${candidateHost}:${candidatePort}`;

  for (const rawAllowed of allowedOrigins) {
    const normalizedPattern = normalizePluginOriginPattern(rawAllowed);
    if (normalizedPattern === null) continue;
    if (normalizedPattern.includes('*')) {
      const loopbackWildcard = LOOPBACK_PORT_WILDCARD_PATTERN.exec(normalizedPattern);
      if (loopbackWildcard !== null) {
        if (
          normalizedProtocol === `${loopbackWildcard[1]!.toLowerCase()}:` &&
          candidateHost === loopbackWildcard[2]!.toLowerCase()
        ) {
          return true;
        }
        continue;
      }
      const wildcard = WILDCARD_ORIGIN_PATTERN.exec(normalizedPattern);
      if (wildcard === null || normalizedProtocol !== 'https:') continue;
      const baseDomain = wildcard[1]!.toLowerCase();
      const allowedPort = wildcard[2] ?? '443';
      if (
        candidatePort === allowedPort &&
        candidateHost.endsWith(`.${baseDomain}`) &&
        candidateHost.length > baseDomain.length + 1
      ) {
        return true;
      }
      continue;
    }
    if (normalizedPattern === normalizedCandidateOrigin) return true;
  }
  return false;
}

export function isUrlAllowedByPluginNetwork(
  targetUrl: string,
  allowedOrigins: readonly string[] | undefined,
): boolean {
  if (
    typeof targetUrl !== 'string' ||
    targetUrl.length === 0 ||
    FORBIDDEN_ORIGIN_CHARS.test(targetUrl) ||
    EXPLICIT_ZERO_PORT_PATTERN.test(targetUrl)
  ) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return false;
  }
  if (parsed.username !== '' || parsed.password !== '') return false;
  const proto = parsed.protocol.toLowerCase();
  if (proto !== 'https:' && proto !== 'http:' && proto !== 'wss:' && proto !== 'ws:') {
    return false;
  }
  const mappedOrigin =
    proto === 'wss:'
      ? `https://${parsed.host}`
      : proto === 'ws:'
        ? `http://${parsed.host}`
        : parsed.origin;
  return isOriginAllowedByPluginNetwork(mappedOrigin, allowedOrigins);
}

export function hasDeclaredPluginUiPermissions(
  perms:
    | {
        readonly network?: readonly string[];
        readonly sandbox?: readonly string[];
        readonly scopes?: readonly string[];
      }
    | undefined,
): boolean {
  if (perms === undefined) return false;
  return (
    (perms.network !== undefined && perms.network.length > 0) ||
    (perms.sandbox !== undefined && perms.sandbox.length > 0) ||
    (perms.scopes !== undefined && perms.scopes.length > 0)
  );
}

export function computeMandatoryUiPermissions(
  declared: AppPluginUiPermissions | undefined,
): AppPluginUiPermissions {
  if (!declared) return {};
  return {
    ...(declared.network && declared.network.length > 0 ? { network: [...declared.network] } : {}),
    ...(declared.sandbox && declared.sandbox.length > 0 ? { sandbox: [...declared.sandbox] } : {}),
    ...(declared.scopes && declared.scopes.length > 0 ? { scopes: [...declared.scopes] } : {}),
  };
}

export function computeDeltaUiPermissions(
  declared: AppPluginUiPermissions | undefined,
  granted: AppPluginUiPermissions | undefined,
): AppPluginUiPermissions {
  const mandatory = computeMandatoryUiPermissions(declared);
  const grantedNetwork = new Set(granted?.network ?? []);
  const grantedSandbox = new Set(granted?.sandbox ?? []);
  const grantedScopes = new Set(granted?.scopes ?? []);
  const network = (mandatory.network ?? []).filter((item) => !grantedNetwork.has(item));
  const sandbox = (mandatory.sandbox ?? []).filter((item) => !grantedSandbox.has(item));
  const scopes = (mandatory.scopes ?? []).filter((item) => !grantedScopes.has(item));
  return {
    ...(network.length > 0 ? { network } : {}),
    ...(sandbox.length > 0 ? { sandbox } : {}),
    ...(scopes.length > 0 ? { scopes } : {}),
  };
}

export function extractExtraCapabilitiesFromPreview(
  preview: AppPluginCapabilities | null | undefined,
  existing?: AppPluginSummary,
): PluginExtraCapabilitiesInput | undefined {
  if (!preview) return undefined;
  const incomingHooks = preview.target?.hookCount ?? preview.hooks?.length ?? 0;
  const addedHooks =
    existing === undefined ? incomingHooks : Math.max(0, incomingHooks - existing.hookCount);
  const hasAddedBackend =
    (preview.backend !== undefined || preview.target?.hasBackend === true) &&
    (existing === undefined || existing.hasBackend !== true);
  const remoteServers =
    existing === undefined || preview.mcpServers.length > existing.mcpServerCount
      ? preview.mcpServers
          .filter((server) => server.transport !== 'stdio')
          .map((server) => server.displayName || server.name)
      : [];
  return {
    skillCount: existing === undefined ? preview.skills.length : 0,
    mcpServerCount: existing === undefined ? preview.mcpServers.length : 0,
    staticAgentCount: existing === undefined ? (preview.staticAgents?.length ?? 0) : 0,
    hookCount: addedHooks,
    hasBackend: hasAddedBackend,
    remoteMcpNames: remoteServers,
  };
}

interface PluginApprovalInspectionTarget {
  readonly managed?: boolean;
  readonly state?: string;
  readonly trustLevel?: string;
  readonly ui?: {
    readonly trustLevel?: string;
    readonly permissions?: Parameters<typeof hasDeclaredPluginUiPermissions>[0];
  };
  readonly uiGovernance?: {
    readonly trustLevel?: string;
    readonly localProcessTrusted?: boolean;
    readonly hasPendingPermissions?: boolean;
    readonly grantedPermissions?: Parameters<typeof hasDeclaredPluginUiPermissions>[0];
    readonly pendingPermissions?: Parameters<typeof hasDeclaredPluginUiPermissions>[0];
  };
}

export function isPluginLocalProcessUntrusted(
  plugin: PluginApprovalInspectionTarget | undefined,
): boolean {
  if (plugin === undefined || plugin.managed === true || plugin.state === 'error') return false;
  const trustLevel =
    plugin.trustLevel ?? plugin.uiGovernance?.trustLevel ?? plugin.ui?.trustLevel ?? 'sandbox';
  return trustLevel === 'local-process' && plugin.uiGovernance?.localProcessTrusted !== true;
}

export function doesPluginHavePendingApproval(
  plugin: PluginApprovalInspectionTarget | undefined,
): boolean {
  if (plugin === undefined || plugin.managed === true || plugin.state === 'error') return false;
  if (isPluginLocalProcessUntrusted(plugin)) return true;
  if (plugin.uiGovernance !== undefined) {
    return plugin.uiGovernance.hasPendingPermissions === true;
  }
  return hasDeclaredPluginUiPermissions(plugin.ui?.permissions);
}

export function doesPluginNeedInitialApproval(
  plugin: PluginApprovalInspectionTarget | undefined,
): boolean {
  if (!doesPluginHavePendingApproval(plugin) || plugin === undefined) return false;
  if (isPluginLocalProcessUntrusted(plugin)) return true;
  return !hasDeclaredPluginUiPermissions(plugin.uiGovernance?.grantedPermissions);
}

function parseSemverTuple(raw: string | undefined): {
  readonly nums: readonly number[];
  readonly prerelease: string;
} | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/^[vV]/, '');
  if (!trimmed) return null;
  const [coreAndPre] = trimmed.split('+');
  if (!coreAndPre) return null;
  const dashIdx = coreAndPre.indexOf('-');
  const core = dashIdx === -1 ? coreAndPre : coreAndPre.slice(0, dashIdx);
  const prerelease = dashIdx === -1 ? '' : coreAndPre.slice(dashIdx + 1);
  const parts = core.split('.');
  if (parts.length === 0) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    nums.push(Number(part));
  }
  return { nums, prerelease };
}

export function isPluginVersionAhead(
  localVersion: string | undefined,
  remoteVersion: string | undefined,
): boolean {
  const local = parseSemverTuple(localVersion);
  const remote = parseSemverTuple(remoteVersion);
  if (!local || !remote) return false;
  const len = Math.max(local.nums.length, remote.nums.length);
  for (let i = 0; i < len; i += 1) {
    const l = local.nums[i] ?? 0;
    const r = remote.nums[i] ?? 0;
    if (l > r) return true;
    if (l < r) return false;
  }
  return local.prerelease === '' && remote.prerelease !== '';
}
