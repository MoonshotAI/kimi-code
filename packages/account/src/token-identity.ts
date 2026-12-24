import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import lockfile from 'proper-lockfile';

import { writeIdentityFile } from './identity-file';
import type { KimiOAuthToolkit, KimiOAuthWorkspaceOptions } from './toolkit';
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

export async function resolveAccountIdentity(
  account: Pick<KimiOAuthToolkit, 'getCachedIdentity' | 'ensureIdentity'>,
  provider: string,
  auth: KimiOAuthWorkspaceOptions,
  options: {
    readonly waitForResolution: boolean;
    readonly onResolved: (identity: KimiTokenIdentity) => void;
  },
): Promise<KimiTokenIdentity | null> {
  const cached = await account.getCachedIdentity(provider, auth.oauthRef).catch(() => null);
  if (cached?.userId === undefined || cached.businessId !== undefined) return cached;
  const resolving = account.ensureIdentity(provider, auth).catch(() => null);
  if (options.waitForResolution) return (await resolving) ?? cached;
  void resolving.then((resolved) => {
    if (resolved !== null) options.onResolved(resolved);
  });
  return cached;
}

export type KimiWorkspaceKind = 'personal' | 'business' | 'unknown';

export function workspaceKindOf(
  identity: KimiTokenIdentity | null | undefined,
): KimiWorkspaceKind {
  if (identity?.businessId === undefined) return 'unknown';
  return identity.businessId.length > 0 ? 'business' : 'personal';
}

export async function cacheBusinessId(homeDir: string, userId: string, businessId: string): Promise<void> {
  const path = join(homeDir, KIMI_BUSINESS_ID_CACHE_FILENAME);
  try {
    mkdirSync(homeDir, { recursive: true, mode: 0o700 });
    const release = await lockfile.lock(path, {
      realpath: false,
      retries: { retries: 10, minTimeout: 10, maxTimeout: 100 },
      onCompromised: () => {},
    });
    try {
      const businessIds = readBusinessIds(homeDir);
      if (businessIds[userId] === businessId) return;
      const next = { version: 1, businessIds: { ...businessIds, [userId]: businessId } };
      writeIdentityFile(path, `${JSON.stringify(next)}\n`);
    } finally {
      await release();
    }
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
