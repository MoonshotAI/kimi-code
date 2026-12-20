import { execFileSync } from 'node:child_process';
import { posix } from 'node:path';

import { digest, git, sha } from './inventory.mjs';

const DOC = /^(?:\.changeset\/|docs\/|LICENSE$)|\.mdx?$/i;
const TEST = /(?:^|\/)(?:__tests__|__snapshots__|tests?|test-utils|test-fixtures|fixtures)(?:\/|$)|\.(?:test|integration|spec|perf|e2e)\.[cm]?[jt]sx?$|\.snap$/;
const SETUP = /^(?:\.github\/|scripts\/test-infra\/|scripts\/(?:e2e-|vitest-|select-vitest-)|packages\/(?:testkit|vite-preset)\/)|(?:^|\/)(?:vitest|playwright|tsconfig)(?:[.\w-]*)\.(?:ts|[cm]?js|json)$/;
const ENVIRONMENT = /^(?:pnpm-|\.npmrc|\.nvmrc|patches\/|build\/)|(?:^|\/)package\.json$/;
const PRODUCT = /^(?:apps|packages)\/(?!testkit\/|vite-preset\/).+?\/src\//;

export const owner = file => file.match(/^(?:apps\/vis\/[^/]+|(?:apps|packages|tests)\/[^/]+|scripts)(?=\/)/)?.[0];
export const protectedPath = file => TEST.test(file) || SETUP.test(file);
export const documentPath = file => DOC.test(file) && !protectedPath(file);
export const productPath = file => PRODUCT.test(file) && !protectedPath(file) && !documentPath(file);
export const configPath = file => SETUP.test(file) || ENVIRONMENT.test(file);

function filesAt(ref) {
  return new Map(git('ls-tree', '-rz', ref).split('\0').filter(Boolean).map(line => {
    const i = line.indexOf('\t');
    return [line.slice(i + 1), line.slice(0, i).split(' ')[2]];
  }));
}

export function revisions({ base, head, checkout }, mode = 'pull_request') {
  for (const value of [base, head, checkout]) {
    if (!/^[\da-f]{40}$/.test(value)) throw new Error('Use full commit IDs');
  }
  const parents = git('cat-file', 'commit', checkout).split('\n\n')[0].split('\n')
    .filter(line => line.startsWith('parent ')).map(line => line.slice(7));
  if (parents[0] !== base || (mode === 'pull_request' && (parents.length !== 2 || parents[1] !== head))) {
    throw new Error('Checkout does not match the event parents');
  }
  if (mode !== 'pull_request' && (mode !== 'push' || head !== checkout)) throw new Error('Invalid event');
  if (sha(base) !== base || sha(checkout) !== checkout) throw new Error('Missing revisions');
  return { base, head, checkout, mode };
}

export function changes(event) {
  const { base, checkout } = event;
  const files = filesAt(base);
  const paths = git('diff', '--name-only', '--no-renames', '-z', base, checkout, '--').split('\0').filter(Boolean);
  const after = filesAt(checkout);
  const touched = paths.filter(file => files.has(file));
  const added = paths.filter(file => !files.has(file));
  const deleted = touched.filter(file => !after.has(file));
  const freeze = paths.filter(protectedPath);
  const fingerprint = digest([...files].filter(([file]) => protectedPath(file) || configPath(file)));
  return { paths, added, deleted, touched, freeze, fingerprint, files };
}

function blobs(ids) {
  if (!ids.length) return new Map();
  const data = execFileSync('git', ['cat-file', '--batch'], {
    input: ids.join('\n') + '\n', maxBuffer: 128 * 1024 * 1024,
  });
  let offset = 0;
  return new Map(ids.map(id => {
    const i = data.indexOf(10, offset);
    const [oid, type, size] = data.toString('ascii', offset, i).split(' ');
    if (type !== 'blob' || oid !== id) throw new Error('Missing parent input');
    offset = i + 1 + Number(size) + 1;
    return [oid, data.toString('utf8', i + 1, offset - 1)];
  }));
}

const strip = file => file.replace(/\.[cm]?[tj]sx?$|\.vue$/, '');

export function imports(file, body, changed) {
  const root = owner(file);
  const links = new Set();
  let uncertain = /\b(?:import|require)\s*\(\s*(?!\s|['"])/.test(body);
  for (const [, request] of body.matchAll(/\b(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*)['"]([^'"]+)['"]/g)) {
    let path;
    if (request.startsWith('.')) path = posix.join(posix.dirname(file), request);
    else if (/^[#@]\//.test(request)) path = posix.join(root, 'src', request.slice(2));
    else {
      if (request.startsWith('#') || request.startsWith('~')) uncertain = true;
      continue;
    }
    for (const candidate of [strip(path), strip(path) + '/index']) {
      if (changed.has(candidate)) links.add(changed.get(candidate));
    }
  }
  return { links: [...links], uncertain };
}

export function fixtureChains(seeds, inputs, body) {
  const targets = new Map(inputs.map(file => [strip(file), file]));
  const readers = new Map();
  for (const file of inputs) {
    for (const dependency of imports(file, body(file), targets).links) {
      if (owner(dependency) !== owner(file)) continue;
      if (!readers.has(dependency)) readers.set(dependency, []);
      readers.get(dependency).push(file);
    }
  }
  const via = new Map(seeds.map(file => [file, [file]]));
  for (const [file, chain] of via) {
    for (const reader of readers.get(file) ?? []) {
      if (!via.has(reader)) via.set(reader, [reader, ...chain]);
    }
  }
  return via;
}

export function dependencies({ paths, files }, units) {
  const roots = new Set(paths.map(owner));
  const changed = new Map(paths.map(file => [strip(file), file]));
  const modules = [...new Set(units.map(u => u.file))].filter(file => roots.has(owner(file)));
  const featureFiles = [...files.keys()].filter(path => /^tests\/e2e\/feature-map\/(?:features\/[^/]+|scenarios)\.json$/.test(path));
  const tests = new Set(modules);
  const helper = file => protectedPath(file) && /\.[cm]?[tj]sx?$/.test(file);
  const seeds = paths.filter(file => helper(file) && !tests.has(file) && files.has(file));
  const affected = new Set(seeds.map(owner));
  const inputs = [...files.keys()].filter(file => helper(file) && affected.has(owner(file)));
  const texts = blobs([...new Set([...modules, ...featureFiles, ...inputs].map(file => files.get(file)))]);
  const body = path => texts.get(files.get(path));
  const links = new Map(modules.map(file => [file, imports(file, body(file), changed)]));
  const rules = featureFiles.flatMap(file => JSON.parse(body(file)).features ?? []);
  const scenarios = featureFiles.flatMap(file => JSON.parse(body(file)).scenarios ?? []);
  return { links, rules, scenarios, fixtures: fixtureChains(seeds, inputs, body) };
}
