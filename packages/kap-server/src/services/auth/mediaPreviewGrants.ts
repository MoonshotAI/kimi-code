import { randomBytes } from 'node:crypto';

export const MEDIA_PREVIEW_GRANT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_GRANTS = 512;
export const MEDIA_PREVIEW_CHUNK_BYTES = 4 * 1024 * 1024;
export const MEDIA_PREVIEW_TOKEN_QUERY = 'media_preview_token';

function canonicalTarget(raw: string): string | null {
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('#')) return null;
  const url = new URL(raw, 'http://media-preview.invalid');
  const path = url.pathname.replace(/^\/api\/v1\/hosts\/[^/]+\/proxy(?=\/api\/v1\/)/, '');
  const allowed = path === '/api/v1/fs:content'
    ? new Set(['path', 'environment_id'])
    : /^\/api\/v1\/sessions\/[^/]+\/fs\/.+:download$/.test(path)
      ? new Set(['allow_external_symlinks'])
      : null;
  if (allowed === null) return null;
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1) return null;
  }
  url.searchParams.sort();
  return `${url.pathname}${url.search}`;
}

export class MediaPreviewGrants {
  private readonly grants = new Map<string, { target: string; expiresAt: number; size?: number }>();

  create(target: string): { token: string; target: string } | null {
    const canonical = canonicalTarget(target);
    if (canonical === null) return null;
    const now = Date.now();
    for (const [token, grant] of this.grants) {
      if (grant.expiresAt <= now) this.grants.delete(token);
    }
    if (this.grants.size >= MAX_GRANTS) return null;
    const token = randomBytes(32).toString('hex');
    this.grants.set(token, { target: canonical, expiresAt: now + MEDIA_PREVIEW_GRANT_TTL_MS });
    return { token, target: canonical };
  }

  authorize(method: string, rawUrl: string): { size?: number } | null {
    if (method !== 'GET' && method !== 'HEAD') return null;
    const url = new URL(rawUrl, 'http://media-preview.invalid');
    const tokens = url.searchParams.getAll(MEDIA_PREVIEW_TOKEN_QUERY);
    if (tokens.length !== 1) return null;
    const token = tokens[0]!;
    url.searchParams.delete(MEDIA_PREVIEW_TOKEN_QUERY);
    const target = canonicalTarget(`${url.pathname}${url.search}`);
    const grant = this.grants.get(token);
    if (grant === undefined || grant.target !== target || !this.renew(token)) return null;
    return grant;
  }

  setSize(token: string, size: number): void {
    const grant = this.grants.get(token);
    if (grant !== undefined) grant.size = size;
  }

  renew(token: string): boolean {
    const grant = this.grants.get(token);
    if (grant === undefined) return false;
    if (grant.expiresAt <= Date.now()) {
      this.grants.delete(token);
      return false;
    }
    grant.expiresAt = Date.now() + MEDIA_PREVIEW_GRANT_TTL_MS;
    return true;
  }

  revoke(token: string): void {
    this.grants.delete(token);
  }
}
