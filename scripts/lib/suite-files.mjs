import { existsSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export const TEST_FILE_PATTERN = /\.(test|spec)\.tsx?$/;

/**
 * Every test file under `roots`, as package-relative POSIX paths, sorted.
 * `src` covers `src/human/test`, which the package runner names explicitly.
 */
export function discoverSuiteFiles(packageDir, roots = ['test', 'src']) {
  const files = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('dist')) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (TEST_FILE_PATTERN.test(entry.name)) files.push(path);
    }
  };
  for (const root of roots) {
    const absolute = join(packageDir, root);
    if (existsSync(absolute)) walk(absolute);
  }
  return files
    .map((file) => relative(packageDir, file).split(sep).join('/'))
    .sort((a, b) => a.localeCompare(b));
}
