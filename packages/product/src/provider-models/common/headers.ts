const BLOCKED_REQUEST_HEADERS = new Set([
  'connection',
  'content-length',
  'cookie',
  'host',
  'keep-alive',
  'origin',
  'referer',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

const HEADER_NAME_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

const CROSS_ORIGIN_SAFE_HEADERS = new Set([
  'accept',
  'anthropic-version',
  'anthropic-dangerous-direct-browser-access',
]);

export function buildModelsRequestHeaders(
  type: string,
  apiKey: string,
): Record<string, string> {
  const key = apiKey.trim();
  if (type === 'anthropic') {
    return {
      ...(key === '' ? {} : { 'x-api-key': key }),
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    };
  }
  if (type === 'google-genai') {
    return key === '' ? {} : { 'x-goog-api-key': key };
  }
  return key === '' ? {} : { authorization: `Bearer ${key}` };
}

export function sanitizeModelsHeaders(
  headers: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  if (headers === undefined) return {};
  const out: Record<string, string> = {};
  for (const [rawName, rawValue] of Object.entries(headers)) {
    const name = rawName.trim().toLowerCase();
    if (!HEADER_NAME_PATTERN.test(name)) continue;
    if (
      BLOCKED_REQUEST_HEADERS.has(name) ||
      name.startsWith('sec-') ||
      name.startsWith('proxy-')
    ) {
      continue;
    }
    if (/[\r\n\0]/.test(rawValue)) continue;
    out[name] = rawValue.trim();
  }
  return out;
}

export function withoutCredentialHeaders(
  headers: Readonly<Record<string, string>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => CROSS_ORIGIN_SAFE_HEADERS.has(name.toLowerCase())),
  );
}

const DIAGNOSTIC_NON_SECRET_HEADERS = new Set([
  'accept',
  'accept-encoding',
  'accept-language',
  'anthropic-dangerous-direct-browser-access',
  'anthropic-version',
  'cache-control',
  'content-type',
  'user-agent',
]);

const MIN_DIAGNOSTIC_SECRET_LENGTH = 4;

export function sensitiveModelsHeaderValues(
  headers: Readonly<Record<string, string>> | undefined,
): string[] {
  if (headers === undefined) return [];
  const values = new Set<string>();
  for (const [rawName, rawValue] of Object.entries(headers)) {
    const name = rawName.trim().toLowerCase();
    if (DIAGNOSTIC_NON_SECRET_HEADERS.has(name)) continue;
    const value = rawValue.trim();
    if (value.length >= MIN_DIAGNOSTIC_SECRET_LENGTH) values.add(value);
    if ((name === 'authorization' || name === 'proxy-authorization') && value.includes(' ')) {
      const credential = value.slice(value.indexOf(' ') + 1).trim();
      if (credential.length >= MIN_DIAGNOSTIC_SECRET_LENGTH) values.add(credential);
    }
  }
  return [...values].toSorted((a, b) => b.length - a.length);
}
