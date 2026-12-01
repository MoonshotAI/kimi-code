import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const specPattern = /^apps\/desktop\/e2e\/(?!fixtures\/)[A-Za-z0-9._/-]+\.spec\.ts$/;
const desktopPrefix = 'apps/desktop/';

export function selectE2eSpecs(input, options = {}) {
  const root = options.root ?? process.cwd();
  const exists = options.exists ?? ((path) => existsSync(resolve(root, path)));
  const changed = [...new Set(input.split(/\r?\n/).map(line => line.trim()).filter(Boolean))];

  const shared = changed.filter(path => !specPattern.test(path));
  if (changed.length === 0) {
    return { mode: 'full', specs: [], reason: 'no changed files reported', shared, deleted: [] };
  }
  if (shared.length > 0) {
    return { mode: 'full', specs: [], reason: `${shared.length} non-spec file(s) changed`, shared, deleted: [] };
  }

  const deleted = changed.filter(path => !exists(path));
  const specs = changed.filter(path => exists(path)).map(path => path.slice(desktopPrefix.length)).sort();
  if (specs.length === 0) return { mode: 'none', specs, reason: 'only deleted specs changed', shared, deleted };
  return { mode: 'specs', specs, reason: `${specs.length} changed spec(s)`, shared, deleted };
}

export function main(input = readFileSync(0, 'utf8'), env = process.env, log = console.log) {
  const result = selectE2eSpecs(input);
  if (result.shared.length > 0) {
    const listed = result.shared.slice(0, 20).map(path => `  ${path}`);
    if (result.shared.length > listed.length) listed.push(`  ... and ${result.shared.length - listed.length} more`);
    log(`Changed files outside the e2e specs:\n${listed.join('\n')}`);
  }
  for (const path of result.deleted) log(`Skipping deleted spec ${path}`);
  log(`Desktop e2e mode: ${result.mode} (${result.reason})`);
  for (const spec of result.specs) log(`  ${spec}`);
  if (env.GITHUB_OUTPUT) {
    appendFileSync(env.GITHUB_OUTPUT, `mode=${result.mode}\nspecs=${result.specs.join(' ')}\n`);
  }
  return result;
}

const invokedDirectly = import.meta.main === true
  || process.argv[1] === fileURLToPath(import.meta.url);

if (invokedDirectly) main();
