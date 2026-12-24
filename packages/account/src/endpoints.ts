export const DEFAULT_KIMI_CODE_BASE_URL = 'https://api.kimi.com/coding/v1';
const GLOBAL_KIMI_CODE_BASE_URL = 'https://api.kimi.ai/coding/v1';

export function kimiCodeBaseUrl(): string {
  return normalizeBaseUrl(process.env['KIMI_CODE_BASE_URL'] ?? DEFAULT_KIMI_CODE_BASE_URL);
}

export function resolveKimiCodeBaseUrl(baseUrl?: string): string {
  return baseUrl === undefined ? kimiCodeBaseUrl() : normalizeBaseUrl(baseUrl);
}

export function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '');
}

export function isManagedKimiCodeBaseUrl(baseUrl: string | undefined): boolean {
  if (baseUrl === undefined) return false;
  const candidate = parseNormalizedUrl(baseUrl);
  if (candidate === undefined) return false;
  const envOverride = process.env['KIMI_CODE_BASE_URL'];
  const managed =
    envOverride !== undefined
      ? [envOverride]
      : [DEFAULT_KIMI_CODE_BASE_URL, GLOBAL_KIMI_CODE_BASE_URL];
  return managed.some((url) => parseNormalizedUrl(url) === candidate);
}

function parseNormalizedUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    return `${url.origin.toLowerCase()}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return undefined;
  }
}
