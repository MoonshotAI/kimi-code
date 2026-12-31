import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';

import { JSDOM } from 'jsdom';
import { list } from 'tar';

const origin = 'https://cli.invalid';

export function integrityOf(bytes) {
  return 'sha512-' + createHash('sha512').update(bytes).digest('base64');
}

export function stageArchive(source, work, expected) {
  const bytes = readFileSync(source);
  const integrity = integrityOf(bytes);
  if (integrity !== expected) throw new Error(`CLI archive integrity mismatch: expected ${expected}, got ${integrity}`);
  const staged = join(work, 'candidate.tgz');
  writeFileSync(staged, bytes, { flag: 'wx' });
  return staged;
}

function archiveFiles(file) {
  const files = new Map();
  list({
    file, sync: true, strict: true,
    onReadEntry(entry) {
      if (entry.type === 'Directory') return;
      const name = entry.path.slice('package/'.length);
      if (entry.type !== 'File' || !entry.path.startsWith('package/') || !name || name.includes('\\')
          || name.split('/').some(part => ['', '.', '..'].includes(part)) || files.has(name)) {
        throw new Error(`Unexpected CLI archive member: ${entry.path}`);
      }
      const hash = createHash('sha256');
      const capture = name === 'package.json' || name === 'README.md' || /^(?:web-dist|dist-web)\/index\.html$/.test(name);
      const chunks = [];
      const record = { mode: entry.mode, bytes: entry.size };
      files.set(name, record);
      entry.on('data', chunk => {
        hash.update(chunk);
        if (capture) chunks.push(chunk);
      });
      entry.on('end', () => {
        record.digest = hash.digest('hex');
        if (capture) record.text = Buffer.concat(chunks).toString('utf8');
      });
    },
  });
  return files;
}

export function webReferences(html) {
  const doc = JSDOM.fragment(html);
  if (doc.querySelector('base')) throw new Error('Cannot verify Web assets with a base element');
  const required = new Set();
  const icons = new Set();
  let modules = 0;
  for (const item of doc.querySelectorAll('script[src], link[href]')) {
    const script = item.localName === 'script';
    const rel = item.relList;
    const icon = !script && rel.contains('icon');
    if (!script && !icon && !['stylesheet', 'modulepreload', 'preload'].some(key => rel.contains(key))) continue;
    const ref = item.getAttribute(script ? 'src' : 'href');
    const url = new URL(ref, origin);
    if (url.origin !== origin) continue;
    const name = decodeURIComponent(url.pathname).slice(1);
    if (!name || name.includes('\\') || name.includes('\0') || posix.normalize(name) !== name) {
      throw new Error(`Invalid local Web asset: ${ref}`);
    }
    if (script && item.type === 'module') modules++;
    (icon ? icons : required).add(name);
  }
  if (!modules) throw new Error('Web index has no local module entry');
  return { required, icons };
}

function contentDigest(files, manifest) {
  const pkg = { ...manifest };
  if (pkg.devDependencies) {
    pkg.devDependencies = Object.fromEntries(Object.keys(pkg.devDependencies).toSorted().map(key => [key, pkg.devDependencies[key]]));
  }
  const rows = [...files.keys()].toSorted((a, b) => a < b ? -1 : a > b ? 1 : 0).map(path => {
    const { mode, digest } = files.get(path);
    return [path, mode, path === 'package.json' ? pkg : digest];
  });
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}

export function inspectArchive(file, name, version) {
  const files = archiveFiles(file);
  const required = new Map();
  function need(path) {
    const entry = files.get(path);
    if (!entry?.bytes || !entry.digest) throw new Error(`Missing or empty archive file: ${path}`);
    required.set(path, entry.digest);
    return entry;
  }
  const manifest = JSON.parse(need('package.json').text);
  if (manifest.name !== name || manifest.version !== version) {
    throw new Error(`Expected ${name}@${version}, found ${manifest.name}@${manifest.version}`);
  }
  if (manifest.bin?.kimi !== 'dist/main.mjs' || !(need('dist/main.mjs').mode & 0o111)) {
    throw new Error('Expected an executable bin.kimi at dist/main.mjs');
  }
  if (files.has('dist/app.mjs')) need('dist/app.mjs');
  if (manifest.scripts?.postinstall !== 'node scripts/postinstall.mjs') throw new Error('Unexpected CLI postinstall');
  need('scripts/postinstall.mjs');
  const web = /^2\.[78]\./.test(version) ? 'dist-web' : 'web-dist';
  const { required: assets, icons } = webReferences(need(`${web}/index.html`).text);
  for (const path of assets) need(`${web}/${path}`);
  const missingIcons = [...icons].filter(path => !files.get(`${web}/${path}`)?.bytes);
  const engines = manifest.engines?.node;
  const readmeMinimum = files.get('README.md')?.text?.match(/Node\.js (\d+\.\d+\.\d+) or later/)?.[1];
  const declaredMinimum = engines?.match(/^>=(\d+\.\d+\.\d+)$/)?.[1];
  const node = { engines, readmeMinimum, agreement: declaredMinimum && readmeMinimum ? declaredMinimum === readmeMinimum : null };
  return { required, missingIcons, node, contentDigest: contentDigest(files, manifest) };
}

export function verifyInstalled(root, required) {
  const base = realpathSync(root);
  for (const [name, digest] of required) {
    const path = join(base, name);
    if (!lstatSync(path).isFile() || realpathSync(path) !== path ||
        createHash('sha256').update(readFileSync(path)).digest('hex') !== digest) {
      throw new Error(`Installed file differs from archive: ${name}`);
    }
  }
}
