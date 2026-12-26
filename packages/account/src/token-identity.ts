import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { KimiTokenIdentity } from './types';
import { isRecord } from './utils';

export const KIMI_BUSINESS_ID_CACHE_FILENAME = 'business-ids.json';

export function userIdFromAccessToken(accessToken: string): string | undefined {
  const payload = accessToken.split('.')[1];
  if (payload === undefined) return undefined;
  try {
    const claims: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8'));
    const userId = isRecord(claims) ? claims['user_id'] : undefined;
    return typeof userId === 'string' && userId.length > 0 ? userId : undefined;
  } catch {
    return undefined;
  }
}

export function tokenIdentity(homeDir: string, accessToken: string): KimiTokenIdentity {
  const userId = userIdFromAccessToken(accessToken);
  if (userId === undefined) return {};
  return { userId, businessId: readBusinessIds(homeDir)[userId] };
}

export function isCompleteIdentity(identity: KimiTokenIdentity): boolean {
  return identity.userId === undefined || identity.businessId !== undefined;
}

export type KimiWorkspaceKind = 'personal' | 'business' | 'unknown';

export function workspaceKindOf(
  identity: KimiTokenIdentity | null | undefined,
): KimiWorkspaceKind {
  if (identity?.businessId === undefined) return 'unknown';
  return identity.businessId.length > 0 ? 'business' : 'personal';
}

export function cacheBusinessId(homeDir: string, userId: string, businessId: string): void {
  const businessIds = readBusinessIds(homeDir);
  if (businessIds[userId] === businessId) return;
  try {
    mkdirSync(homeDir, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(homeDir, KIMI_BUSINESS_ID_CACHE_FILENAME),
      `${JSON.stringify({ version: 1, businessIds: { ...businessIds, [userId]: businessId } })}\n`,
      { encoding: 'utf-8', mode: 0o600 },
    );
  } catch {}
}

function readBusinessIds(homeDir: string): Record<string, string> {
  try {
    const value: unknown = JSON.parse(
      readFileSync(join(homeDir, KIMI_BUSINESS_ID_CACHE_FILENAME), 'utf-8'),
    );
    if (isRecord(value) && value['version'] === 1 && isRecord(value['businessIds'])) {
      return Object.fromEntries(
        Object.entries(value['businessIds']).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      );
    }
  } catch {}
  return {};
}
