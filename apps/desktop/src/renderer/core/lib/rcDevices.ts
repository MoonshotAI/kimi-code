
const DEVICE_PATH_PREFIX = '/devices/';

const RC_DEVICE_STORAGE_KEY = 'kimi-rc-device-id';

export function isRcLocation(loc: Pick<Location, 'search'>): boolean {
  return new URLSearchParams(loc.search).get('rc') === '1';
}

export function readDeviceIdFromLocation(loc: Pick<Location, 'pathname'>): string | undefined {
  const { pathname } = loc;
  if (!pathname.startsWith(DEVICE_PATH_PREFIX)) return undefined;
  const segment = pathname.slice(DEVICE_PATH_PREFIX.length).split('/')[0]!;
  if (!segment) return undefined;
  try {
    const id = decodeURIComponent(segment);
    return id.length > 0 ? id : undefined;
  } catch {
    return undefined;
  }
}

export function stripRcDevicePrefix(pathname: string): string {
  if (readDeviceIdFromLocation({ pathname }) === undefined) return pathname;
  const rest = pathname.slice(DEVICE_PATH_PREFIX.length);
  const slash = rest.indexOf('/');
  return slash < 0 ? '/' : rest.slice(slash);
}

export function deviceUrl(deviceId: string): string {
  return `${DEVICE_PATH_PREFIX}${encodeURIComponent(deviceId)}/`;
}

export function withRcQuery(path: string, search: string): string {
  const params = new URLSearchParams(search);
  const rc = params.get('rc');
  const from = params.get('from');
  const returnOrigin = readReturnOrigin({ search });
  if (rc === null && from === null && returnOrigin === undefined) return path;
  const out = new URLSearchParams();
  if (rc !== null) out.set('rc', rc);
  if (from !== null) out.set('from', from);
  if (returnOrigin !== undefined) out.set('return_origin', returnOrigin);
  return `${path}?${out.toString()}`;
}

export function officialRcRelayOrigin(region: string | null | undefined): string {
  return region === 'global' ? 'https://code-rc.kimi.ai' : 'https://code-rc.kimi.com';
}

function normalizeHttpOrigin(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

export function readReturnOrigin(loc: Pick<Location, 'search'>): string | undefined {
  const raw = new URLSearchParams(loc.search).get('return_origin');
  return raw === null ? undefined : normalizeHttpOrigin(raw);
}

export function buildOfficialRcDeviceUrl(
  deviceId: string,
  relayOrigin: string,
  returnOrigin?: string,
): string {
  const url = new URL(deviceUrl(deviceId), relayOrigin);
  url.searchParams.set('rc', '1');
  const safeReturn = returnOrigin === undefined ? undefined : normalizeHttpOrigin(returnOrigin);
  if (safeReturn !== undefined) url.searchParams.set('return_origin', safeReturn);
  return url.toString();
}

export function deviceSwitchUrl(
  deviceId: string,
  loc: Pick<Location, 'origin' | 'search'>,
  relayOrigin: string,
): string {
  if (isRcLocation(loc)) return withRcQuery(deviceUrl(deviceId), loc.search);
  return buildOfficialRcDeviceUrl(deviceId, relayOrigin, loc.origin);
}

export function readRcDeviceId(loc: Pick<Location, 'pathname'>): string | undefined {
  const fromPath = readDeviceIdFromLocation(loc);
  if (fromPath !== undefined) {
    storeRcDeviceId(fromPath);
    return fromPath;
  }
  return readStoredRcDeviceId();
}

function readStoredRcDeviceId(): string | undefined {
  try {
    return window.sessionStorage.getItem(RC_DEVICE_STORAGE_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

function storeRcDeviceId(deviceId: string): void {
  try {
    window.sessionStorage.setItem(RC_DEVICE_STORAGE_KEY, deviceId);
  } catch {}
}
