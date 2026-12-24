export const PLUGIN_INSTALL_SOURCE_MAX_LENGTH = 2048;

const PLUGIN_CATALOG_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SSH_GIT_SOURCE = /^git@[A-Za-z0-9.-]+:[A-Za-z0-9._/-]+(?:\.git)?(?:#[A-Za-z0-9._/-]+(?::[A-Za-z0-9._/-]+)?)?$/;
const HTTP_SOURCE_PREFIX = /^https?:\/\/[^/?#\s]/i;

export type PluginInstallRequest = { source: string } | { catalogId: string };

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function isAllowedHttpSource(source: string): boolean {
  if (!HTTP_SOURCE_PREFIX.test(source) || source.includes('\\')) return false;
  let parsed: URL;
  try {
    parsed = new URL(source);
  } catch {
    return false;
  }
  return (
    (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
    parsed.username === '' &&
    parsed.password === '' &&
    parsed.hostname !== ''
  );
}

function isAllowedSshGitSource(source: string): boolean {
  if (!SSH_GIT_SOURCE.test(source)) return false;
  const path = source.slice(source.indexOf(':') + 1);
  return path.split(/[/:#]/).every((segment) => segment !== '.' && segment !== '..');
}

export function isAllowedRemotePluginInstallSource(source: unknown): source is string {
  if (typeof source !== 'string') return false;
  if (source.length === 0 || source.length > PLUGIN_INSTALL_SOURCE_MAX_LENGTH) return false;
  if (hasControlCharacter(source) || source.trim() !== source) return false;
  return isAllowedHttpSource(source) || isAllowedSshGitSource(source);
}

export function isValidPluginCatalogId(id: unknown): id is string {
  return typeof id === 'string' && PLUGIN_CATALOG_ID.test(id);
}

export function parsePluginInstallQuery(search: string): string | null {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search);
  } catch {
    return null;
  }
  const values = params.getAll('installPlugin');
  if (values.length !== 1) return null;
  const source = values[0]!;
  return isAllowedRemotePluginInstallSource(source) ? source : null;
}

export function stripPluginInstallQuery(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (!url.searchParams.has('installPlugin')) return null;
  url.searchParams.delete('installPlugin');
  return `${url.pathname}${url.search}${url.hash}`;
}
