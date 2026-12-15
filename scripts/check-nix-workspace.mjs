#!/usr/bin/env node
import { globSync, readFileSync } from 'node:fs';
import { join, posix, resolve, sep } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const read = (file) => readFileSync(join(root, file), 'utf8');

function workspaceMembers() {
  const lines = read('pnpm-workspace.yaml').split(/\r?\n/);
  const start = lines.findIndex((line) => /^packages:\s*(?:#.*)?$/.test(line));
  if (start === -1) throw new Error('Expected a packages list in pnpm-workspace.yaml');
  const includes = [];
  const excludes = ['**/node_modules/**'];
  for (const line of lines.slice(start + 1)) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    if (/^[\w-]+:/.test(line)) break;
    const match = trimmed.match(/^-\s+(?:'([^']+)'|"([^"]+)"|([^\s#'"]+))(?:\s+#.*)?$/);
    if (!match) throw new Error(`Unsupported pnpm-workspace.yaml packages entry: ${line}`);
    const pattern = match[1] ?? match[2] ?? match[3];
    if (pattern.startsWith('!')) excludes.push(posix.join(pattern.slice(1), 'package.json'));
    else includes.push(posix.join(pattern, 'package.json'));
  }
  const paths = new Set(globSync(includes, { cwd: root, exclude: excludes })
    .map((file) => posix.dirname(file.split(sep).join('/'))));
  if (paths.size === 0) throw new Error('No workspace package manifests found');
  const names = new Set();
  for (const dir of paths) {
    const manifest = posix.join(dir, 'package.json');
    const { name } = JSON.parse(read(manifest));
    if (typeof name !== 'string' || !name || names.has(name)) throw new Error(`Invalid or duplicate package name in ${manifest}: ${name}`);
    names.add(name);
  }
  return { workspacePaths: [...paths].map((dir) => `./${dir}`), workspaceNames: [...names] };
}

function flakeList(source, key) {
  const match = source.match(new RegExp(`^\\s*${key}\\s*=\\s*\\[([^\\]]*)\\]\\s*;`, 'm'));
  if (!match) throw new Error(`Expected literal ${key} list in flake.nix`);
  const tokens = match[1].trim().split(/\s+/).filter(Boolean);
  return tokens.map((token) => {
    const entry = key === 'workspaceNames' ? /^"([^"]+)"$/.exec(token) : /^(\.\/[^\s]+)$/.exec(token);
    if (!entry) throw new Error(`Invalid ${key} entry: ${token}`);
    return entry[1];
  });
}

try {
  const expected = workspaceMembers();
  if (!expected.workspaceNames.includes('@moonshot-ai/kimi-code')) throw new Error('CLI workspace @moonshot-ai/kimi-code missing');
  const flake = read('flake.nix').replace(/\/\*[\s\S]*?\*\/|#[^\n]*/g, '');
  for (const [key, values] of Object.entries(expected)) {
    const actual = flakeList(flake, key);
    const problems = [
      ...values.filter((value) => !actual.includes(value)).map((value) => `missing ${value}`),
      ...actual.filter((value) => !values.includes(value)).map((value) => `stale ${value}`),
      ...actual.filter((value, index) => actual.indexOf(value) !== index).map((value) => `duplicate ${value}`),
    ];
    if (problems.length) {
      console.error(`flake.nix ${key}: ${problems.join(', ')}`);
      process.exitCode = 1;
    }
  }
  if (!process.exitCode) console.log(`flake.nix matches all ${expected.workspaceNames.length} workspace members.`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
