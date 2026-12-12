type Translate = (key: string, params?: Record<string, unknown>) => string;

const INSTALL_FROM_PREFIX = 'Cannot install plugin from ';
const MISSING_MANIFEST_SUFFIX = ': No manifest at kimi.plugin.json or .kimi-plugin/plugin.json';

export function pluginErrorMessage(error: string | undefined, t: Translate): string | undefined {
  if (error === undefined) return undefined;
  if (!error.startsWith(INSTALL_FROM_PREFIX) || !error.endsWith(MISSING_MANIFEST_SUFFIX)) {
    return error;
  }
  const source = error.slice(INSTALL_FROM_PREFIX.length, -MISSING_MANIFEST_SUFFIX.length);
  if (source === '') return error;
  return t('settings.plugins.missingManifest', { source });
}

export interface CustomPluginInstallFailure {
  message: string;
  raw: string;
  expandable: boolean;
}

const DOWNLOAD_ERROR_RE =
  /network error calling|fetch failed|failed to fetch|etimedout|econnreset|econnrefused|enotfound|eai_again|und_err|timed?\s*out|operation was aborted|rate limit|\bhttp (?:429|5\d\d)\b/i;
const NOT_FOUND_ERROR_RE =
  /^Plugin root does not exist:|^Plugin root is not a directory:|not found or not accessible|\bhttp (?:401|403|404)\b/i;
const INVALID_PLUGIN_ERROR_RE =
  /^Cannot install plugin (?:from|at) |^Failed to open zip:|^Path traversal detected in zip entry:|from archive:|^Plugin manifest ID mismatch:|after installation reload|SHA-256 mismatch/i;
const INVALID_SOURCE_PREFIX_RE = /^(?:git@|ssh:|git:|ftp:|file:|~[/\\]|[.]{1,2}[/\\])/i;

function isNonZipWebUrl(source: string): boolean {
  let url: URL;
  try {
    url = new URL(source.trim());
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  const host = url.hostname.toLowerCase();
  const pathname = url.pathname.toLowerCase();
  if (pathname.endsWith('.zip') || host === 'codeload.github.com') return false;
  if ((host === 'github.com' || host === 'www.github.com') && pathname.includes('/archive/')) {
    return false;
  }
  return true;
}

export function describeCustomPluginInstallError(
  error: string | undefined,
  source: string,
  t: Translate,
): CustomPluginInstallFailure | undefined {
  if (error === undefined) return undefined;
  if (/^Blocked by managed policy:/i.test(error)) {
    return { message: t('extensions.addPluginErrorPolicy'), raw: error, expandable: false };
  }
  if (DOWNLOAD_ERROR_RE.test(error)) {
    return { message: t('extensions.addPluginErrorDownload'), raw: error, expandable: true };
  }
  if (NOT_FOUND_ERROR_RE.test(error)) {
    return { message: t('extensions.addPluginErrorNotFound'), raw: error, expandable: false };
  }
  if (
    /^Plugin root must be an absolute path/i.test(error) ||
    INVALID_SOURCE_PREFIX_RE.test(source.trim()) ||
    (/^Failed to open zip:/i.test(error) && isNonZipWebUrl(source))
  ) {
    return { message: t('extensions.addPluginErrorInvalidSource'), raw: error, expandable: false };
  }
  if (INVALID_PLUGIN_ERROR_RE.test(error)) {
    return { message: t('extensions.addPluginErrorInvalidPlugin'), raw: error, expandable: true };
  }
  return { message: t('extensions.addPluginErrorInstallFailed'), raw: error, expandable: true };
}
