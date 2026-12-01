import { existsSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const LOCATION = /([^\s()[\]"'`]+\.(?:test|spec)\.tsx?):\d+:\d+/;
const FILE_HEADER = /^(\S.*\.(?:test|spec)\.tsx?):$/;
const ERROR_LINE = /^\s*(?:error|panic):/i;

function toRel(raw, pkgDir) {
  const absolute = /^[A-Za-z]:[\\/]/.test(raw) || raw.startsWith('/') ? raw : join(pkgDir, raw);
  const rel = relative(pkgDir, absolute).split(sep).join('/');
  if (rel.startsWith('..') || !existsSync(join(pkgDir, rel))) return undefined;
  return rel;
}

export function attributedFiles(output, pkgDir) {
  const found = new Set();
  for (const match of output.matchAll(new RegExp(LOCATION.source, 'g'))) {
    const rel = toRel(match[1], pkgDir);
    if (rel !== undefined) found.add(rel);
  }
  return found;
}

export function unattributedErrorLines(output, failing, pkgDir) {
  const unattributed = [];
  let current;
  for (const raw of output.split('\n')) {
    const line = raw.replace(/\r$/, '');
    const header = FILE_HEADER.exec(line.trim());
    if (header !== null) {
      current = toRel(header[1], pkgDir);
      continue;
    }
    if (!ERROR_LINE.test(line)) continue;
    if (LOCATION.test(line)) continue;
    if (current !== undefined && failing.has(current)) continue;
    unattributed.push(line.trim());
  }
  return unattributed;
}

export function pooledFallbackVerdict({ output, pkgDir, selectedRel }) {
  const failing = attributedFiles(output, pkgDir);
  const candidates = selectedRel.filter((rel) => failing.has(rel));
  const unattributed = unattributedErrorLines(output, failing, pkgDir);
  return {
    failing,
    candidates,
    unattributed,
    ok: failing.size > 0 && candidates.length === failing.size && unattributed.length === 0,
  };
}
