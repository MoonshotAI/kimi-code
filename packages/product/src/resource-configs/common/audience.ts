export interface ResourceConfigAudience {
  login: 'logged_in' | 'anonymous' | 'unknown';
  userLevel?: number;
  goodsVersion?: number;
  accountRegion?: 'cn' | 'oversea';
}

export interface KfcAudience {
  login?: 'all' | 'logged_in' | 'anonymous' | null;
  tiers?: number[] | null;
  goods_version?: 1 | 2 | null;
  region?: 'all' | 'cn' | 'oversea' | null;
}

function normalizeEnumValue(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

function meetsLogin(value: unknown, audience: ResourceConfigAudience): boolean {
  const login = normalizeEnumValue(value);
  if (login === null || login === 'all') return true;
  if (login === 'logged_in' || login === 'anonymous') return audience.login === login;
  return false;
}

function parseTier(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.trunc(value);
}

function meetsTiers(value: unknown, audience: ResourceConfigAudience): boolean {
  if (value === undefined || value === null) return true;
  if (!Array.isArray(value)) return true;
  const tiers = value.map(parseTier).filter((tier): tier is number => tier !== null);
  if (tiers.length === 0) return true;
  return audience.userLevel !== undefined && tiers.includes(Math.trunc(audience.userLevel));
}

function meetsGoodsVersion(value: unknown, audience: ResourceConfigAudience): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  const version = Math.trunc(value);
  if (version !== 1 && version !== 2) return false;
  return audience.goodsVersion === version;
}

function meetsRegion(value: unknown, audience: ResourceConfigAudience): boolean {
  const region = normalizeEnumValue(value);
  if (region === null || region === 'all') return true;
  if (region === 'cn' || region === 'oversea') return audience.accountRegion === region;
  return false;
}

export function meetsResourceConfigAudience(raw: unknown, audience: ResourceConfigAudience): boolean {
  if (raw === undefined || raw === null) return true;
  if (typeof raw !== 'object' || Array.isArray(raw)) return false;
  const kfc = raw as KfcAudience;
  return (
    meetsLogin(kfc.login, audience) &&
    meetsTiers(kfc.tiers, audience) &&
    meetsGoodsVersion(kfc.goods_version, audience) &&
    meetsRegion(kfc.region, audience)
  );
}
