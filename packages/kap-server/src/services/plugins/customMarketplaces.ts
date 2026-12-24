import {
  hasAsciiControlCharacter,
  isCredentialFreeHttpUrl,
} from '@moonshot-ai/agent-core-v2';

import type {
  PluginCustomMarketplaceEntryWire,
  PluginCustomMarketplaceWire,
} from '../../protocol/rest-plugin';

export const CUSTOM_MARKETPLACE_FETCH_TIMEOUT_MS = 5000;
export const CUSTOM_MARKETPLACE_MAX_BYTES = 2 * 1024 * 1024;
const CUSTOM_MARKETPLACE_MAX_ENTRIES = 500;
const CUSTOM_MARKETPLACE_MAX_MAINTAINERS = 20;
const MAINTAINER_MAX_LENGTH = 128;
const INSTALL_SOURCE_MAX_LENGTH = 2048;

const PLUGIN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SHA256_RE = /^[A-Fa-f0-9]{64}$/;
const SSH_GIT_SOURCE_RE =
  /^git@[A-Za-z0-9.-]+:[A-Za-z0-9._/-]+(?:\.git)?(?:#[A-Za-z0-9._/-]+(?::[A-Za-z0-9._/-]+)?)?$/;
const SAFE_DATA_IMAGE_RE =
  /^data:image\/(?:svg\+xml|png|jpeg|jpg|gif|webp|avif|x-icon|vnd\.microsoft\.icon);(?:base64,[A-Za-z0-9+/=]+|utf8,.+)$/;
const BUILTIN_ICON_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

export interface CustomMarketplaceSource {
  readonly id: string;
  readonly pluginId: string;
  readonly title: string;
  readonly url: string;
}

type RawRecord = Record<string, unknown>;

function isRecord(value: unknown): value is RawRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function firstString(raw: RawRecord, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = raw[key];
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return undefined;
}

export function isAllowedRemoteInstallSource(source: string): boolean {
  if (source.length === 0 || source.length > INSTALL_SOURCE_MAX_LENGTH) return false;
  if (hasAsciiControlCharacter(source) || source.trim() !== source) return false;
  if (isCredentialFreeHttpUrl(source)) return true;
  if (!SSH_GIT_SOURCE_RE.test(source)) return false;
  const repoPath = source.slice(source.indexOf(':') + 1);
  return repoPath.split(/[/:#]/).every((segment) => segment !== '.' && segment !== '..');
}

function resolveInstallSource(raw: string, marketplaceUrl: string): string | undefined {
  let candidate = raw;
  if (raw.startsWith('./') || raw.startsWith('../')) {
    try {
      candidate = new URL(raw, marketplaceUrl).href;
    } catch {
      return undefined;
    }
  }
  return isAllowedRemoteInstallSource(candidate) ? candidate : undefined;
}

function resolveIcon(raw: string | undefined, marketplaceUrl: string): string | undefined {
  if (raw === undefined) return undefined;
  if (SAFE_DATA_IMAGE_RE.test(raw) || BUILTIN_ICON_NAME_RE.test(raw)) return raw;
  if (raw.startsWith('./') || raw.startsWith('../')) {
    try {
      const resolved = new URL(raw, marketplaceUrl).href;
      return isCredentialFreeHttpUrl(resolved) ? resolved : undefined;
    } catch {
      return undefined;
    }
  }
  return isCredentialFreeHttpUrl(raw) ? raw : undefined;
}

function normalizeMaintainerName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAINTAINER_MAX_LENGTH ||
    hasAsciiControlCharacter(trimmed)
  ) {
    return undefined;
  }
  return trimmed;
}

function resolveMaintainers(raw: RawRecord): string[] | undefined {
  const rawMaintainers = raw['maintainers'];
  if (Array.isArray(rawMaintainers)) {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of rawMaintainers) {
      const normalized = normalizeMaintainerName(item);
      if (normalized === undefined || seen.has(normalized)) continue;
      seen.add(normalized);
      out.push(normalized);
      if (out.length >= CUSTOM_MARKETPLACE_MAX_MAINTAINERS) break;
    }
    if (out.length > 0) return out;
  }
  const rawAuthor = raw['author'];
  const fallbackAuthor =
    typeof rawAuthor === 'string'
      ? normalizeMaintainerName(rawAuthor)
      : isRecord(rawAuthor)
        ? normalizeMaintainerName(rawAuthor['name'])
        : undefined;
  return fallbackAuthor === undefined ? undefined : [fallbackAuthor];
}

function localizedText(raw: RawRecord, locale: string | undefined): RawRecord | undefined {
  if (locale === undefined || !isRecord(raw['locale'])) return undefined;
  const table = raw['locale'];
  const wanted = locale.toLowerCase();
  const language = wanted.split('-')[0];
  const keys = Object.keys(table);
  const key =
    keys.find((k) => k.toLowerCase() === wanted) ??
    keys.find((k) => k.toLowerCase().split('-')[0] === language);
  const value = key === undefined ? undefined : table[key];
  return isRecord(value) ? value : undefined;
}

export function normalizeCustomMarketplaceEntry(
  raw: unknown,
  marketplaceUrl: string,
  locale?: string,
): PluginCustomMarketplaceEntryWire | undefined {
  if (!isRecord(raw)) return undefined;
  const id = firstString(raw, ['id', 'name']);
  if (id === undefined || !PLUGIN_ID_RE.test(id)) return undefined;
  const rawSource = firstString(raw, [
    'zipUrl',
    'installSource',
    'install_source',
    'source',
    'gitlabSubdirUrl',
  ]);
  const installSource =
    rawSource === undefined ? undefined : resolveInstallSource(rawSource, marketplaceUrl);
  if (installSource === undefined) return undefined;
  const localized = localizedText(raw, locale);
  const displayName =
    (localized === undefined
      ? undefined
      : firstString(localized, ['displayName', 'display_name', 'name'])) ??
    firstString(raw, ['displayName', 'display_name', 'name']) ??
    id;
  const shortDescription =
    (localized === undefined
      ? undefined
      : firstString(localized, ['shortDescription', 'short_description', 'description'])) ??
    firstString(raw, ['shortDescription', 'short_description', 'description']);
  const longDescription =
    (localized === undefined
      ? undefined
      : firstString(localized, ['longDescription', 'long_description', 'description'])) ??
    firstString(raw, ['longDescription', 'long_description', 'description']);
  const version = firstString(raw, ['version']);
  const maintainers = resolveMaintainers(raw);
  const homepage = firstString(raw, ['homepage']);
  const shareUrl = firstString(raw, ['shareUrl', 'share_url']);
  const sha256sum = firstString(raw, ['sha256sum', 'sha256']);
  const iconUrl = resolveIcon(firstString(raw, ['iconUrl', 'icon_url', 'icon']), marketplaceUrl);
  return {
    id,
    display_name: displayName,
    ...(shortDescription !== undefined ? { short_description: shortDescription } : {}),
    ...(longDescription !== undefined ? { long_description: longDescription } : {}),
    ...(version !== undefined ? { version } : {}),
    ...(maintainers !== undefined ? { maintainers } : {}),
    ...(iconUrl !== undefined ? { icon_url: iconUrl } : {}),
    ...(homepage !== undefined && isCredentialFreeHttpUrl(homepage) ? { homepage } : {}),
    ...(shareUrl !== undefined && isCredentialFreeHttpUrl(shareUrl) ? { share_url: shareUrl } : {}),
    ...(sha256sum !== undefined && SHA256_RE.test(sha256sum) ? { sha256sum } : {}),
    install_source: installSource,
  };
}

function rawEntries(payload: unknown): readonly unknown[] {
  if (Array.isArray(payload)) return payload;
  if (isRecord(payload)) {
    if (Array.isArray(payload['plugins'])) return payload['plugins'];
    if (Array.isArray(payload['entries'])) return payload['entries'];
  }
  throw new Error('Marketplace index must be an array or an object with "plugins" or "entries"');
}

export async function readCappedBodyText(
  response: Response,
  maxBytes: number,
): Promise<{ readonly kind: 'ok'; readonly text: string } | { readonly kind: 'too_large' }> {
  if (!response.body) {
    return { kind: 'ok', text: '' };
  }
  const reader = response.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          return { kind: 'too_large' };
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return { kind: 'ok', text: Buffer.concat(chunks).toString('utf8') };
}

async function fetchCustomMarketplaceEntries(
  url: string,
  locale: string | undefined,
): Promise<PluginCustomMarketplaceEntryWire[]> {
  const response = await fetch(url, {
    headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
    redirect: 'follow',
    signal: AbortSignal.timeout(CUSTOM_MARKETPLACE_FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`HTTP ${response.status}`);
  }
  const body = await readCappedBodyText(response, CUSTOM_MARKETPLACE_MAX_BYTES);
  if (body.kind === 'too_large') {
    throw new Error(`Marketplace index exceeds ${CUSTOM_MARKETPLACE_MAX_BYTES} bytes`);
  }
  const entries: PluginCustomMarketplaceEntryWire[] = [];
  const seen = new Set<string>();
  for (const raw of rawEntries(JSON.parse(body.text))) {
    const entry = normalizeCustomMarketplaceEntry(raw, url, locale);
    if (entry === undefined || seen.has(entry.id)) continue;
    seen.add(entry.id);
    entries.push(entry);
    if (entries.length >= CUSTOM_MARKETPLACE_MAX_ENTRIES) break;
  }
  return entries;
}

export async function loadCustomMarketplaces(
  sources: readonly CustomMarketplaceSource[],
  locale?: string,
): Promise<PluginCustomMarketplaceWire[]> {
  return Promise.all(
    sources.map(async (source): Promise<PluginCustomMarketplaceWire> => {
      const base = {
        id: source.id,
        plugin_id: source.pluginId,
        title: source.title,
        url: source.url,
      };
      try {
        return { ...base, entries: await fetchCustomMarketplaceEntries(source.url, locale) };
      } catch (error) {
        return {
          ...base,
          entries: [],
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }),
  );
}
