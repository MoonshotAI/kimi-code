import { type Dirent, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { lstat, open, readFile, readdir, rename, rm, rmdir, unlink, utimes, writeFile } from 'node:fs/promises';
import { hostname as osHostname } from 'node:os';
import { join } from 'node:path';

export const CACHE_KINDS = ['native', 'web'] as const;
export type CacheKind = (typeof CACHE_KINDS)[number];

export const RECENT_USE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

const REMOVING_PREFIX = '.removing-';
const LEASE_DIR = '.in-use';
const UNUSED_SINCE_FILE = '.unused-since';
const IGNORED_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);
const HASH_DIR_PATTERN = /^[a-f0-9]{64}$/;

export type PruneSkipReason = 'previous' | 'recent' | 'first-seen' | 'in-use' | 'unexpected-content' | 'busy';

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

function isIgnorable(entry: Dirent): boolean {
  return entry.isFile() && IGNORED_FILES.has(entry.name);
}

async function looksLikeCacheUnit(unit: string): Promise<boolean> {
  const entries = await readdir(unit, { withFileTypes: true });
  return entries.every(
    (entry) =>
      (entry.isDirectory() && HASH_DIR_PATTERN.test(entry.name)) ||
      isIgnorable(entry) ||
      (entry.isFile() && entry.name === UNUSED_SINCE_FILE),
  );
}

async function hasLiveLease(
  unit: string,
  hostname: string,
  alive: (pid: number) => boolean,
): Promise<boolean> {
  for (const hash of await readdir(unit, { withFileTypes: true })) {
    if (!hash.isDirectory()) continue;
    const leaseDir = join(unit, hash.name, LEASE_DIR);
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

async function hasFileInUse(dir: string): Promise<boolean> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (await hasFileInUse(path)) return true;
      continue;
    }
    if (!entry.isFile()) continue;
    try {
      await (await open(path, 'r+')).close();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return true;
    }
  }
  return false;
}

async function unusedSince(unit: string, unitTimes: { atime: Date; mtime: Date }, now: number): Promise<number> {
  const stamp = join(unit, UNUSED_SINCE_FILE);
  try {
    return (await lstat(stamp)).mtimeMs;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  await writeFile(stamp, '');
  await utimes(stamp, new Date(now), new Date(now));
  await utimes(unit, unitTimes.atime, unitTimes.mtime);
  return now;
}

async function removeVersionDirIfEmpty(versionDir: string, olderThan?: number): Promise<void> {
  try {
    if (olderThan !== undefined && (await lstat(versionDir)).mtimeMs >= olderThan) return;
    const entries = await readdir(versionDir, { withFileTypes: true });
    if (!entries.every(isIgnorable)) return;
    for (const entry of entries) await unlink(join(versionDir, entry.name));
    await rmdir(versionDir);
  } catch {}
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

  const units: Array<{ versionDir: string; name: string; path: string; atime: Date; mtime: Date }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const path = join(kindDir, entry.name);
    if (entry.name.startsWith(REMOVING_PREFIX)) {
      try {
        if (await hasLiveLease(path, hostname, alive)) continue;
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
      units.push({ versionDir: path, name: entry.name, path: unit, atime: st.atime, mtime: st.mtime });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        await removeVersionDirIfEmpty(path, now - graceMs);
      } else {
        result.errors.push({ path: unit, error });
      }
    }
  }

  units.sort((a, b) => b.mtime.getTime() - a.mtime.getTime());
  for (const [index, unit] of units.entries()) {
    if (index === 0) {
      result.kept.push({ path: unit.path, reason: 'previous' });
      continue;
    }
    if (now - unit.mtime.getTime() < graceMs) {
      result.kept.push({ path: unit.path, reason: 'recent' });
      continue;
    }
    try {
      if (await hasLiveLease(unit.path, hostname, alive)) {
        result.kept.push({ path: unit.path, reason: 'in-use' });
        continue;
      }
      if (now - (await unusedSince(unit.path, unit, now)) < graceMs) {
        result.kept.push({ path: unit.path, reason: 'first-seen' });
        continue;
      }
      if (await hasFileInUse(unit.path)) {
        result.kept.push({ path: unit.path, reason: 'busy' });
        continue;
      }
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
      if (await hasLiveLease(trash, hostname, alive)) {
        await rename(trash, unit.path);
        result.kept.push({ path: unit.path, reason: 'in-use' });
        continue;
      }
      await rm(trash, { recursive: true, force: true });
      result.removed.push(unit.path);
    } catch (error) {
      result.errors.push({ path: trash, error });
    }
    await removeVersionDirIfEmpty(unit.versionDir);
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

const leasesReleasedOnExit = new Set<string>();

function leasePath(hashDir: string): string {
  return join(hashDir, LEASE_DIR, String(process.pid));
}

export function holdsCacheLease(hashDir: string): boolean {
  return existsSync(leasePath(hashDir));
}

export function holdCacheLease(hashDir: string): void {
  const lease = leasePath(hashDir);
  if (existsSync(lease)) return;
  const leaseDir = join(hashDir, LEASE_DIR);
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
  if (leasesReleasedOnExit.has(lease)) return;
  leasesReleasedOnExit.add(lease);
  process.once('exit', () => {
    try {
      unlinkSync(lease);
    } catch {}
  });
}
