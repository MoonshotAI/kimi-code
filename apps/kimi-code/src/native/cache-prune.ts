import { mkdirSync, readFileSync, readdirSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { lstat, readFile, readdir, rename, rm, rmdir } from 'node:fs/promises';
import { hostname as osHostname } from 'node:os';
import { join } from 'node:path';

export const CACHE_KINDS = ['native', 'web'] as const;
export type CacheKind = (typeof CACHE_KINDS)[number];

export const RECENT_USE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

const REMOVING_PREFIX = '.removing-';
const LEASE_DIR = '.in-use';
const HASH_DIR_PATTERN = /^[a-f0-9]{64}$/;

export type PruneSkipReason = 'previous' | 'recent' | 'in-use' | 'unexpected-content' | 'busy';

export interface PruneOptions {
  readonly cacheBase: string;
  readonly version: string;
  readonly target: string;
  readonly now?: number;
  readonly graceMs?: number;
  readonly hostname?: string;
  readonly isProcessAlive?: (pid: number) => boolean;
}

export interface PruneResult {
  readonly removed: string[];
  readonly kept: Array<{ path: string; reason: PruneSkipReason }>;
  readonly errors: Array<{ path: string; error: unknown }>;
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function looksLikeCacheUnit(unit: string): Promise<boolean> {
  const entries = await readdir(unit, { withFileTypes: true });
  return entries.every((entry) => entry.isDirectory() && HASH_DIR_PATTERN.test(entry.name));
}

async function hasLiveLease(
  unit: string,
  hostname: string,
  alive: (pid: number) => boolean,
): Promise<boolean> {
  for (const hash of await readdir(unit)) {
    const leaseDir = join(unit, hash, LEASE_DIR);
    let leases: string[];
    try {
      leases = await readdir(leaseDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      return true;
    }
    for (const lease of leases) {
      const pid = Number(lease);
      if (!Number.isSafeInteger(pid) || pid <= 0) return true;
      let owner: string;
      try {
        owner = (await readFile(join(leaseDir, lease), 'utf-8')).trim();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        return true;
      }
      if (owner !== hostname || alive(pid)) return true;
    }
  }
  return false;
}

async function pruneKind(kind: CacheKind, options: PruneOptions, result: PruneResult): Promise<void> {
  const { cacheBase, version, target } = options;
  const now = options.now ?? Date.now();
  const graceMs = options.graceMs ?? RECENT_USE_GRACE_MS;
  const hostname = options.hostname ?? osHostname();
  const alive = options.isProcessAlive ?? isProcessAlive;
  const kindDir = join(cacheBase, kind);

  let entries;
  try {
    entries = await readdir(kindDir, { withFileTypes: true });
  } catch {
    return;
  }

  const units: Array<{ versionDir: string; name: string; path: string; mtimeMs: number }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const path = join(kindDir, entry.name);
    if (entry.name.startsWith(REMOVING_PREFIX)) {
      try {
        await rm(path, { recursive: true, force: true });
        result.removed.push(path);
      } catch (error) {
        result.errors.push({ path, error });
      }
      continue;
    }
    if (entry.name.startsWith('.') || entry.name === version) continue;
    const unit = join(path, target);
    try {
      const st = await lstat(unit);
      if (!st.isDirectory()) continue;
      if (!(await looksLikeCacheUnit(unit))) {
        result.kept.push({ path: unit, reason: 'unexpected-content' });
        continue;
      }
      units.push({ versionDir: path, name: entry.name, path: unit, mtimeMs: st.mtimeMs });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') result.errors.push({ path: unit, error });
    }
  }

  units.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const [index, unit] of units.entries()) {
    if (index === 0) {
      result.kept.push({ path: unit.path, reason: 'previous' });
      continue;
    }
    if (now - unit.mtimeMs < graceMs) {
      result.kept.push({ path: unit.path, reason: 'recent' });
      continue;
    }
    try {
      if (await hasLiveLease(unit.path, hostname, alive)) {
        result.kept.push({ path: unit.path, reason: 'in-use' });
        continue;
      }
    } catch (error) {
      result.errors.push({ path: unit.path, error });
      continue;
    }

    const trash = join(kindDir, `${REMOVING_PREFIX}${unit.name}-${target}-${process.pid}-${now}`);
    try {
      await rename(unit.path, trash);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        result.kept.push({ path: unit.path, reason: 'busy' });
      }
      continue;
    }
    try {
      await rm(trash, { recursive: true, force: true });
      result.removed.push(unit.path);
    } catch (error) {
      result.errors.push({ path: trash, error });
    }
    try {
      await rmdir(unit.versionDir);
    } catch {}
  }
}

export async function pruneOtherVersionCaches(options: PruneOptions): Promise<PruneResult> {
  const result: PruneResult = { removed: [], kept: [], errors: [] };
  for (const kind of CACHE_KINDS) {
    await pruneKind(kind, options, result);
  }
  return result;
}

export function markCacheUsed(unit: string): void {
  try {
    const now = new Date();
    utimesSync(unit, now, now);
  } catch {}
}

const heldLeases = new Set<string>();

export function holdCacheLease(hashDir: string): void {
  if (heldLeases.has(hashDir)) return;
  heldLeases.add(hashDir);
  const leaseDir = join(hashDir, LEASE_DIR);
  const lease = join(leaseDir, String(process.pid));
  const host = osHostname();
  try {
    mkdirSync(leaseDir, { recursive: true });
    for (const other of readdirSync(leaseDir)) {
      const pid = Number(other);
      if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid || isProcessAlive(pid)) continue;
      const path = join(leaseDir, other);
      if (readFileSync(path, 'utf-8').trim() === host) unlinkSync(path);
    }
    writeFileSync(lease, `${host}\n`);
  } catch {
    return;
  }
  process.once('exit', () => {
    try {
      unlinkSync(lease);
    } catch {}
  });
}
