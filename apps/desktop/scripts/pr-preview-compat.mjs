import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_DESKTOP_ROOT = fileURLToPath(new URL('..', import.meta.url));
const IGNORED_NATIVE_NAMES = new Set(['dist', '.DS_Store', 'Thumbs.db']);

function normalizeTextLF(text) {
  return text.replaceAll('\r\n', '\n');
}

function walkNativeSourceFiles(dir, relativePrefix = '') {
  if (!existsSync(dir)) return [];
  const entries = readdirSync(dir, { withFileTypes: true }).toSorted((a, b) => a.name.localeCompare(b.name));
  const files = [];
  for (const entry of entries) {
    if (IGNORED_NATIVE_NAMES.has(entry.name)) continue;
    const rel = relativePrefix === '' ? entry.name : posix.join(relativePrefix, entry.name);
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkNativeSourceFiles(full, rel));
    } else if (entry.isFile()) {
      files.push({ rel, full });
    }
  }
  return files;
}

export function computeNativeSourceHash(desktopRoot = DEFAULT_DESKTOP_ROOT) {
  const nativeRoot = join(desktopRoot, 'native');
  const hash = createHash('sha256');
  for (const file of walkNativeSourceFiles(nativeRoot)) {
    const content = normalizeTextLF(readFileSync(file.full, 'utf8'));
    hash.update(`${file.rel}\0${Buffer.byteLength(content, 'utf8')}\0`);
    hash.update(content, 'utf8');
    hash.update('\0');
  }
  return hash.digest('hex');
}

export function computeWindowsBashLockHash(desktopRoot = DEFAULT_DESKTOP_ROOT) {
  const lockPath = join(desktopRoot, 'build', 'windows-bash-packages.lock.json');
  if (!existsSync(lockPath)) return '';
  const content = normalizeTextLF(readFileSync(lockPath, 'utf8'));
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function resolveInstalledPackageVersion(desktopRoot, packageName, fallbackSpec) {
  const installedPkgPath = join(desktopRoot, 'node_modules', ...packageName.split('/'), 'package.json');
  if (existsSync(installedPkgPath)) {
    try {
      const parsed = JSON.parse(readFileSync(installedPkgPath, 'utf8'));
      if (typeof parsed.version === 'string' && parsed.version.trim() !== '') {
        return parsed.version.trim();
      }
    } catch {}
  }
  return String(fallbackSpec ?? '').replace(/^[~^]/, '');
}

export function electronAbiMajor(electronVersion) {
  const match = /^(\d+)\./.exec(String(electronVersion).trim());
  return match ? Number(match[1]) : 0;
}

export function computeHostCompat(desktopRoot = DEFAULT_DESKTOP_ROOT) {
  const pkg = JSON.parse(readFileSync(join(desktopRoot, 'package.json'), 'utf8'));
  const electronSpec = pkg.devDependencies?.electron ?? pkg.dependencies?.electron ?? '';
  const nodePtySpec = pkg.dependencies?.['node-pty'] ?? '';
  const electronVersion = resolveInstalledPackageVersion(desktopRoot, 'electron', electronSpec);
  const nodePtyVersion = resolveInstalledPackageVersion(desktopRoot, 'node-pty', nodePtySpec);
  return {
    desktopVersion: String(pkg.version ?? '0.0.0'),
    electronVersion,
    electronMajor: electronAbiMajor(electronVersion),
    nodePtyVersion,
    nativeSourceHash: computeNativeSourceHash(desktopRoot),
    windowsBashLockHash: computeWindowsBashLockHash(desktopRoot),
  };
}

export const HOST_COMPAT = computeHostCompat();
