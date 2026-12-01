import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

interface Manifest {
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
  readonly peerDependencies?: Record<string, string>;
  readonly optionalDependencies?: Record<string, string>;
}

/**
 * The directories whose sources can reach a `~icons/...` specifier from the
 * package under test: the package itself plus every workspace package it
 * depends on, directly or transitively. The preload runs once per test file,
 * so scanning all of `packages/` would repeat the whole repository walk in
 * every process; scanning only the current package would miss an icon that a
 * workspace dependency's source imports.
 */
export function iconScanRoots(cwd: string, repoRoot: string): string[] {
  const roots = new Set<string>([cwd]);
  const queue = [cwd];
  while (queue.length > 0) {
    const directory = queue.pop();
    if (directory === undefined) break;
    const manifestPath = join(directory, 'package.json');
    if (!existsSync(manifestPath)) continue;
    let manifest: Manifest;
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest;
    } catch {
      continue;
    }
    const names = Object.keys({
      ...manifest.dependencies,
      ...manifest.devDependencies,
      ...manifest.peerDependencies,
      ...manifest.optionalDependencies,
    });
    for (const name of names) {
      const short = name.replace(/^@[^/]+\//, '');
      for (const base of ['packages', 'apps']) {
        const candidate = join(repoRoot, base, short);
        if (roots.has(candidate) || !existsSync(join(candidate, 'package.json'))) continue;
        roots.add(candidate);
        queue.push(candidate);
      }
    }
  }
  return [...roots];
}

export function collectIconSpecifiers(roots: readonly string[]): Set<string> {
  const specifiers = new Set<string>();
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(path);
        continue;
      }
      if (!entry.name.endsWith('.ts') && !entry.name.endsWith('.vue')) continue;
      const source = readFileSync(path, 'utf8');
      for (const match of source.matchAll(/~icons\/[A-Za-z0-9_./?=&-]+/g)) {
        specifiers.add(match[0]);
      }
    }
  };
  for (const root of roots) {
    if (existsSync(root)) walk(root);
  }
  return specifiers;
}
