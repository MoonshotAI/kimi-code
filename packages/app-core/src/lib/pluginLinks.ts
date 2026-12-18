export const PLUGIN_LINK_PREFIX = 'kimi-code://plugins/';

const VALID_PLUGIN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export interface ParsedPluginDeepLink {
  readonly pluginId: string;
  readonly path: string;
  readonly itemId: string;
  readonly query: Record<string, string>;
  readonly rawUrl: string;
}

function decodeSegment(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw);
    return decoded.includes('\0') ? null : decoded;
  } catch {
    return null;
  }
}

export function isValidPluginDeepLinkId(pluginId: string): boolean {
  return VALID_PLUGIN_ID.test(pluginId);
}

export function encodePluginItemUrl(pluginId: string, itemId: string): string {
  const encodedPlugin = encodeURIComponent(pluginId);
  const encodedItem = itemId
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `${PLUGIN_LINK_PREFIX}${encodedPlugin}/${encodedItem}`;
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
  if (parsed.protocol.toLowerCase() !== 'kimi-code:') return null;
  if (parsed.host.toLowerCase() !== 'plugins') return null;
  if (parsed.username !== '' || parsed.password !== '') return null;

  const rawSegments = parsed.pathname.split('/').filter((seg) => seg.length > 0);
  if (rawSegments.length === 0) return null;

  const pluginId = decodeSegment(rawSegments[0]!);
  if (pluginId === null || !isValidPluginDeepLinkId(pluginId)) return null;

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

  return {
    pluginId,
    path,
    itemId,
    query,
    rawUrl,
  };
}

const WEB_CALLBACK_PREFIX = '/plugin-callback/';

export function parseWebPluginCallbackLocation(
  loc: Pick<Location, 'pathname' | 'search'>,
): ParsedPluginDeepLink | null {
  if (!loc.pathname.startsWith(WEB_CALLBACK_PREFIX)) return null;
  const tail = loc.pathname.slice(WEB_CALLBACK_PREFIX.length);
  if (tail.length === 0) return null;
  const slashIdx = tail.indexOf('/');
  const rawPluginId = slashIdx === -1 ? tail : tail.slice(0, slashIdx);
  const rawRest = slashIdx === -1 ? '' : tail.slice(slashIdx);
  const candidate = `${PLUGIN_LINK_PREFIX}${rawPluginId}${rawRest}${loc.search ?? ''}`;
  return parsePluginDeepLink(candidate);
}

export function mayContainPluginLink(text: string): boolean {
  return text.includes(PLUGIN_LINK_PREFIX);
}

export function isOriginAllowedByPluginNetwork(
  candidateOrigin: string,
  allowedOrigins: readonly string[] | undefined,
): boolean {
  if (!allowedOrigins || allowedOrigins.length === 0) return false;
  let candidate: URL;
  try {
    candidate = new URL(candidateOrigin);
  } catch {
    return false;
  }
  const normalizedProtocol =
    candidate.protocol === 'wss:'
      ? 'https:'
      : candidate.protocol === 'ws:'
        ? 'http:'
        : candidate.protocol;
  if (normalizedProtocol !== 'https:' && normalizedProtocol !== 'http:') return false;
  const candidateHost = candidate.hostname.toLowerCase();
  const candidatePort =
    candidate.port !== ''
      ? candidate.port
      : normalizedProtocol === 'https:'
        ? '443'
        : '80';
  const normalizedCandidateOrigin = `${normalizedProtocol}//${candidate.host.toLowerCase()}`;

  for (const rawAllowed of allowedOrigins) {
    const trimmed = rawAllowed.trim();
    if (trimmed.length === 0) continue;
    const wildcard = /^https:\/\/\*\.([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)(?::(\d{1,5}))?$/i.exec(
      trimmed,
    );
    if (wildcard !== null) {
      if (normalizedProtocol !== 'https:') continue;
      const baseDomain = wildcard[1]!.toLowerCase();
      const allowedPort = wildcard[2] ?? '443';
      if (candidatePort !== allowedPort) continue;
      if (
        candidateHost.endsWith(`.${baseDomain}`) &&
        candidateHost.length > baseDomain.length + 1
      ) {
        return true;
      }
      continue;
    }
    try {
      const parsedAllowed = new URL(trimmed);
      if (parsedAllowed.origin.toLowerCase() === normalizedCandidateOrigin) {
        return true;
      }
    } catch {
      continue;
    }
  }
  return false;
}

export function isUrlAllowedByPluginNetwork(
  targetUrl: string,
  allowedOrigins: readonly string[] | undefined,
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return false;
  }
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
        readonly clipboard?: boolean;
        readonly downloads?: boolean;
        readonly media?: boolean;
        readonly openExternal?: boolean;
        readonly kimi?: readonly string[];
      }
    | undefined,
): boolean {
  if (perms === undefined) return false;
  return (
    (perms.network !== undefined && perms.network.length > 0) ||
    perms.clipboard === true ||
    perms.downloads === true ||
    perms.media === true ||
    perms.openExternal === true ||
    (perms.kimi !== undefined && perms.kimi.length > 0)
  );
}
